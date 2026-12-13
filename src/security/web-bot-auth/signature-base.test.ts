import { describe, expect, it } from "bun:test";

import { composeSignatureBase, createFieldDictionaryReader } from "./signature-base";
import { parseStructuredDictionary } from "./structured-field";
import type { StructuredInnerList } from "./types";
import { createTestRequest, VECTOR_B26, VECTOR_E21_DICTIONARY, VECTOR_E22_LEGACY } from "./vectors.fixture";

function readInnerList(signatureInput: string, label: string): StructuredInnerList {
  const parsed = parseStructuredDictionary("Signature-Input", signatureInput);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const member = parsed.data.get(label);
  if (member?.kind !== "inner-list") throw new Error(`${label} is not an inner list`);
  return member;
}

function composeFor(request: Request, components: string): ReturnType<typeof composeSignatureBase> {
  return composeSignatureBase(request, readInnerList(`s=${components}`, "s"), createFieldDictionaryReader(request));
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

describe("composeSignatureBase", () => {
  it("composes the -01 App. E.2.1 base, reading the Signature-Agent dictionary member", () => {
    const request = createTestRequest({ "Signature-Agent": VECTOR_E21_DICTIONARY.signatureAgent });
    const base = composeSignatureBase(request, readInnerList(VECTOR_E21_DICTIONARY.signatureInput, "sig2"), createFieldDictionaryReader(request));
    expect(base).toEqual({ ok: true, data: VECTOR_E21_DICTIONARY.base });
    expect(byteLength(VECTOR_E21_DICTIONARY.base)).toBe(371);
  });

  it("composes the -01 App. E.2.2 base, keeping the legacy sf-string Signature-Agent value quoted", () => {
    const request = createTestRequest({ "Signature-Agent": VECTOR_E22_LEGACY.signatureAgent });
    const base = composeSignatureBase(request, readInnerList(VECTOR_E22_LEGACY.signatureInput, "sig2"), createFieldDictionaryReader(request));
    expect(base).toEqual({ ok: true, data: VECTOR_E22_LEGACY.base });
    expect(byteLength(VECTOR_E22_LEGACY.base)).toBe(349);
  });

  it("composes the RFC 9421 B.2.6 signature base byte for byte", () => {
    const request = createTestRequest();
    const base = composeSignatureBase(request, readInnerList(VECTOR_B26.signatureInput, "sig-b26"), createFieldDictionaryReader(request));
    expect(base).toEqual({ ok: true, data: VECTOR_B26.base });
    expect(byteLength(VECTOR_B26.base)).toBe(284);
  });

  it("derives @authority lowercased without the default port, and @path, @query, @target-uri and @method", () => {
    const request = createTestRequest({}, "https://Example.COM:443/a/b?x=1&y");
    expect(composeFor(request, '("@authority" "@path" "@query" "@target-uri" "@method")')).toEqual({
      ok: true,
      data: [
        '"@authority": example.com',
        '"@path": /a/b',
        '"@query": ?x=1&y',
        '"@target-uri": https://example.com/a/b?x=1&y',
        '"@method": POST',
        '"@signature-params": ("@authority" "@path" "@query" "@target-uri" "@method")',
      ].join("\n"),
    });
  });

  it("derives @query as ? and @path as / when the URL has neither", () => {
    expect(composeFor(createTestRequest({}, "https://example.com"), '("@query" "@path")')).toEqual({
      ok: true,
      data: '"@query": ?\n"@path": /\n"@signature-params": ("@query" "@path")',
    });
  });

  it("keeps a non-default port in @authority", () => {
    expect(composeFor(createTestRequest({}, "https://example.com:8443/"), '("@authority")')).toEqual({
      ok: true,
      data: '"@authority": example.com:8443\n"@signature-params": ("@authority")',
    });
  });

  it("reads a plain header field whatever case the request sent its name in", () => {
    expect(composeFor(createTestRequest({ "X-Test": "a\tb" }), '("x-test")')).toEqual({
      ok: true,
      data: '"x-test": a\tb\n"@signature-params": ("x-test")',
    });
  });

  const missing: ReadonlyArray<{ name: string; headers: Record<string, string>; components: string; component: string }> = [
    { name: "no Signature-Agent header", headers: {}, components: '("signature-agent";key="sig2")', component: '"signature-agent";key="sig2"' },
    {
      name: "a Signature-Agent dictionary without the member",
      headers: { "Signature-Agent": 'other="https://signature-agent.test"' },
      components: '("signature-agent";key="sig2")',
      component: '"signature-agent";key="sig2"',
    },
    {
      name: "a Signature-Agent that is not a dictionary",
      headers: { "Signature-Agent": '"https://signature-agent.test"' },
      components: '("signature-agent";key="sig2")',
      component: '"signature-agent";key="sig2"',
    },
    { name: "an absent plain header", headers: {}, components: '("x-absent")', component: '"x-absent"' },
  ];

  for (const { name, headers, components, component } of missing) {
    it(`fails component-missing for ${name}`, () => {
      expect(composeFor(createTestRequest(headers), components)).toEqual({ ok: false, error: { reason: "component-missing", component } });
    });
  }

  for (const component of [
    '"@request-target"',
    '"@query-param";name="x"',
    '"@authority";req',
    '"content-type";sf',
    '"signature-agent";key=sig2',
    '"signature-agent";key="sig2";bs',
  ]) {
    it(`fails unsupported-component for ${component}`, () => {
      expect(composeFor(createTestRequest({ "Signature-Agent": 'sig2="https://signature-agent.test"' }), `(${component})`)).toEqual({
        ok: false,
        error: { reason: "unsupported-component", component },
      });
    });
  }

  it("fails duplicate-component for a component covered twice", () => {
    expect(composeFor(createTestRequest(), '("@authority" "@authority")')).toEqual({
      ok: false,
      error: { reason: "duplicate-component", component: '"@authority"' },
    });
  });

  const malformed: ReadonlyArray<{ name: string; headers: Record<string, string>; components: string; component: string }> = [
    { name: "a component that is not a string", headers: {}, components: "(tok)", component: "tok" },
    { name: "an uppercase field name", headers: {}, components: '("Date")', component: '"Date"' },
    { name: "a header value outside visible ASCII", headers: { "X-Test": "é" }, components: '("x-test")', component: '"x-test"' },
  ];

  for (const { name, headers, components, component } of malformed) {
    it(`fails malformed-component for ${name}`, () => {
      expect(composeFor(createTestRequest(headers), components)).toEqual({ ok: false, error: { reason: "malformed-component", component } });
    });
  }
});

describe("composeSignatureBase with a supplied dictionary reader", () => {
  it("reads a keyed field's member through the reader, not the request", () => {
    const dictionary = new Map([
      ["sig2", { kind: "item" as const, value: { type: "string" as const, value: "https://reader.test" }, params: new Map() }],
    ]);
    const request = createTestRequest({ "Signature-Agent": 'sig2="https://request.test"' });
    const read = (name: string) => (name === "signature-agent" ? dictionary : undefined);
    expect(composeSignatureBase(request, readInnerList('s=("signature-agent";key="sig2")', "s"), read)).toEqual({
      ok: true,
      data: '"signature-agent";key="sig2": "https://reader.test"\n"@signature-params": ("signature-agent";key="sig2")',
    });
  });
});

describe("createFieldDictionaryReader", () => {
  function createCountingRequest(headers: Record<string, string>): { request: Request; reads: string[] } {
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
    return { request: new CountingRequest("https://example.com/"), reads };
  }

  it("answers the parsed dictionary, reading the field once across repeated calls", () => {
    const { request, reads } = createCountingRequest({ "Signature-Agent": 'sig2="https://signature-agent.test"' });
    const read = createFieldDictionaryReader(request);
    const first = read("signature-agent");
    expect([first === read("signature-agent"), first, reads]).toEqual([
      true,
      new Map([["sig2", { kind: "item", value: { type: "string", value: "https://signature-agent.test" }, params: new Map() }]]),
      ["signature-agent"],
    ]);
  });

  for (const { name, headers } of [
    { name: "an absent field", headers: {} },
    { name: "a field that is not a dictionary", headers: { "Signature-Agent": '"https://signature-agent.test"' } },
  ]) {
    it(`answers undefined for ${name}, reading it once across repeated calls`, () => {
      const { request, reads } = createCountingRequest(headers);
      const read = createFieldDictionaryReader(request);
      expect([read("signature-agent"), read("signature-agent"), reads]).toEqual([undefined, undefined, ["signature-agent"]]);
    });
  }

  it("reads each field name on its own", () => {
    const { request, reads } = createCountingRequest({ "Signature-Agent": "a=1", "X-Other": "b=2" });
    const read = createFieldDictionaryReader(request);
    expect([read("signature-agent")?.has("a"), read("x-other")?.has("b"), read("signature-agent")?.has("a"), reads]).toEqual([
      true,
      true,
      true,
      ["signature-agent", "x-other"],
    ]);
  });
});
