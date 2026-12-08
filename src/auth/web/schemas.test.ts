import { describe, expect, it } from "bun:test";

import { describeValidationIssue, v } from "../../validation/mod";
import {
  createApprovalSchema,
  createAuthAdminElevateSchema,
  createAuthAdminSearchSchema,
  createAuthAdminUserSchema,
  createAuthEmailChangeSchema,
  createAuthPasskeyLabelSchema,
  createAuthSessionRevokeSchema,
  createAuthSigninSchema,
  createAuthSignupSchema,
  createAuthTotpEnrolSchema,
  createAuthVerifySchema,
} from "./schemas";

/** The field each issue names, in issue order — `describeValidationIssue` reports the name and nothing else. */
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

  it("rejects an address past the RFC 5321 path limit", () => {
    expect(fieldsRejected(createAuthSigninSchema(), { email: `${"a".repeat(250)}@example.com` })).toEqual(["email"]);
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

  // The store models an unnamed credential as `null`, so a blank field clears the name rather than
  // writing an empty string as a third state.
  it("folds a blank label to the absence the store already models", () => {
    expect(output(createAuthPasskeyLabelSchema(), { label: "   " })).toEqual({ label: null });
    expect(output(createAuthPasskeyLabelSchema(), { label: "" })).toEqual({ label: null });
  });
});

describe("createAuthTotpEnrolSchema", () => {
  it("accepts a six-digit code", () => {
    expect(output(createAuthTotpEnrolSchema(), { code: "654321" })).toEqual({ code: "654321" });
  });

  // Eight, where `createTotpAppFactor`'s own ceiling is: admitting ten took a code the factor will
  // refuse and answered it as a wrong code rather than as a field that is too long.
  it("accepts the eight-digit ceiling the factor itself allows, and refuses more", () => {
    expect(output(createAuthTotpEnrolSchema(), { code: "01234567" })).toEqual({ code: "01234567" });
    expect(fieldsRejected(createAuthTotpEnrolSchema(), { code: "0123456789" })).toEqual(["code"]);
  });

  it("rejects a five-digit code", () => {
    expect(fieldsRejected(createAuthTotpEnrolSchema(), { code: "12345" })).toEqual(["code"]);
  });

  it("rejects an eleven-digit code", () => {
    expect(fieldsRejected(createAuthTotpEnrolSchema(), { code: "01234567890" })).toEqual(["code"]);
  });
});

describe("createAuthAdminUserSchema", () => {
  it("accepts a role and a status", () => {
    expect(output(createAuthAdminUserSchema(), { role: "admin", status: "active" })).toEqual({ role: "admin", status: "active" });
  });

  it("rejects a role outside the closed choice", () => {
    expect(fieldsRejected(createAuthAdminUserSchema(), { role: "superuser", status: "active" })).toEqual(["role"]);
  });

  it("rejects a status outside the closed choice", () => {
    expect(fieldsRejected(createAuthAdminUserSchema(), { role: "member", status: "banned" })).toEqual(["status"]);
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

describe("createAuthAdminSearchSchema", () => {
  it("accepts an empty query", () => {
    expect(output(createAuthAdminSearchSchema(), {})).toEqual({ q: undefined, after: undefined });
  });

  it("accepts a term and a cursor", () => {
    const cursor = "01a08574-257c-71bd-8eb7-f399ec130d3b";
    expect(output(createAuthAdminSearchSchema(), { q: "ada", after: cursor })).toEqual({ q: "ada", after: cursor });
  });

  it("rejects a term past the length ceiling", () => {
    expect(fieldsRejected(createAuthAdminSearchSchema(), { q: "a".repeat(201) })).toEqual(["q"]);
  });

  // Without a term the cursor is a user id and reaches the store as one, so a crafted value is refused at
  // the edge rather than relied on to be answered as "no such page" further in.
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
