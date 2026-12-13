import { describe, expect, it } from "bun:test";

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
  const result = await verifyWebBotAuth(createTestRequest(headers, url), { lookupKey });
  return { result, queries };
}

describe("verifyWebBotAuth", () => {
  it("verifies the -01 App. E.2.1 dictionary vector, looking its key up once by agent and keyid", async () => {
    expect(await verifyWith(v1Headers())).toStrictEqual({
      result: { ok: true, data: [{ label: "sig2", outcome: "verified", signature: V1_SIGNATURE }] },
      queries: [{ agent: "https://signature-agent.test/", keyid: K1_KEYID }],
    });
  });

  it("verifies the -01 App. E.2.2 legacy sf-string vector, though its expires is in the past", async () => {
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
    const params = `;created=1;keyid="${key.keyid}";expires=2;tag="web-bot-auth"`;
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
            created: 1,
            expires: 2,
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
      const params = `;created=1;keyid="${key.keyid}";expires=2;tag="web-bot-auth"`;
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
        created: 1,
        expires: 2,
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

  it("returns created and expires as signed, without judging them against each other or a clock", async () => {
    const key = await createFreshKey();
    const params = `;created=4102444800;keyid="${key.keyid}";expires=1;tag="web-bot-auth"`;
    const base = `"@authority": example.com\n"signature-agent": "https://agent.test"\n"@signature-params": ("@authority" "signature-agent")${params}`;
    const headers = {
      "Signature-Agent": '"https://agent.test"',
      "Signature-Input": `t=("@authority" "signature-agent")${params}`,
      Signature: `t=:${encodeBytes(await key.sign(base))}:`,
    };
    expect((await verifyWith(headers, [["https://agent.test/", key.keyid, key.jwk]])).result).toStrictEqual({
      ok: true,
      data: [
        {
          label: "t",
          outcome: "verified",
          signature: {
            agent: "https://agent.test/",
            agentUrl: "https://agent.test",
            keyid: key.keyid,
            created: 4102444800,
            expires: 1,
            components: ['"@authority"', '"signature-agent"'],
          },
        },
      ],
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
          .map((entry) => `${entry.label}=${covered(entry)};created=1;keyid="${entry.keyid}";expires=2;tag="web-bot-auth"`)
          .join(", "),
        Signature: labels.map(({ label }) => `${label}=:AAAA:`).join(", "),
      };
    }

    function unknownKey(label: string, keyid: string, agentUrl = "https://agent.test"): unknown {
      const signature = {
        agent: `${agentUrl}/`,
        agentUrl,
        keyid,
        created: 1,
        expires: 2,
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
      const extra = `sig3=("@authority" "signature-agent";key="sig3");created=1;keyid="${K1_KEYID}";expires=2;tag="web-bot-auth"`;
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
      await expect(verifyWebBotAuth(createTestRequest(v1Headers()), { lookupKey })).rejects.toBe(failure);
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
      const settled = await verifyWebBotAuth(request, { lookupKey }).then(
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
      return verifyWebBotAuth(new CountingRequest("https://example.com/"), { lookupKey }).then(() =>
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
});
