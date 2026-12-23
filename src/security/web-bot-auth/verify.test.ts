import { describe, expect, it, spyOn } from "bun:test";

import { deriveJwkThumbprint } from "./key";
import type { WebBotAuthKeyLookup, WebBotAuthSignature } from "./types";
import {
  createFakeKeyLookup,
  createTestRequest,
  RFC8037_KEY,
  TEST_KEY_ED25519,
  VECTOR_AGENT,
  VECTOR_B26,
  VECTOR_E21_DICTIONARY,
  VECTOR_E22_LEGACY,
} from "./vectors.fixture";
import { MAX_WEB_BOT_AUTH_LABELS, verifyWebBotAuth } from "./verify";

type LookupEntry = readonly [agent: string, keyid: string, jwk: JsonWebKey];

interface FreshKey {
  readonly jwk: JsonWebKey;
  readonly keyid: string;
  readonly sign: (base: string) => Promise<Uint8Array<ArrayBuffer>>;
}

const K1_KEYID = "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";
const K1_ENTRY: LookupEntry = [VECTOR_AGENT, TEST_KEY_ED25519.thumbprint, TEST_KEY_ED25519.jwk];
const V1_COVERED = '("@authority" "signature-agent";key="sig2")';
const INSIDE_BOTH_VECTOR_WINDOWS_MS = 1_735_690_000_000;
const now = (): number => INSIDE_BOTH_VECTOR_WINDOWS_MS;

const V1_SIGNATURE: WebBotAuthSignature = {
  agent: "https://signature-agent.test/",
  agentUrl: "https://signature-agent.test",
  keyid: K1_KEYID,
  created: 1735689600,
  expires: 4889289600,
  nonce: "n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==",
  components: ['"@authority"', '"signature-agent";key="sig2"'],
};

function replaceOnce(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`${JSON.stringify(from)} is not in ${JSON.stringify(text)}`);
  return text.replace(from, to);
}

function v1Headers(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "Signature-Agent": VECTOR_E21_DICTIONARY.signatureAgent,
    "Signature-Input": VECTOR_E21_DICTIONARY.signatureInput,
    Signature: VECTOR_E21_DICTIONARY.signature,
    ...overrides,
  };
}

function v1InputWith(from: string, to: string): Record<string, string> {
  return v1Headers({ "Signature-Input": replaceOnce(VECTOR_E21_DICTIONARY.signatureInput, from, to) });
}

function encodeBytes(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

async function createFreshKey(): Promise<FreshKey> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const keyid = await deriveJwkThumbprint(jwk);
  if (!keyid.ok) throw new Error(keyid.error);
  const sign = async (base: string): Promise<Uint8Array<ArrayBuffer>> =>
    new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(base)));
  return { jwk, keyid: keyid.data, sign };
}

async function verifyWith(headers: Record<string, string>, entries: readonly LookupEntry[] = [K1_ENTRY], url?: string) {
  const { lookupKey, queries } = createFakeKeyLookup(entries);
  const result = await verifyWebBotAuth(createTestRequest(headers, url), { lookupKey, now });
  return { result, queries };
}

describe("verifyWebBotAuth", () => {
  it("verifies the -01 App. E.2.1 dictionary vector, looking its key up once by agent and keyid", async () => {
    expect(await verifyWith(v1Headers())).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "verified", signature: V1_SIGNATURE }] },
      queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
    });
  });

  it("verifies the -01 App. E.2.2 legacy sf-string vector at a time inside its window", async () => {
    const headers = {
      "Signature-Agent": VECTOR_E22_LEGACY.signatureAgent,
      "Signature-Input": VECTOR_E22_LEGACY.signatureInput,
      Signature: VECTOR_E22_LEGACY.signature,
    };
    expect(await verifyWith(headers)).toStrictEqual({
      result: {
        ok: true,
        data: [
          {
            label: "sig2",
            outcome: "verified",
            signature: {
              agent: "https://signature-agent.test/",
              agentUrl: "https://signature-agent.test",
              keyid: K1_KEYID,
              created: 1735689600,
              expires: 1735693200,
              nonce: "e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==",
              components: ['"@authority"', '"signature-agent"'],
            },
          },
        ],
      },
      queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
    });
  });

  it("refuses the RFC 9421 B.2.6 signature as tag-mismatch without a lookup, since it carries no web-bot-auth tag", async () => {
    const headers = { "Signature-Input": VECTOR_B26.signatureInput, Signature: VECTOR_B26.signature };
    expect(await verifyWith(headers)).toStrictEqual({
      result: { ok: true, data: [{ label: "sig-b26", outcome: "invalid", reason: "tag-mismatch" }] },
      queries: [],
    });
  });

  it("refuses the -01 App. E.2.1 vector as signature-mismatch when the request's @authority changed", async () => {
    expect(await verifyWith(v1Headers(), [K1_ENTRY], "https://example.org/foo?param=Value&Pet=dog")).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "invalid", reason: "signature-mismatch" }] },
      queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
    });
  });

  it("looks a changed Signature-Agent member up under the changed agent, which knows no such key", async () => {
    const headers = v1Headers({ "Signature-Agent": 'sig2="https://signature-agent.test/other"' });
    const signature = { ...V1_SIGNATURE, agent: "https://signature-agent.test/other", agentUrl: "https://signature-agent.test/other" };
    expect(await verifyWith(headers)).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "unverified", reason: "unknown-key", signature }] },
      queries: [{ agent: "https://signature-agent.test/other", keyid: K1_KEYID }],
    });
  });

  it("refuses a changed Signature-Agent member as signature-mismatch when the changed agent publishes the key", async () => {
    const headers = v1Headers({ "Signature-Agent": 'sig2="https://signature-agent.test/other"' });
    const entries: LookupEntry[] = [K1_ENTRY, ["https://signature-agent.test/other", K1_KEYID, TEST_KEY_ED25519.jwk]];
    expect((await verifyWith(headers, entries)).result).toStrictEqual({
      ok: true,
      data: [{ label: "sig2", outcome: "invalid", reason: "signature-mismatch" }],
    });
  });

  it("looks the agent up with its query and fragment dropped, as URL.href serializes it, and returns the member as sent", async () => {
    const headers = v1Headers({ "Signature-Agent": 'sig2="https://Signature-Agent.TEST/dir?x=1#f"' });
    const signature = { ...V1_SIGNATURE, agent: "https://signature-agent.test/dir", agentUrl: "https://Signature-Agent.TEST/dir?x=1#f" };
    expect(await verifyWith(headers, [])).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "unverified", reason: "unknown-key", signature }] },
      queries: [{ agent: "https://signature-agent.test/dir", keyid: K1_KEYID }],
    });
  });

  it("refuses a label covering neither @authority nor @target-uri as authority-not-covered, without a lookup", async () => {
    expect(await verifyWith(v1InputWith('("@authority"', '("@method"'))).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "invalid", reason: "authority-not-covered" }] },
      queries: [],
    });
  });

  it("verifies a label that covers @target-uri in place of @authority", async () => {
    const key = await createFreshKey();
    const params = `;created=1735689600;keyid="${key.keyid}";expires=1735693200;tag="web-bot-auth"`;
    const base = [
      '"@target-uri": https://example.com/foo?param=Value&Pet=dog',
      '"signature-agent";key="s": "https://agent.test"',
      `"@signature-params": ("@target-uri" "signature-agent";key="s")${params}`,
    ].join("\n");
    const headers = {
      "Signature-Agent": 's="https://agent.test"',
      "Signature-Input": `s=("@target-uri" "signature-agent";key="s")${params}`,
      Signature: `s=:${encodeBytes(await key.sign(base))}:`,
    };
    expect((await verifyWith(headers, [["https://agent.test/", key.keyid, key.jwk]])).result).toStrictEqual({
      ok: true,
      data: [
        {
          label: "s",
          outcome: "verified",
          signature: {
            agent: "https://agent.test/",
            agentUrl: "https://agent.test",
            keyid: key.keyid,
            created: 1735689600,
            expires: 1735693200,
            components: ['"@target-uri"', '"signature-agent";key="s"'],
          },
        },
      ],
    });
  });

  for (const component of ['"content-type"', '"@query-param";name="x"', '"@authority";req', '"signature";key="sig2"']) {
    it(`refuses a label covering ${component} as unsupported-component, without a lookup`, async () => {
      expect(await verifyWith(v1InputWith(V1_COVERED, `("@authority" "signature-agent";key="sig2" ${component})`))).toStrictEqual({
        result: { ok: true, data: [{ label: "sig2", outcome: "invalid", reason: "unsupported-component", detail: component }] },
        queries: [],
      });
    });
  }

  it("answers unverified unknown-key, with the whole signature, when the lookup knows no key for (agent, keyid)", async () => {
    expect(await verifyWith(v1Headers(), [])).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "unverified", reason: "unknown-key", signature: V1_SIGNATURE }] },
      queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
    });
  });

  it("never resolves the keyid under another directory that publishes the same key", async () => {
    expect(await verifyWith(v1Headers(), [["https://other.test/", K1_KEYID, TEST_KEY_ED25519.jwk]])).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "unverified", reason: "unknown-key", signature: V1_SIGNATURE }] },
      queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
    });
  });

  it("refuses a label that covers no Signature-Agent as signature-agent-not-covered, so no lookup is made by keyid alone", async () => {
    expect(await verifyWith(v1InputWith(V1_COVERED, '("@authority")'))).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "invalid", reason: "signature-agent-not-covered" }] },
      queries: [],
    });
  });

  it("refuses a label that covers only another label's Signature-Agent member as signature-agent-not-covered", async () => {
    const headers = v1InputWith(V1_COVERED, '("@authority" "signature-agent";key="other")');
    expect(
      await verifyWith({ ...headers, "Signature-Agent": `${VECTOR_E21_DICTIONARY.signatureAgent}, other="https://other.test"` }),
    ).toStrictEqual({ result: { ok: true, data: [{ label: "sig2", outcome: "invalid", reason: "signature-agent-not-covered" }] }, queries: [] });
  });

  describe("with several labels", () => {
    async function signExtraLabel(key: FreshKey, label: string, agentUrl: string): Promise<{ input: string; signature: Uint8Array<ArrayBuffer> }> {
      const params = `;created=1735689600;keyid="${key.keyid}";expires=1735693200;tag="web-bot-auth"`;
      const covered = `("@authority" "signature-agent";key="${label}")`;
      const base = `"@authority": example.com\n"signature-agent";key="${label}": "${agentUrl}"\n"@signature-params": ${covered}${params}`;
      return { input: `${label}=${covered}${params}`, signature: await key.sign(base) };
    }

    async function threeLabels(flipBad: boolean, badAgentMember = '"https://bad.test"') {
      const key = await createFreshKey();
      const bad = await signExtraLabel(key, "bad", "https://bad.test");
      const stranger = await signExtraLabel(key, "stranger", "https://stranger.test");
      const badSignature = flipBad ? bad.signature.map((byte, index) => (index === 0 ? byte ^ 1 : byte)) : bad.signature;
      const headers = {
        "Signature-Agent": `${VECTOR_E21_DICTIONARY.signatureAgent}, bad=${badAgentMember}, stranger="https://stranger.test"`,
        "Signature-Input": `${VECTOR_E21_DICTIONARY.signatureInput}, ${bad.input}, ${stranger.input}`,
        Signature: `${VECTOR_E21_DICTIONARY.signature}, bad=:${encodeBytes(badSignature)}:, stranger=:${encodeBytes(stranger.signature)}:`,
      };
      const run = await verifyWith(headers, [K1_ENTRY, ["https://bad.test/", key.keyid, key.jwk]]);
      const signatureOf = (label: string, agentUrl: string): WebBotAuthSignature => ({
        agent: `${agentUrl}/`,
        agentUrl,
        keyid: key.keyid,
        created: 1735689600,
        expires: 1735693200,
        components: ['"@authority"', `"signature-agent";key="${label}"`],
      });
      return { ...run, key, signatureOf };
    }

    it("decides each label on its own: one verified, one bad, one from an unknown agent, in wire order", async () => {
      const { result, queries, key, signatureOf } = await threeLabels(true);
      expect({ result, queries }).toStrictEqual({
        result: {
          ok: true,
          data: [
            { label: "sig2", outcome: "verified", signature: V1_SIGNATURE },
            { label: "bad", outcome: "invalid", reason: "signature-mismatch" },
            { label: "stranger", outcome: "unverified", reason: "unknown-key", signature: signatureOf("stranger", "https://stranger.test") },
          ],
        },
        queries: [
          { agent: "https://signature-agent.test/", keyid: K1_KEYID },
          { agent: "https://bad.test/", keyid: key.keyid },
          { agent: "https://stranger.test/", keyid: key.keyid },
        ],
      });
    });

    it("verifies the extra label before its signature is flipped", async () => {
      const { result, signatureOf } = await threeLabels(false);
      expect(result.ok ? result.data[1] : result).toStrictEqual({
        label: "bad",
        outcome: "verified",
        signature: signatureOf("bad", "https://bad.test"),
      });
    });

    it("still verifies one label when another label's Signature-Agent member is malformed", async () => {
      const { result } = await threeLabels(false, '"https://bad.test";x');
      expect(result.ok ? result.data.slice(0, 2) : result).toStrictEqual([
        { label: "sig2", outcome: "verified", signature: V1_SIGNATURE },
        { label: "bad", outcome: "invalid", reason: "malformed-signature-agent", detail: "member carries parameters" },
      ]);
    });
  });

  const refusals: ReadonlyArray<{ name: string; headers: Record<string, string>; reason: string; detail?: string }> = [
    { name: "a Signature with no Signature-Input", headers: { Signature: VECTOR_E21_DICTIONARY.signature }, reason: "unpaired-label" },
    { name: "a Signature-Input with no Signature", headers: { "Signature-Input": VECTOR_E21_DICTIONARY.signatureInput }, reason: "unpaired-label" },
    {
      name: "a Signature-Input member that is not an inner list",
      headers: v1Headers({ "Signature-Input": 'sig2="x"' }),
      reason: "malformed-signature-input",
    },
    { name: "a Signature member that is not a byte sequence", headers: v1Headers({ Signature: 'sig2="x"' }), reason: "malformed-signature" },
    { name: "a Signature member that is an inner list", headers: v1Headers({ Signature: "sig2=(:AAAA:)" }), reason: "malformed-signature" },
    { name: 'tag="other"', headers: v1InputWith(';tag="web-bot-auth"', ';tag="other"'), reason: "tag-mismatch" },
    { name: "tag as a Token", headers: v1InputWith(';tag="web-bot-auth"', ";tag=web-bot-auth"), reason: "tag-mismatch" },
    { name: "no tag", headers: v1InputWith(';tag="web-bot-auth"', ""), reason: "tag-mismatch" },
    { name: 'alg="rsa-pss-sha512"', headers: v1InputWith(';alg="ed25519"', ';alg="rsa-pss-sha512"'), reason: "unsupported-algorithm" },
    { name: "alg as a Token", headers: v1InputWith(';alg="ed25519"', ";alg=ed25519"), reason: "unsupported-algorithm" },
    { name: "no keyid", headers: v1InputWith(`;keyid="${K1_KEYID}"`, ""), reason: "missing-keyid" },
    { name: "keyid as a Token", headers: v1InputWith(`;keyid="${K1_KEYID}"`, ";keyid=poqk"), reason: "missing-keyid" },
    { name: 'created="1"', headers: v1InputWith(";created=1735689600", ';created="1"'), reason: "missing-created" },
    { name: "no expires", headers: v1InputWith(";expires=4889289600", ""), reason: "missing-expires" },
    {
      name: "a component covered twice",
      headers: v1InputWith(V1_COVERED, '("@authority" "@authority" "signature-agent";key="sig2")'),
      reason: "duplicate-component",
      detail: '"@authority"',
    },
    {
      name: "no Signature-Agent header",
      headers: { "Signature-Input": VECTOR_E21_DICTIONARY.signatureInput, Signature: VECTOR_E21_DICTIONARY.signature },
      reason: "component-missing",
      detail: '"signature-agent";key="sig2"',
    },
    {
      name: "a legacy sf-string Signature-Agent covered as a dictionary member",
      headers: v1Headers({ "Signature-Agent": '"https://signature-agent.test"' }),
      reason: "component-missing",
      detail: '"signature-agent";key="sig2"',
    },
    {
      name: "a legacy Signature-Agent outside visible ASCII",
      headers: {
        "Signature-Agent": '"https://agent.test/é"',
        "Signature-Input": VECTOR_E22_LEGACY.signatureInput,
        Signature: VECTOR_E22_LEGACY.signature,
      },
      reason: "malformed-component",
      detail: '"signature-agent"',
    },
    {
      name: "a Signature-Agent member with parameters",
      headers: v1Headers({ "Signature-Agent": 'sig2="https://signature-agent.test";x' }),
      reason: "malformed-signature-agent",
      detail: "member carries parameters",
    },
    {
      name: "a Signature-Agent member that is an inner list",
      headers: v1Headers({ "Signature-Agent": 'sig2=("https://signature-agent.test")' }),
      reason: "malformed-signature-agent",
      detail: "member is not a string",
    },
    {
      name: "a Signature-Agent member that is a Token",
      headers: v1Headers({ "Signature-Agent": "sig2=tok" }),
      reason: "malformed-signature-agent",
      detail: "member is not a string",
    },
    {
      name: "an http Signature-Agent",
      headers: v1Headers({ "Signature-Agent": 'sig2="http://signature-agent.test"' }),
      reason: "malformed-signature-agent",
      detail: "not an absolute https URL",
    },
    {
      name: "a relative Signature-Agent",
      headers: v1Headers({ "Signature-Agent": 'sig2="/jwks"' }),
      reason: "malformed-signature-agent",
      detail: "not an absolute https URL",
    },
    {
      name: "a dictionary Signature-Agent covered bare",
      headers: {
        "Signature-Agent": VECTOR_E21_DICTIONARY.signatureAgent,
        "Signature-Input": VECTOR_E22_LEGACY.signatureInput,
        Signature: VECTOR_E22_LEGACY.signature,
      },
      reason: "malformed-signature-agent",
      detail: "Signature-Agent: trailing characters after the item at offset 4",
    },
  ];

  for (const { name, headers, reason, detail } of refusals) {
    it(`refuses ${name} as ${reason}, without a lookup`, async () => {
      const refusal = detail === undefined ? { label: "sig2", outcome: "invalid", reason } : { label: "sig2", outcome: "invalid", reason, detail };
      expect(await verifyWith(headers)).toStrictEqual({ result: { ok: true, data: [refusal] }, queries: [] });
    });
  }

  it("answers unverified unsupported-key when the lookup answers a key that is not Ed25519", async () => {
    const rsa: JsonWebKey = { kty: "RSA", n: "AQAB", e: "AQAB" };
    expect((await verifyWith(v1Headers(), [[VECTOR_AGENT, K1_KEYID, rsa]])).result).toStrictEqual({
      ok: true,
      data: [{ label: "sig2", outcome: "unverified", reason: "unsupported-key", signature: V1_SIGNATURE }],
    });
  });

  it("answers unverified key-mismatch when the lookup answers an Ed25519 key whose thumbprint is not the keyid", async () => {
    expect((await verifyWith(v1Headers(), [[VECTOR_AGENT, K1_KEYID, RFC8037_KEY.jwk]])).result).toStrictEqual({
      ok: true,
      data: [{ label: "sig2", outcome: "unverified", reason: "key-mismatch", signature: V1_SIGNATURE }],
    });
  });

  it("fails the call with the parse error naming Signature-Input and the member", async () => {
    expect(await verifyWith(v1Headers({ "Signature-Input": 'sig1=("@authority";created=1' }))).toStrictEqual({
      result: {
        ok: false,
        error: {
          header: "Signature-Input",
          member: "sig1",
          offset: 28,
          message: 'Signature-Input: member "sig1": expected ")" or a space in an inner list at offset 28',
        },
      },
      queries: [],
    });
  });

  it("fails the call with the parse error naming Signature and the member", async () => {
    expect(await verifyWith(v1Headers({ Signature: "sig1=:CGok!A==:" }))).toStrictEqual({
      result: {
        ok: false,
        error: { header: "Signature", member: "sig1", offset: 10, message: 'Signature: member "sig1": invalid byte sequence at offset 10' },
      },
      queries: [],
    });
  });

  it("answers no labels, without a lookup, for a request with no signature headers", async () => {
    expect(await verifyWith({})).toStrictEqual({ result: { ok: true, data: [] }, queries: [] });
  });

  it("refuses, without a lookup, a label whose expires comes before its created", async () => {
    const key = await createFreshKey();
    const params = `;created=1735690200;keyid="${key.keyid}";expires=1735689800;tag="web-bot-auth"`;
    const base = `"@authority": example.com\n"signature-agent": "https://agent.test"\n"@signature-params": ("@authority" "signature-agent")${params}`;
    const headers = {
      "Signature-Agent": '"https://agent.test"',
      "Signature-Input": `t=("@authority" "signature-agent")${params}`,
      Signature: `t=:${encodeBytes(await key.sign(base))}:`,
    };
    expect(await verifyWith(headers, [["https://agent.test/", key.keyid, key.jwk]])).toStrictEqual({
      result: { ok: true, data: [{ label: "t", outcome: "invalid", reason: "expires-before-created" }] },
      queries: [],
    });
  });

  describe("per-call bounds", () => {
    interface StructuralLabel {
      readonly label: string;
      readonly keyid: string;
      readonly agentUrl?: string;
      readonly legacy?: boolean;
    }

    function structuralHeaders(labels: readonly StructuralLabel[]): Record<string, string> {
      const covered = ({ label, legacy }: StructuralLabel) =>
        legacy === true ? '("@authority" "signature-agent")' : `("@authority" "signature-agent";key="${label}")`;
      const legacy = labels.some((entry) => entry.legacy === true);
      return {
        "Signature-Agent": legacy
          ? '"https://agent.test"'
          : labels.map(({ label, agentUrl }) => `${label}="${agentUrl ?? "https://agent.test"}"`).join(", "),
        "Signature-Input": labels
          .map((entry) => `${entry.label}=${covered(entry)};created=1735689600;keyid="${entry.keyid}";expires=1735693200;tag="web-bot-auth"`)
          .join(", "),
        Signature: labels.map(({ label }) => `${label}=:AAAA:`).join(", "),
      };
    }

    function unknownKey(label: string, keyid: string, agentUrl = "https://agent.test"): unknown {
      const signature = {
        agent: `${agentUrl}/`,
        agentUrl,
        keyid,
        created: 1735689600,
        expires: 1735693200,
        components: ['"@authority"', `"signature-agent";key="${label}"`],
      };
      return { label, outcome: "unverified", reason: "unknown-key", signature };
    }

    function fillers(count: number): string[] {
      return Array.from({ length: count }, (_, index) => `f${index}=("@authority");tag="web-bot-auth"`);
    }

    function summarize(result: Awaited<ReturnType<typeof verifyWebBotAuth>>): unknown {
      return result.ok ? result.data.map((entry) => [entry.label, entry.outcome === "verified" ? entry.outcome : entry.reason]) : result;
    }

    it("asks the lookup once for a pair that several labels share, and answers each label", async () => {
      const labels = ["a", "b", "c"].map((label) => ({ label, keyid: "k" }));
      expect(await verifyWith(structuralHeaders(labels), [])).toStrictEqual({
        result: { ok: true, data: [unknownKey("a", "k"), unknownKey("b", "k"), unknownKey("c", "k")] },
        queries: [{ agent: "https://agent.test/", keyid: "k" }],
      });
    });

    it("serves one looked-up key to every label naming its pair, each verified on its own", async () => {
      const extra = `sig3=("@authority" "signature-agent";key="sig3");created=1735689600;keyid="${K1_KEYID}";expires=1735693200;tag="web-bot-auth"`;
      const headers = v1Headers({
        "Signature-Agent": `${VECTOR_E21_DICTIONARY.signatureAgent}, sig3="https://signature-agent.test"`,
        "Signature-Input": `${VECTOR_E21_DICTIONARY.signatureInput}, ${extra}`,
        Signature: `${VECTOR_E21_DICTIONARY.signature}, sig3=:AAAA:`,
      });
      const { result, queries } = await verifyWith(headers);
      expect({ outcomes: summarize(result), queries }).toStrictEqual({
        outcomes: [
          ["sig2", "verified"],
          ["sig3", "signature-mismatch"],
        ],
        queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
      });
    });

    it("asks the lookup once for each distinct keyid under one agent, and for each agent under one keyid", async () => {
      const labels = [
        { label: "a", keyid: "k1" },
        { label: "b", keyid: "k2" },
        { label: "c", keyid: "k1", agentUrl: "https://other.test" },
        { label: "d", keyid: "k1" },
      ];
      expect((await verifyWith(structuralHeaders(labels), [])).queries).toStrictEqual([
        { agent: "https://agent.test/", keyid: "k1" },
        { agent: "https://agent.test/", keyid: "k2" },
        { agent: "https://other.test/", keyid: "k1" },
      ]);
    });

    it("rejects with the lookup's own error when the lookup rejects", async () => {
      const failure = new Error("directory unreachable");
      const lookupKey: WebBotAuthKeyLookup = () => Promise.reject(failure);
      await expect(verifyWebBotAuth(createTestRequest(v1Headers()), { lookupKey, now })).rejects.toBe(failure);
    });

    it("rejects with the same error object when two labels share the rejected lookup", async () => {
      const failure = new Error("directory unreachable");
      const queries: unknown[] = [];
      const lookupKey: WebBotAuthKeyLookup = (query) => {
        queries.push(query);
        return Promise.reject(failure);
      };
      const request = createTestRequest(
        structuralHeaders([
          { label: "a", keyid: "k" },
          { label: "b", keyid: "k" },
        ]),
      );
      const settled = await verifyWebBotAuth(request, { lookupKey, now }).then(
        () => "resolved",
        (reason: unknown) => reason,
      );
      expect([settled, queries]).toStrictEqual([failure, [{ agent: "https://agent.test/", keyid: "k" }]]);
      expect(settled).toBe(failure);
    });

    it("caps a call at the eight labels the README and CHANGELOG promise", () => {
      expect(MAX_WEB_BOT_AUTH_LABELS).toBe(8);
    });

    it("decides the eighth label in wire order", async () => {
      const headers = v1Headers({ "Signature-Input": [...fillers(7), VECTOR_E21_DICTIONARY.signatureInput].join(", ") });
      const { result, queries } = await verifyWith(headers);
      expect({ last: summarize(result), queries: queries.length }).toStrictEqual({
        last: [...Array.from({ length: 7 }, (_, index) => [`f${index}`, "unpaired-label"]), ["sig2", "verified"]],
        queries: 1,
      });
    });

    it("refuses a good ninth label as too-many-labels, without a lookup", async () => {
      const headers = v1Headers({ "Signature-Input": [...fillers(8), VECTOR_E21_DICTIONARY.signatureInput].join(", ") });
      const { result, queries } = await verifyWith(headers);
      expect({ result: result.ok ? result.data[8] : result, queries }).toStrictEqual({
        result: { label: "sig2", outcome: "invalid", reason: "too-many-labels" },
        queries: [],
      });
    });

    it("orders labels found only in Signature after Signature-Input's, so one past the cap is too-many-labels", async () => {
      const headers = { "Signature-Input": fillers(8).join(", "), Signature: "z=:AAAA:, f0=:AAAA:" };
      const { result } = await verifyWith(headers);
      expect(result.ok ? result.data.map((entry) => entry.label) : result).toStrictEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "z"]);
      expect(result.ok ? result.data[8] : result).toStrictEqual({ label: "z", outcome: "invalid", reason: "too-many-labels" });
    });

    it("answers every one of 1000 labels while asking the lookup at most eight times", async () => {
      const labels = Array.from({ length: 1000 }, (_, index) => ({ label: `l${index}`, keyid: `k${index}` }));
      const { result, queries } = await verifyWith(structuralHeaders(labels), []);
      const reasons = result.ok ? result.data.slice(8).map((entry) => (entry.outcome === "verified" ? entry.outcome : entry.reason)) : [];
      expect({ answered: result.ok ? result.data.length : result, queries: queries.length, pastCap: [...new Set(reasons)] }).toStrictEqual({
        answered: 1000,
        queries: 8,
        pastCap: ["too-many-labels"],
      });
    });

    function verifyCounting(headers: Record<string, string>): Promise<string[]> {
      const reads: string[] = [];
      class CountingHeaders extends Headers {
        override get(name: string): string | null {
          reads.push(name.toLowerCase());
          return super.get(name);
        }
      }
      const counted = new CountingHeaders(headers);
      class CountingRequest extends Request {
        override get headers(): Headers {
          return counted;
        }
      }
      const { lookupKey } = createFakeKeyLookup([]);
      return verifyWebBotAuth(new CountingRequest("https://example.com/"), { lookupKey, now }).then(() =>
        reads.filter((name) => name === "signature-agent"),
      );
    }

    it("reads a dictionary-form Signature-Agent once for several labels, and never as the legacy Item", async () => {
      const labels = ["a", "b", "c"].map((label) => ({ label, keyid: "k" }));
      expect(await verifyCounting(structuralHeaders(labels))).toStrictEqual(["signature-agent"]);
    });

    it("parses the legacy Signature-Agent Item once for several legacy labels, beside the raw read each label's base line makes", async () => {
      const labels = ["a", "b", "c"].map((label) => ({ label, keyid: "k", legacy: true }));
      expect((await verifyCounting(structuralHeaders(labels))).length).toBe(4);
    });
  });

  describe("against the validity window", () => {
    const NOW_SECONDS = 1_800_000_000;
    const NOW_MS = NOW_SECONDS * 1000;
    const AGENT_URL = "https://agent.test";

    interface WindowLabel {
      readonly label: string;
      readonly created: number;
      readonly expires: number;
    }

    async function windowHeaders(key: FreshKey, labels: readonly WindowLabel[]): Promise<Record<string, string>> {
      const signed = await Promise.all(
        labels.map(async ({ label, created, expires }) => {
          const covered = `("@authority" "signature-agent";key="${label}")`;
          const params = `;created=${created};keyid="${key.keyid}";expires=${expires};tag="web-bot-auth"`;
          const base = `"@authority": example.com\n"signature-agent";key="${label}": "${AGENT_URL}"\n"@signature-params": ${covered}${params}`;
          return {
            agent: `${label}="${AGENT_URL}"`,
            input: `${label}=${covered}${params}`,
            signature: `${label}=:${encodeBytes(await key.sign(base))}:`,
          };
        }),
      );
      return {
        "Signature-Agent": signed.map((entry) => entry.agent).join(", "),
        "Signature-Input": signed.map((entry) => entry.input).join(", "),
        Signature: signed.map((entry) => entry.signature).join(", "),
      };
    }

    async function verifyAt(
      key: FreshKey,
      labels: readonly WindowLabel[],
      clock: { readonly now?: () => number; readonly toleranceSeconds?: number },
    ) {
      const { lookupKey, queries } = createFakeKeyLookup([[`${AGENT_URL}/`, key.keyid, key.jwk]]);
      const result = await verifyWebBotAuth(createTestRequest(await windowHeaders(key, labels)), { lookupKey, ...clock });
      return { result, queries };
    }

    function verifiedAs(key: FreshKey, { label, created, expires }: WindowLabel) {
      const signature: WebBotAuthSignature = {
        agent: `${AGENT_URL}/`,
        agentUrl: AGENT_URL,
        keyid: key.keyid,
        created,
        expires,
        components: ['"@authority"', `"signature-agent";key="${label}"`],
      };
      return { label, outcome: "verified", signature };
    }

    it.each([
      {
        name: "an expires exactly the default 300 s behind the clock",
        created: NOW_SECONDS - 600,
        expires: NOW_SECONDS - 300,
        nowMs: NOW_MS,
        outcome: "verified",
      },
      { name: "an expires 301 s behind the clock", created: NOW_SECONDS - 601, expires: NOW_SECONDS - 301, nowMs: NOW_MS, outcome: "expired" },
      { name: "an expires equal to its created", created: NOW_SECONDS, expires: NOW_SECONDS, nowMs: NOW_MS, outcome: "verified" },
      {
        name: "a created exactly the default 300 s ahead of the clock",
        created: NOW_SECONDS + 300,
        expires: NOW_SECONDS + 600,
        nowMs: NOW_MS,
        outcome: "verified",
      },
      {
        name: "a created 301 s ahead of the clock",
        created: NOW_SECONDS + 301,
        expires: NOW_SECONDS + 601,
        nowMs: NOW_MS,
        outcome: "not-yet-valid",
      },
      {
        name: "an expires 300 s behind a clock 999 ms into the next second, floored",
        created: NOW_SECONDS - 600,
        expires: NOW_SECONDS - 300,
        nowMs: NOW_MS + 999,
        outcome: "verified",
      },
      {
        name: "a created 301 s ahead of a clock 999 ms into its second, floored",
        created: NOW_SECONDS + 301,
        expires: NOW_SECONDS + 601,
        nowMs: NOW_MS + 999,
        outcome: "not-yet-valid",
      },
      {
        name: "an expires 1 s behind under toleranceSeconds 1",
        created: NOW_SECONDS - 10,
        expires: NOW_SECONDS - 1,
        nowMs: NOW_MS,
        toleranceSeconds: 1,
        outcome: "verified",
      },
      {
        name: "an expires 2 s behind under toleranceSeconds 1",
        created: NOW_SECONDS - 10,
        expires: NOW_SECONDS - 2,
        nowMs: NOW_MS,
        toleranceSeconds: 1,
        outcome: "expired",
      },
      {
        name: "a created 2 s ahead under toleranceSeconds 1",
        created: NOW_SECONDS + 2,
        expires: NOW_SECONDS + 10,
        nowMs: NOW_MS,
        toleranceSeconds: 1,
        outcome: "not-yet-valid",
      },
      {
        name: "an expires 600 s behind under toleranceSeconds 600",
        created: NOW_SECONDS - 900,
        expires: NOW_SECONDS - 600,
        nowMs: NOW_MS,
        toleranceSeconds: 600,
        outcome: "verified",
      },
      {
        name: "a created 600 s ahead under toleranceSeconds 600",
        created: NOW_SECONDS + 600,
        expires: NOW_SECONDS + 900,
        nowMs: NOW_MS,
        toleranceSeconds: 600,
        outcome: "verified",
      },
    ])("judges $name as $outcome", async ({ created, expires, nowMs, toleranceSeconds, outcome }) => {
      const key = await createFreshKey();
      const label = { label: "w", created, expires };
      const run = await verifyAt(key, [label], { now: () => nowMs, ...(toleranceSeconds === undefined ? {} : { toleranceSeconds }) });
      expect(run).toStrictEqual(
        outcome === "verified"
          ? { result: { ok: true, data: [verifiedAs(key, label)] }, queries: [{ agent: `${AGENT_URL}/`, keyid: key.keyid }] }
          : { result: { ok: true, data: [{ label: "w", outcome: "invalid", reason: outcome }] }, queries: [] },
      );
    });

    it.each([0, -1, 1.5, Number.NaN])("rejects the call, before any lookup, for toleranceSeconds %p", async (toleranceSeconds) => {
      const key = await createFreshKey();
      const { lookupKey, queries } = createFakeKeyLookup([[`${AGENT_URL}/`, key.keyid, key.jwk]]);
      const headers = await windowHeaders(key, [{ label: "w", created: NOW_SECONDS - 10, expires: NOW_SECONDS + 10 }]);
      const settled = await verifyWebBotAuth(createTestRequest(headers), { lookupKey, now: () => NOW_MS, toleranceSeconds }).then(
        () => "resolved",
        (reason: unknown) =>
          reason instanceof Error ? reason.message.startsWith(`verifyWebBotAuth: toleranceSeconds is ${toleranceSeconds},`) : reason,
      );
      expect({ settled, queries }).toStrictEqual({ settled: true, queries: [] });
    });

    it("refuses the -01 App. E.2.2 vector as expired, without a lookup, 301 s past its expires", async () => {
      const headers = {
        "Signature-Agent": VECTOR_E22_LEGACY.signatureAgent,
        "Signature-Input": VECTOR_E22_LEGACY.signatureInput,
        Signature: VECTOR_E22_LEGACY.signature,
      };
      const { lookupKey, queries } = createFakeKeyLookup([K1_ENTRY]);
      const result = await verifyWebBotAuth(createTestRequest(headers), { lookupKey, now: () => (1735693200 + 301) * 1000 });
      expect({ result, queries }).toStrictEqual({
        result: { ok: true, data: [{ label: "sig2", outcome: "invalid", reason: "expired" }] },
        queries: [],
      });
    });

    it("decides each label against one clock read: an expired label refused, a current one verified", async () => {
      const key = await createFreshKey();
      const stale = { label: "stale", created: NOW_SECONDS - 1000, expires: NOW_SECONDS - 301 };
      const current = { label: "current", created: NOW_SECONDS - 10, expires: NOW_SECONDS + 10 };
      let reads = 0;
      const run = await verifyAt(key, [stale, current], {
        now: () => {
          reads += 1;
          return NOW_MS;
        },
      });
      expect({ ...run, reads }).toStrictEqual({
        result: { ok: true, data: [{ label: "stale", outcome: "invalid", reason: "expired" }, verifiedAs(key, current)] },
        queries: [{ agent: `${AGENT_URL}/`, keyid: key.keyid }],
        reads: 1,
      });
    });

    it("judges the window by Date.now when no clock is injected", async () => {
      const key = await createFreshKey();
      const label = { label: "w", created: NOW_SECONDS - 600, expires: NOW_SECONDS - 301 };
      const clock = spyOn(Date, "now").mockReturnValue(NOW_MS);
      try {
        const expired = await verifyAt(key, [label], {});
        clock.mockReturnValue(NOW_MS - 1000);
        const current = await verifyAt(key, [label], {});
        expect({ expired: expired.result, current: current.result }).toStrictEqual({
          expired: { ok: true, data: [{ label: "w", outcome: "invalid", reason: "expired" }] },
          current: { ok: true, data: [verifiedAs(key, label)] },
        });
      } finally {
        clock.mockRestore();
      }
    });
  });
});
