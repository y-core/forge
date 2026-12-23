import { describe, expect, it } from "bun:test";

import { v } from "../../validation/validation";
import { createAuthorizeQuerySchema } from "./authorize";

const QUERY = {
  client_id: "notes",
  redirect_uri: "https://notes.example.com/auth/callback",
  state: "x2Rk8m1q",
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
};

function parse(input: unknown) {
  return v.safeParse(createAuthorizeQuerySchema(), input);
}

describe("createAuthorizeQuerySchema", () => {
  it("reads the query into an authorize request", () => {
    const parsed = parse(QUERY);
    expect(parsed.success && parsed.output).toEqual({
      clientId: "notes",
      redirectUri: "https://notes.example.com/auth/callback",
      state: "x2Rk8m1q",
      codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      codeChallengeMethod: "S256",
    });
  });

  it("reads max_age as whole seconds, zero included", () => {
    const parsed = parse({ ...QUERY, max_age: "0" });
    expect(parsed.success && parsed.output.maxAge).toBe(0);
    const later = parse({ ...QUERY, max_age: "3600" });
    expect(later.success && later.output.maxAge).toBe(3600);
  });

  it("drops a nonce, which no ID token exists to carry", () => {
    const parsed = parse({ ...QUERY, nonce: "n-0S6_WzA2Mj" });
    expect(parsed.success && "nonce" in parsed.output).toBe(false);
  });

  it.each([["plain"], ["s256"], [""]])("refuses code_challenge_method %p", (method) => {
    expect(parse({ ...QUERY, code_challenge_method: method }).success).toBe(false);
  });

  it("refuses a query with no code_challenge_method", () => {
    const { code_challenge_method: _omitted, ...rest } = QUERY;
    expect(parse(rest).success).toBe(false);
  });

  it.each(["client_id", "redirect_uri", "state", "code_challenge"] as const)("refuses a query missing %s", (field) => {
    expect(parse({ ...QUERY, [field]: undefined }).success).toBe(false);
    expect(parse({ ...QUERY, [field]: "" }).success).toBe(false);
  });

  it.each([
    ["42 characters", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-c"],
    ["a padded spelling", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM="],
    ["standard base64", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-c+"],
    ["43 characters behind a stray one", " E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"],
  ])("refuses a code_challenge of %s", (_label, challenge) => {
    expect(parse({ ...QUERY, code_challenge: challenge }).success).toBe(false);
  });

  it.each([[""], ["-1"], ["1.5"], ["1e3"], [" 60"], ["12345678901"]])("refuses max_age %p", (maxAge) => {
    expect(parse({ ...QUERY, max_age: maxAge }).success).toBe(false);
  });

  it("refuses a client_id longer than the UUID every client id is", () => {
    expect([36, 37].map((length) => parse({ ...QUERY, client_id: "c".repeat(length) }).success)).toEqual([true, false]);
  });

  it("reads a state of 512 characters and a redirect_uri of 2048, and refuses either one longer", () => {
    const uriOf = (length: number) => `https://a.example/${"p".repeat(length - 18)}`;
    expect({
      state: [512, 513].map((length) => parse({ ...QUERY, state: "s".repeat(length) }).success),
      uri: [2048, 2049].map((length) => parse({ ...QUERY, redirect_uri: uriOf(length) }).success),
    }).toEqual({ state: [true, false], uri: [true, false] });
  });
});
