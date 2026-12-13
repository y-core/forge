import type { WebBotAuthKeyLookup, WebBotAuthKeyQuery } from "./types";

interface FakeKeyLookup {
  readonly lookupKey: WebBotAuthKeyLookup;
  readonly queries: readonly WebBotAuthKeyQuery[];
}

/** RFC 9421 App. B.1.4 test-key-ed25519, public half only, with its RFC 8037 thumbprint (the -01 App. E.2 keyid). @internal */
export const TEST_KEY_ED25519 = {
  source: "https://www.rfc-editor.org/rfc/rfc9421#appendix-B.1.4",
  retrieved: "2026-12-13",
  jwk: { kty: "OKP", crv: "Ed25519", x: "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs" },
  thumbprint: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U",
} as const;

/** RFC 8037 App. A.2 public key and its App. A.3 thumbprint. @internal */
export const RFC8037_KEY = {
  source: "https://www.rfc-editor.org/rfc/rfc8037#appendix-A.3",
  retrieved: "2026-12-13",
  jwk: { kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" },
  thumbprint: "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k",
} as const;

const TEST_REQUEST = {
  source: "https://www.rfc-editor.org/rfc/rfc9421#appendix-B.2",
  retrieved: "2026-12-13",
  url: "https://example.com/foo?param=Value&Pet=dog",
  method: "POST",
  headers: {
    Date: "Tue, 20 Apr 2021 02:07:55 GMT",
    "Content-Type": "application/json",
    "Content-Digest": "sha-512=:WZDPaVn/7XgHaAy8pmojAkGWoRx2UFChF41A2svX+TaPm+AbwAgBWnrIiYllu7BNNyealdVLvRwEmTHWXvJwew==:",
    "Content-Length": "18",
  },
  body: '{"hello": "world"}',
} as const;

/** draft-ietf-webbotauth-httpsig-protocol-01 App. E.2.1: Ed25519, dictionary Signature-Agent. @internal */
export const VECTOR_E21_DICTIONARY = {
  source: "https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt",
  retrieved: "2026-12-13",
  label: "sig2",
  signatureAgent: 'sig2="https://signature-agent.test"',
  signatureInput:
    'sig2=("@authority" "signature-agent";key="sig2");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=4889289600;nonce="n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==";tag="web-bot-auth"',
  signature: "sig2=:CGokAoY/FrPpyuzTe1Fb2kLTAH9Idw6qSFd1+D77r1firsMRCxeuLu5e6O+ek3zQgDMAzjiXtLVfqE00xnABCQ==:",
  base: '"@authority": example.com\n"signature-agent";key="sig2": "https://signature-agent.test"\n"@signature-params": ("@authority" "signature-agent";key="sig2");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=4889289600;nonce="n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==";tag="web-bot-auth"',
} as const;

/** draft-ietf-webbotauth-httpsig-protocol-01 App. E.2.2: Ed25519, legacy sf-string Signature-Agent. @internal */
export const VECTOR_E22_LEGACY = {
  source: "https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt",
  retrieved: "2026-12-13",
  label: "sig2",
  signatureAgent: '"https://signature-agent.test"',
  signatureInput:
    'sig2=("@authority" "signature-agent");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=1735693200;nonce="e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==";tag="web-bot-auth"',
  signature: "sig2=:jdq0SqOwHdyHr9+r5jw3iYZH6aNGKijYp/EstF4RQTQdi5N5YYKrD+mCT1HA1nZDsi6nJKuHxUi/5Syp3rLWBA==:",
  base: '"@authority": example.com\n"signature-agent": "https://signature-agent.test"\n"@signature-params": ("@authority" "signature-agent");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=1735693200;nonce="e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==";tag="web-bot-auth"',
} as const;

/** RFC 9421 App. B.2.6: signing test-request with test-key-ed25519, an RFC 9421 vector that is not a Web Bot Auth signature. @internal */
export const VECTOR_B26 = {
  source: "https://www.rfc-editor.org/rfc/rfc9421#appendix-B.2.6",
  retrieved: "2026-12-13",
  label: "sig-b26",
  signatureInput: 'sig-b26=("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
  signature: "sig-b26=:wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==:",
  base: '"date": Tue, 20 Apr 2021 02:07:55 GMT\n"@method": POST\n"@path": /foo\n"@authority": example.com\n"content-type": application/json\n"content-length": 18\n"@signature-params": ("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
} as const;

/** The agent identifier the key lookup receives for the -01 App. E.2 vectors. @internal */
export const VECTOR_AGENT = "https://signature-agent.test/";

/** Builds RFC 9421 test-request, with `headers` merged over its own. @internal */
export function createTestRequest(headers: Record<string, string> = {}, url: string = TEST_REQUEST.url): Request {
  return new Request(url, { method: TEST_REQUEST.method, headers: { ...TEST_REQUEST.headers, ...headers }, body: TEST_REQUEST.body });
}

/** Creates a key lookup over `(agent, keyid, jwk)` entries that records every query it answers. @internal */
export function createFakeKeyLookup(entries: ReadonlyArray<readonly [agent: string, keyid: string, jwk: JsonWebKey]>): FakeKeyLookup {
  const keys = new Map(entries.map(([agent, keyid, jwk]) => [`${agent} ${keyid}`, jwk]));
  const queries: WebBotAuthKeyQuery[] = [];
  const lookupKey: WebBotAuthKeyLookup = (query) => {
    queries.push(query);
    return Promise.resolve(keys.get(`${query.agent} ${query.keyid}`));
  };
  return { lookupKey, queries };
}
