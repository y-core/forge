import { describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { describeValidationIssue } from "../../validation/format-issues";
import { v } from "../../validation/validation";
import { encodeAuthToken } from "../keys/token";
import {
  createApprovalSchema,
  createAuthAdminElevateSchema,
  createAuthAdminSearchSchema,
  createAuthAdminUserSchema,
  createAuthEmailChangeConfirmSchema,
  createAuthEmailChangeSchema,
  createAuthPasskeyLabelSchema,
  createAuthSessionRevokeSchema,
  createAuthSigninSchema,
  createAuthSignupSchema,
  createAuthTotpEnrollSchema,
  createAuthUnlockSchema,
  createAuthVerifySchema,
} from "./schemas";
import { fakeWebRing } from "./web.fixture";

function fieldsRejected(schema: v.GenericSchema, input: unknown): string[] {
  const parsed = v.safeParse(schema, input);
  return parsed.success ? [] : parsed.issues.map(describeValidationIssue);
}

function output<T>(schema: v.GenericSchema<unknown, T>, input: unknown): T {
  const parsed = v.safeParse(schema, input);
  if (!parsed.success) throw new Error(`expected a valid payload, got issues on: ${parsed.issues.map(describeValidationIssue).join(", ")}`);
  return parsed.output;
}

describe("createAuthSigninSchema", () => {
  it("accepts an address and trims it", () => {
    expect(output(createAuthSigninSchema(), { email: "  ada@example.com  " })).toEqual({ email: "ada@example.com" });
  });

  it("rejects a malformed address", () => {
    expect(fieldsRejected(createAuthSigninSchema(), { email: "ada" })).toEqual(["email"]);
  });

  it("accepts an RFC-legal special in the local part", () => {
    expect(output(createAuthSigninSchema(), { email: "o'brien@example.com" })).toEqual({ email: "o'brien@example.com" });
  });

  it("rejects a single-label domain, which no mail path can deliver an OTP to", () => {
    expect(fieldsRejected(createAuthSigninSchema(), { email: "ada@localhost" })).toEqual(["email"]);
  });

  it("accepts an address of exactly the 254 characters the RFC 5321 path allows, and rejects one more", () => {
    const addressOf = (length: number) => `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(length - 197)}.com`;
    expect(output(createAuthSigninSchema(), { email: addressOf(254) })).toEqual({ email: addressOf(254) });
    expect(fieldsRejected(createAuthSigninSchema(), { email: addressOf(255) })).toEqual(["email"]);
  });

  it("rejects a missing address", () => {
    expect(fieldsRejected(createAuthSigninSchema(), {})).toEqual(["email"]);
  });

  it("rejects an undeclared field, because the entries bag carries no prototype", () => {
    expect(fieldsRejected(createAuthSigninSchema(), { email: "ada@example.com", isAdmin: "true" })).toEqual(["isAdmin"]);
  });
});

describe("createAuthSignupSchema", () => {
  it("accepts an address", () => {
    expect(output(createAuthSignupSchema(), { email: "ada@example.com" })).toEqual({ email: "ada@example.com" });
  });

  it("rejects a malformed address", () => {
    expect(fieldsRejected(createAuthSignupSchema(), { email: "@example.com" })).toEqual(["email"]);
  });
});

describe("createAuthVerifySchema", () => {
  it("accepts a six-digit code and strips cosmetic separators", () => {
    expect(output(createAuthVerifySchema(), { code: "123 456" })).toEqual({ code: "123456" });
  });

  it("rejects a short code", () => {
    expect(fieldsRejected(createAuthVerifySchema(), { code: "12345" })).toEqual(["code"]);
  });

  it("rejects a long code", () => {
    expect(fieldsRejected(createAuthVerifySchema(), { code: "1234567" })).toEqual(["code"]);
  });

  it("holds a numeric factor to the width it is given, not to the emailed code's", () => {
    expect([
      output(createAuthVerifySchema("totp-app", 8), { code: "1234-5678" }),
      fieldsRejected(createAuthVerifySchema("totp-app", 8), { code: "123456" }),
    ]).toEqual([{ code: "12345678" }, ["code"]]);
  });

  it("takes a recovery code as typed, trimmed but with its case and dashes left for the factor to fold", () => {
    expect(output(createAuthVerifySchema("recovery-code"), { code: "  abcd-EFGH-ijkl  " })).toEqual({ code: "abcd-EFGH-ijkl" });
  });

  it("bounds a recovery code at 64 characters, so a hostile field cannot become an unbounded read", () => {
    expect([
      output(createAuthVerifySchema("recovery-code"), { code: "A".repeat(64) }),
      fieldsRejected(createAuthVerifySchema("recovery-code"), { code: "A".repeat(65) }),
    ]).toEqual([{ code: "A".repeat(64) }, ["code"]]);
  });
});

describe("createAuthEmailChangeSchema", () => {
  it("accepts an address", () => {
    expect(output(createAuthEmailChangeSchema(), { email: "grace@example.com" })).toEqual({ email: "grace@example.com" });
  });

  it("rejects a malformed address", () => {
    expect(fieldsRejected(createAuthEmailChangeSchema(), { email: "grace@" })).toEqual(["email"]);
  });
});

describe("createAuthPasskeyLabelSchema", () => {
  it("accepts a label and trims it", () => {
    expect(output(createAuthPasskeyLabelSchema(), { label: " YubiKey 5 " })).toEqual({ label: "YubiKey 5" });
  });

  it("rejects a label past the length ceiling", () => {
    expect(fieldsRejected(createAuthPasskeyLabelSchema(), { label: "k".repeat(65) })).toEqual(["label"]);
  });

  it("rejects a non-string label", () => {
    expect(fieldsRejected(createAuthPasskeyLabelSchema(), { label: 7 })).toEqual(["label"]);
  });

  it("folds a blank label to the absence the store already models", () => {
    expect(output(createAuthPasskeyLabelSchema(), { label: "   " })).toEqual({ label: null });
    expect(output(createAuthPasskeyLabelSchema(), { label: "" })).toEqual({ label: null });
  });
});

describe("createAuthTotpEnrollSchema", () => {
  it("accepts a six-digit code", () => {
    expect(output(createAuthTotpEnrollSchema(), { code: "654321" })).toEqual({ code: "654321" });
  });

  it("accepts a code of the factor's own width and refuses one of any other", () => {
    expect({
      eight: output(createAuthTotpEnrollSchema(8), { code: "0123-4567" }),
      sevenUnderEight: fieldsRejected(createAuthTotpEnrollSchema(8), { code: "0123456" }),
      eightUnderSix: fieldsRejected(createAuthTotpEnrollSchema(6), { code: "01234567" }),
      sevenUnderDefault: fieldsRejected(createAuthTotpEnrollSchema(), { code: "0123456" }),
    }).toEqual({ eight: { code: "01234567" }, sevenUnderEight: ["code"], eightUnderSix: ["code"], sevenUnderDefault: ["code"] });
  });

  it("rejects a five-digit code", () => {
    expect(fieldsRejected(createAuthTotpEnrollSchema(), { code: "12345" })).toEqual(["code"]);
  });

  it("rejects an eleven-digit code", () => {
    expect(fieldsRejected(createAuthTotpEnrollSchema(), { code: "01234567890" })).toEqual(["code"]);
  });
});

describe("createAuthAdminUserSchema", () => {
  it("accepts a role change with the role it expects to replace", () => {
    expect(output(createAuthAdminUserSchema(), { role: "admin", expectedRole: "member" })).toEqual({ role: "admin", expectedRole: "member" });
  });

  it("accepts a status change with the status it expects to replace", () => {
    expect(output(createAuthAdminUserSchema(), { status: "deactivated", expectedStatus: "active" })).toEqual({
      status: "deactivated",
      expectedStatus: "active",
    });
  });

  it("refuses a role and a status together, so a field the admin did not touch is never replayed", () => {
    expect(v.safeParse(createAuthAdminUserSchema(), { role: "admin", status: "active" }).success).toBe(false);
    expect(
      v.safeParse(createAuthAdminUserSchema(), { role: "admin", expectedRole: "member", status: "active", expectedStatus: "active" }).success,
    ).toBe(false);
  });

  it("refuses a change without the value it expects to replace", () => {
    expect(v.safeParse(createAuthAdminUserSchema(), { role: "admin" }).success).toBe(false);
    expect(v.safeParse(createAuthAdminUserSchema(), { status: "active" }).success).toBe(false);
  });

  it("refuses a role or a status outside the closed choice", () => {
    expect(v.safeParse(createAuthAdminUserSchema(), { role: "superuser", expectedRole: "member" }).success).toBe(false);
    expect(v.safeParse(createAuthAdminUserSchema(), { status: "banned", expectedStatus: "active" }).success).toBe(false);
  });
});

describe("createAuthAdminElevateSchema", () => {
  it("accepts the explicit confirmation", () => {
    expect(output(createAuthAdminElevateSchema(), { confirm: "yes" })).toEqual({ confirm: "yes" });
  });

  it("rejects any other value, so a stray submit cannot mint an administrator", () => {
    expect(fieldsRejected(createAuthAdminElevateSchema(), { confirm: "on" })).toEqual(["confirm"]);
  });

  it("rejects a missing confirmation", () => {
    expect(fieldsRejected(createAuthAdminElevateSchema(), {})).toEqual(["confirm"]);
  });

  it("rejects a leftover secret field, so a form still carrying one is refused rather than half-read", () => {
    expect(fieldsRejected(createAuthAdminElevateSchema(), { confirm: "yes", secret: "s3cret" })).toEqual(["secret"]);
  });
});

describe("createApprovalSchema", () => {
  it("accepts a code and trims it", () => {
    expect(output(createApprovalSchema(), { code: "  administrator-code  " })).toEqual({ code: "administrator-code" });
  });

  it("rejects a submission carrying no code", () => {
    expect(fieldsRejected(createApprovalSchema(), {})).toEqual(["code"]);
  });

  it("rejects an empty code, and one of only spaces, rather than passing it on to be compared", () => {
    expect([fieldsRejected(createApprovalSchema(), { code: "" }), fieldsRejected(createApprovalSchema(), { code: "   " })]).toEqual([
      ["code"],
      ["code"],
    ]);
  });

  it("rejects a code longer than the field's bound, rather than reading it", () => {
    expect(fieldsRejected(createApprovalSchema(), { code: "x".repeat(513) })).toEqual(["code"]);
  });
});

describe("createAuthSessionRevokeSchema", () => {
  it("accepts a canonical session id", () => {
    const session = "01a08574-257c-71bd-8eb7-f399ec130d3b";
    expect(output(createAuthSessionRevokeSchema(), { session })).toEqual({ session });
  });

  it("rejects a session field that is not a canonical id, or absent", () => {
    for (const session of ["s9", "01a08574257c71bd8eb7f399ec130d3b", "01a08574-257c-71bd-8eb7-f399ec130d3b'"]) {
      expect(fieldsRejected(createAuthSessionRevokeSchema(), { session })).toEqual(["session"]);
    }
    expect(fieldsRejected(createAuthSessionRevokeSchema(), {})).toEqual(["session"]);
  });
});

describe("createAuthUnlockSchema", () => {
  it("accepts a token of exactly 512 characters", () => {
    expect(fieldsRejected(createAuthUnlockSchema(), { token: "a".repeat(512) })).toEqual([]);
  });

  it("accepts a base64url token", () => {
    expect(output(createAuthUnlockSchema(), { token: "AQID-_x9" })).toEqual({ token: "AQID-_x9" });
  });

  it("rejects a token outside the base64url alphabet, past its bound, absent, or beside another field", () => {
    for (const token of ["not a token", "abc=", "a+b/c", "a".repeat(513), ""]) {
      expect(fieldsRejected(createAuthUnlockSchema(), { token })).toEqual(["token"]);
    }
    expect(fieldsRejected(createAuthUnlockSchema(), {})).toEqual(["token"]);
    expect(fieldsRejected(createAuthUnlockSchema(), { token: "AQID", extra: "1" })).toEqual(["extra"]);
  });
});

describe("createAuthEmailChangeConfirmSchema", () => {
  it("accepts a base64url token", () => {
    expect(output(createAuthEmailChangeConfirmSchema(), { token: "AQID-_x9" })).toEqual({ token: "AQID-_x9" });
  });

  it("accepts the sealed token of a link naming two 254-unit addresses of three-byte characters", async () => {
    const token = await encodeAuthToken(fakeWebRing, "identity", base64urlEncode(crypto.getRandomValues(new Uint8Array(2_116))), 60_000);
    expect(output(createAuthEmailChangeConfirmSchema(), { token })).toEqual({ token });
  });

  it("rejects a token past 4,096 characters, outside the base64url alphabet, empty, absent, or beside another field", () => {
    expect({
      long: fieldsRejected(createAuthEmailChangeConfirmSchema(), { token: "a".repeat(4_097) }),
      dotted: fieldsRejected(createAuthEmailChangeConfirmSchema(), { token: "AQID.AQID" }),
      spaced: fieldsRejected(createAuthEmailChangeConfirmSchema(), { token: "AQID AQID" }),
      empty: fieldsRejected(createAuthEmailChangeConfirmSchema(), { token: "" }),
      absent: fieldsRejected(createAuthEmailChangeConfirmSchema(), {}),
      extra: fieldsRejected(createAuthEmailChangeConfirmSchema(), { token: "AQID", extra: "1" }),
    }).toEqual({ long: ["token"], dotted: ["token"], spaced: ["token"], empty: ["token"], absent: ["token"], extra: ["extra"] });
  });

  it("accepts a token of exactly 4,096 characters", () => {
    expect(fieldsRejected(createAuthEmailChangeConfirmSchema(), { token: "a".repeat(4_096) })).toEqual([]);
  });
});

describe("createAuthAdminSearchSchema", () => {
  it("accepts an empty query", () => {
    expect(output(createAuthAdminSearchSchema(), {})).toEqual({ q: undefined, after: undefined });
  });

  it("accepts a term and a cursor", () => {
    const cursor = "01a08574-257c-71bd-8eb7-f399ec130d3b";
    expect(output(createAuthAdminSearchSchema(), { q: "ada", after: cursor })).toEqual({ q: "ada", after: cursor });
  });

  it("accepts a term of exactly 200 characters and rejects one more", () => {
    expect(output(createAuthAdminSearchSchema(), { q: "a".repeat(200) })).toEqual({ q: "a".repeat(200), after: undefined });
    expect(fieldsRejected(createAuthAdminSearchSchema(), { q: "a".repeat(201) })).toEqual(["q"]);
  });

  it("rejects a listing cursor that is not a canonical user id", () => {
    for (const after of ["u9", "01a08574257c71bd8eb7f399ec130d3b", "01a08574-257c-71bd-8eb7-f399ec130d3b'"]) {
      expect(fieldsRejected(createAuthAdminSearchSchema(), { after })).toEqual(["after"]);
      expect(fieldsRejected(createAuthAdminSearchSchema(), { q: "", after })).toEqual(["after"]);
    }
  });

  it("accepts an email key as the cursor of a search, up to the address ceiling", () => {
    expect(output(createAuthAdminSearchSchema(), { q: "ada", after: "ada@example.test" })).toEqual({ q: "ada", after: "ada@example.test" });
    expect(fieldsRejected(createAuthAdminSearchSchema(), { q: "ada", after: "a".repeat(255) })).toEqual(["after"]);
  });
});
