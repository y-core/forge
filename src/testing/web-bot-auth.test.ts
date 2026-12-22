import { describe, expect, it } from "bun:test";

import { deriveJwkThumbprint } from "../security/web-bot-auth/key";
import { createFakeKeyLookup, createTestRequest, VECTOR_AGENT, VECTOR_E21_DICTIONARY } from "../security/web-bot-auth/vectors.fixture";
import { verifyWebBotAuth } from "../security/web-bot-auth/verify";
import { signWebBotAuth, WEB_BOT_AUTH_TEST_KEY } from "./web-bot-auth";

const CREATED = 1735689600;
const EXPIRES = CREATED + 60;
const AGENT = "https://signature-agent.test";
const OPTIONS = { label: "sig1", key: WEB_BOT_AUTH_TEST_KEY, agent: AGENT, created: CREATED, expires: EXPIRES };
const now = (): number => (CREATED + 1) * 1000;

function readSignatureHeaders(request: Request): Record<string, string | null> {
  return {
    signature: request.headers.get("signature"),
    signatureInput: request.headers.get("signature-input"),
    signatureAgent: request.headers.get("signature-agent"),
  };
}

function verifyWithTestKey(request: Request, keyid: string = WEB_BOT_AUTH_TEST_KEY.keyid): ReturnType<typeof verifyWebBotAuth> {
  const { lookupKey } = createFakeKeyLookup([[VECTOR_AGENT, keyid, WEB_BOT_AUTH_TEST_KEY.publicJwk]]);
  return verifyWebBotAuth(request, { lookupKey, now });
}

describe("WEB_BOT_AUTH_TEST_KEY", () => {
  it("names its public half by its RFC 7638 thumbprint, and both halves share x", async () => {
    expect(await deriveJwkThumbprint(WEB_BOT_AUTH_TEST_KEY.publicJwk)).toStrictEqual({ ok: true, data: WEB_BOT_AUTH_TEST_KEY.keyid });
    expect(WEB_BOT_AUTH_TEST_KEY.privateJwk.x).toBe(WEB_BOT_AUTH_TEST_KEY.publicJwk.x);
  });
});

describe("signWebBotAuth", () => {
  it("writes the draft -01 App. E.2.1 Signature-Input and Signature-Agent, less the vector's nonce", async () => {
    const signed = await signWebBotAuth(createTestRequest(), { ...OPTIONS, label: "sig2", expires: 4889289600 });
    expect(signed.headers.get("signature-agent")).toBe(VECTOR_E21_DICTIONARY.signatureAgent);
    expect(signed.headers.get("signature-input")).toBe(VECTOR_E21_DICTIONARY.signatureInput.replace(/;nonce="[^"]+"/, ""));
  });

  it("signs a request verifyWebBotAuth answers verified, covering @authority and the dictionary Signature-Agent", async () => {
    const signed = await signWebBotAuth(createTestRequest(), OPTIONS);
    expect(await verifyWithTestKey(signed)).toStrictEqual({
      ok: true,
      data: [
        {
          label: "sig1",
          outcome: "verified",
          signature: {
            agent: VECTOR_AGENT,
            agentUrl: AGENT,
            keyid: WEB_BOT_AUTH_TEST_KEY.keyid,
            created: CREATED,
            expires: EXPIRES,
            components: ['"@authority"', '"signature-agent";key="sig1"'],
          },
        },
      ],
    });
  });

  it("replaces another label's signature headers and keeps the method, URL, other headers and body", async () => {
    const input = createTestRequest({
      signature: "old=:AAAA:",
      "signature-input": 'old=("@authority")',
      "signature-agent": 'old="https://old.test"',
    });
    const signed = await signWebBotAuth(input.clone(), OPTIONS);
    const headers = readSignatureHeaders(signed);
    expect(Object.values(headers).every((value) => value?.startsWith("sig1=") === true)).toBe(true);
    expect({ method: signed.method, url: signed.url, contentType: signed.headers.get("content-type"), body: await signed.text() }).toStrictEqual({
      method: input.method,
      url: input.url,
      contentType: input.headers.get("content-type"),
      body: await input.text(),
    });
  });

  it("is refused as a signature-mismatch once the covered authority changes", async () => {
    const signed = await signWebBotAuth(createTestRequest(), OPTIONS);
    const tampered = new Request("https://other.example/foo", { method: signed.method, headers: signed.headers });
    const result = await verifyWithTestKey(tampered);
    expect(result.ok && result.data[0]).toMatchObject({ label: "sig1", outcome: "invalid", reason: "signature-mismatch" });
  });

  it("is unverified as a key-mismatch when the keyid is not the key's thumbprint", async () => {
    const signed = await signWebBotAuth(createTestRequest(), { ...OPTIONS, key: { ...WEB_BOT_AUTH_TEST_KEY, keyid: "other" } });
    const result = await verifyWithTestKey(signed, "other");
    expect(result.ok && result.data[0]).toMatchObject({ label: "sig1", outcome: "unverified", reason: "key-mismatch" });
  });

  it("throws when the agent URL is outside printable ASCII", async () => {
    await expect(signWebBotAuth(createTestRequest(), { ...OPTIONS, agent: "https://agent.example/é" })).rejects.toThrow(
      'signWebBotAuth: component-missing "signature-agent";key="sig1"',
    );
  });

  it("rejects a key with no private half", async () => {
    const key = { privateJwk: WEB_BOT_AUTH_TEST_KEY.publicJwk, keyid: WEB_BOT_AUTH_TEST_KEY.keyid };
    await expect(signWebBotAuth(createTestRequest(), { ...OPTIONS, key })).rejects.toThrow();
  });
});
