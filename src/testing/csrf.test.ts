import { describe, expect, it } from "bun:test";

import { Route } from "@remix-run/fetch-router/routes";

import { Forge } from "../app/forge-app";
import { importKeyRing } from "../crypto/keyring/ring";
import { base64urlDecode } from "../crypto/primitives/base64";
import { utf8Decode } from "../crypto/primitives/bytes";
import { createCsrfMintStage, verifyCsrfToken } from "../form/csrf";
import { issueTestCsrfToken, readCsrfSubject } from "./csrf";

const SECRET = "9c55dd3f0812c671dc6d905ab7941deebb36feefbbfe4ba28bd37ae08287a9cf";

describe("issueTestCsrfToken", () => {
  it("mints a token that verifies against the same secret and path", async () => {
    const token = await issueTestCsrfToken(SECRET, "/api/contact");
    const ring = await importKeyRing([SECRET]);
    const result = await verifyCsrfToken(ring, token, "/api/contact");
    expect(result).toEqual({ ok: true });
  });

  it("mints a path-bound token — wrong path fails with path-mismatch", async () => {
    const token = await issueTestCsrfToken(SECRET, "/api/contact");
    const ring = await importKeyRing([SECRET]);
    const result = await verifyCsrfToken(ring, token, "/api/other");
    expect(result).toEqual({ ok: false, error: "path-mismatch" });
  });

  it("mints for a path written unencoded, which the app's policy accepts there and nowhere else", async () => {
    const app = new Forge();
    app.use("*", createCsrfMintStage({ ring: () => importKeyRing([SECRET]), subject: false }));
    app.map(new Route("ANY", "/*rest"), (() => new Response("saved")) as never);
    const postWith = async (path: string) => {
      const headers = { "X-CSRF-Token": await issueTestCsrfToken(SECRET, path) };
      return (await app.request("/caf\u00e9", { method: "POST", headers })).status;
    };
    expect([await postWith("/caf\u00e9"), await postWith("/cafe")]).toEqual([200, 403]);
  });

  it("supports subject binding — wrong subject fails with subject-mismatch", async () => {
    const token = await issueTestCsrfToken(SECRET, "/api/save", { subject: "session-a" });
    const ring = await importKeyRing([SECRET]);
    expect(await verifyCsrfToken(ring, token, "/api/save", { subject: "session-a" })).toEqual({ ok: true });
    expect(await verifyCsrfToken(ring, token, "/api/save", { subject: "session-b" })).toEqual({ ok: false, error: "subject-mismatch" });
  });

  it("carries the kid of the ring built from the secret", async () => {
    const token = await issueTestCsrfToken(SECRET, "/api/contact");
    const payload = utf8Decode(base64urlDecode(token.slice(0, token.indexOf("."))));
    expect(payload.split("|")[0]).toBe((await importKeyRing([SECRET])).activeKeyId);
  });

  it("rejects an invalid hex secret", async () => {
    await expect(issueTestCsrfToken("not-hex", "/p")).rejects.toThrow();
  });
});

describe("readCsrfSubject", () => {
  it("reads back the subject issueTestCsrfToken minted the token for", async () => {
    expect(readCsrfSubject(await issueTestCsrfToken(SECRET, "/api/save", { subject: "session-a" }))).toBe("session-a");
  });

  it("reads an empty subject from a path-only token", async () => {
    expect(readCsrfSubject(await issueTestCsrfToken(SECRET, "/api/contact"))).toBe("");
  });

  it.each(["", "no-dot", "a.", ".b", "bm90LWEtdG9rZW4.c2ln"])("throws on %p, which is no CSRF token", (token) => {
    expect(() => readCsrfSubject(token)).toThrow("readCsrfSubject: not a CSRF token");
  });
});
