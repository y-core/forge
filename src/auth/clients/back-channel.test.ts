import { describe, expect, it } from "bun:test";

import { v } from "../../validation/validation";
import {
  createCredentialsSchema,
  createDeletionsInputSchema,
  createResultSchema,
  createRevokedAnswerSchema,
  createRevokeInputSchema,
  createSessionAnswerSchema,
  createSessionInputSchema,
  createTokenInputSchema,
  createUserExistsInputSchema,
} from "./back-channel";

const fixedHash = new Uint8Array(32).fill(7);
const TOKEN = { code: "c0de", codeVerifier: "v".repeat(43), redirectUri: "https://notes.example.test/cb", tokenHash: fixedHash };

describe("createCredentialsSchema", () => {
  it("reads a client secret of up to 64 characters and none longer", () => {
    const read = (length: number) =>
      v.safeParse(createCredentialsSchema(), { clientId: "01920000-0000-7000-8000-0000000000c1", clientSecret: "s".repeat(length) }).success;
    expect([64, 65].map(read)).toEqual([true, false]);
  });

  it("reads the client id and secret, and refuses an empty or overlong secret", () => {
    const credentials = { clientId: "01920000-0000-7000-8000-0000000000c1", clientSecret: "s".repeat(43) };
    expect(v.parse(createCredentialsSchema(), { ...credentials, code: "c0de" })).toEqual(credentials);
    expect(v.safeParse(createCredentialsSchema(), { ...credentials, clientSecret: "" }).success).toBe(false);
    expect(v.safeParse(createCredentialsSchema(), { ...credentials, clientSecret: "s".repeat(65) }).success).toBe(false);
  });
});

describe("createTokenInputSchema", () => {
  it("reads the redemption, the hash as its bytes", () => {
    expect(v.parse(createTokenInputSchema(), TOKEN)).toEqual(TOKEN);
  });

  it("reads a code of 256 characters and a verifier of 128, the longest of each, and refuses one more", () => {
    const read = (change: Record<string, string>) => v.safeParse(createTokenInputSchema(), { ...TOKEN, ...change }).success;
    expect({
      code: [256, 257].map((length) => read({ code: "c".repeat(length) })),
      verifier: [128, 129].map((length) => read({ codeVerifier: "v".repeat(length) })),
    }).toEqual({ code: [true, false], verifier: [true, false] });
  });

  it.each([
    ["an empty code", { code: "" }],
    ["an overlong verifier", { codeVerifier: "v".repeat(129) }],
    ["an overlong redirect URI", { redirectUri: `https://a.test/${"p".repeat(2048)}` }],
    ["a 31-byte hash", { tokenHash: new Uint8Array(31) }],
    ["a hash as text", { tokenHash: "B".repeat(43) }],
    ["a hash as a plain array", { tokenHash: Array.from(fixedHash) }],
  ])("refuses %s", (_label, change) => {
    expect(v.safeParse(createTokenInputSchema(), { ...TOKEN, ...change }).success).toBe(false);
  });
});

describe("createSessionInputSchema", () => {
  it("reads the hash as its bytes", () => {
    expect(v.parse(createSessionInputSchema(), { tokenHash: fixedHash })).toEqual({ tokenHash: fixedHash });
  });
});

describe("createRevokeInputSchema", () => {
  it.each([
    ["no scope as the child", {}, "child"],
    ["the child scope", { scope: "child" }, "child"],
    ["the parent scope", { scope: "parent" }, "parent"],
  ])("reads %s", (_label, scope, expected) => {
    expect(v.parse(createRevokeInputSchema(), { tokenHash: fixedHash, ...scope })).toEqual({ tokenHash: fixedHash, scope: expected });
  });

  it.each([
    ["another scope", { scope: "user" }],
    ["a scope that is no string", { scope: 1 }],
    ["no hash", { tokenHash: undefined, scope: "parent" }],
  ])("refuses %s", (_label, change) => {
    expect(v.safeParse(createRevokeInputSchema(), { tokenHash: fixedHash, ...change }).success).toBe(false);
  });
});

describe("createUserExistsInputSchema", () => {
  it("reads the user id and refuses a longer one", () => {
    expect(v.parse(createUserExistsInputSchema(), { userId: "01920000-0000-7000-8000-0000000000aa" })).toEqual({
      userId: "01920000-0000-7000-8000-0000000000aa",
    });
    expect(v.safeParse(createUserExistsInputSchema(), { userId: "x".repeat(37) }).success).toBe(false);
  });
});

describe("createDeletionsInputSchema", () => {
  it("reads the cursor and page size as whole numbers, the cursor 0 when absent", () => {
    expect(v.parse(createDeletionsInputSchema(), { after: 12, limit: 5 })).toEqual({ after: 12, limit: 5 });
    expect(v.parse(createDeletionsInputSchema(), {})).toEqual({ after: 0 });
  });

  it.each([[-1], [1.5], ["3"], [Number.MAX_SAFE_INTEGER + 1]])("refuses after=%p", (after) => {
    expect(v.safeParse(createDeletionsInputSchema(), { after }).success).toBe(false);
  });
});

describe("createSessionAnswerSchema", () => {
  const ANSWER = {
    user: { id: "u1", email: "ada@example.com" },
    role: "member",
    session: { id: "s1", signedInAt: 1, expiresAt: 3, lastSeenAt: 2, stepUpAt: 1, stepUpKind: "passkey", device: null },
    clientSession: { id: "c1", signedInAt: 1, lastSeenAt: 2 },
  };

  it("reads whole milliseconds and refuses a fraction in any instant", () => {
    const reads = (answer: unknown) => v.safeParse(createSessionAnswerSchema(), answer).success;
    expect({
      whole: reads(ANSWER),
      session: ["signedInAt", "expiresAt", "lastSeenAt", "stepUpAt"].map((at) => reads({ ...ANSWER, session: { ...ANSWER.session, [at]: 1.5 } })),
      child: ["signedInAt", "lastSeenAt"].map((at) => reads({ ...ANSWER, clientSession: { ...ANSWER.clientSession, [at]: 1.5 } })),
    }).toEqual({ whole: true, session: [false, false, false, false], child: [false, false] });
  });
});

describe("createResultSchema", () => {
  it("reads a success through the data's schema and a refusal by its code", () => {
    const schema = createResultSchema(createRevokedAnswerSchema());
    expect([v.parse(schema, { ok: true, data: { revoked: true } }), v.parse(schema, { ok: false, error: "invalid_client" })]).toEqual([
      { ok: true, data: { revoked: true } },
      { ok: false, error: "invalid_client" },
    ]);
  });

  it.each([
    ["a success whose data does not parse", { ok: true, data: { revoked: "yes" } }],
    ["a refusal with an unknown code", { ok: false, error: "not_found" }],
    ["a value that is no result", { revoked: true }],
  ])("refuses %s", (_label, answer) => {
    expect(v.safeParse(createResultSchema(createRevokedAnswerSchema()), answer).success).toBe(false);
  });
});
