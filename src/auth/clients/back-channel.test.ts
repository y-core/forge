import { describe, expect, it } from "bun:test";

import { v } from "../../validation/validation";
import {
  createCredentialsSchema,
  createDeletionsInputSchema,
  createResultSchema,
  createRevokedAnswerSchema,
  createRevokeInputSchema,
  createSessionInputSchema,
  createTokenInputSchema,
  createUserExistsInputSchema,
} from "./back-channel";

const fixedHash = new Uint8Array(32).fill(7);
const TOKEN = { code: "c0de", codeVerifier: "v".repeat(43), redirectUri: "https://notes.example.test/cb", tokenHash: fixedHash };

describe("createCredentialsSchema", () => {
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
