import { describe, expect, it } from "bun:test";

import { parseStructuredDictionary, parseStructuredItem, serializeStructuredInnerList, serializeStructuredItem } from "./structured-field";
import type { StructuredInnerList, StructuredItem } from "./types";
import { VECTOR_B26, VECTOR_E21_DICTIONARY, VECTOR_E22_LEGACY } from "./vectors.fixture";

function readMember(header: string, value: string, label: string): StructuredItem | StructuredInnerList {
  const parsed = parseStructuredDictionary(header, value);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const member = parsed.data.get(label);
  if (member === undefined) throw new Error(`no member ${label}`);
  return member;
}

function readInnerList(value: string, label: string): StructuredInnerList {
  const member = readMember("Signature-Input", value, label);
  if (member.kind !== "inner-list") throw new Error(`${label} is not an inner list`);
  return member;
}

function readItem(header: string, value: string, label: string): StructuredItem {
  const member = readMember(header, value, label);
  if (member.kind !== "item") throw new Error(`${label} is not an item`);
  return member;
}

describe("parseStructuredDictionary", () => {
  it("parses the -01 App. E.2.1 Signature-Input into one inner list with its items and parameters", () => {
    const list = readInnerList(VECTOR_E21_DICTIONARY.signatureInput, "sig2");
    expect(list.items).toEqual([
      { kind: "item", value: { type: "string", value: "@authority" }, params: new Map() },
      { kind: "item", value: { type: "string", value: "signature-agent" }, params: new Map([["key", { type: "string", value: "sig2" }]]) },
    ]);
    expect([...list.params]).toEqual([
      ["created", { type: "integer", value: 1735689600 }],
      ["keyid", { type: "string", value: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U" }],
      ["alg", { type: "string", value: "ed25519" }],
      ["expires", { type: "integer", value: 4889289600 }],
      ["nonce", { type: "string", value: "n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==" }],
      ["tag", { type: "string", value: "web-bot-auth" }],
    ]);
  });

  it("holds the dictionary as one member when the field has one", () => {
    const parsed = parseStructuredDictionary("Signature-Input", VECTOR_E21_DICTIONARY.signatureInput);
    expect(parsed.ok ? [...parsed.data.keys()] : parsed).toEqual(["sig2"]);
  });

  for (const { name, vector } of [
    { name: "-01 App. E.2.1", vector: VECTOR_E21_DICTIONARY },
    { name: "-01 App. E.2.2", vector: VECTOR_E22_LEGACY },
    { name: "RFC 9421 App. B.2.6", vector: VECTOR_B26 },
  ]) {
    it(`round-trips the ${name} Signature-Input member byte for byte`, () => {
      expect(`${vector.label}=${serializeStructuredInnerList(readInnerList(vector.signatureInput, vector.label))}`).toBe(vector.signatureInput);
    });
  }

  it("decodes the -01 App. E.2.1 Signature byte sequence to 64 bytes and re-serializes it unchanged", () => {
    const item = readItem("Signature", VECTOR_E21_DICTIONARY.signature, "sig2");
    expect(item.value.type === "bytes" ? item.value.value.length : item.value).toBe(64);
    expect(`sig2=${serializeStructuredItem(item)}`).toBe(VECTOR_E21_DICTIONARY.signature);
  });

  it("parses a token with a bare boolean parameter, a bare member as true, and ?0 as false", () => {
    const parsed = parseStructuredDictionary("Signature-Input", "a=tok;x, b, c=?0");
    expect(parsed.ok ? [...parsed.data] : parsed).toEqual([
      ["a", { kind: "item", value: { type: "token", value: "tok" }, params: new Map([["x", { type: "boolean", value: true }]]) }],
      ["b", { kind: "item", value: { type: "boolean", value: true }, params: new Map() }],
      ["c", { kind: "item", value: { type: "boolean", value: false }, params: new Map() }],
    ]);
  });

  it("parses a negative integer, a token holding : and /, and a key opening with *", () => {
    const parsed = parseStructuredDictionary("Signature-Input", "*k=-42, t=a:b/c");
    expect(parsed.ok ? [...parsed.data] : parsed).toEqual([
      ["*k", { kind: "item", value: { type: "integer", value: -42 }, params: new Map() }],
      ["t", { kind: "item", value: { type: "token", value: "a:b/c" }, params: new Map() }],
    ]);
  });

  it("accepts a 15-digit integer", () => {
    const parsed = parseStructuredDictionary("Signature-Input", "a=999999999999999");
    expect(parsed.ok ? parsed.data.get("a") : parsed).toEqual({
      kind: "item",
      value: { type: "integer", value: 999999999999999 },
      params: new Map(),
    });
  });

  it("decodes escaped quote and backslash in a string and re-serializes them escaped", () => {
    const item = readItem("Signature-Agent", String.raw`a="q\"x\\y"`, "a");
    expect(item.value).toEqual({ type: "string", value: String.raw`q"x\y` });
    expect(serializeStructuredItem(item)).toBe(String.raw`"q\"x\\y"`);
  });

  it("keeps first-seen member order and the last value of a repeated key, across spaces and tabs around commas", () => {
    const parsed = parseStructuredDictionary("Signature-Input", "a=1 ,\tb=2, a=3");
    expect(parsed.ok ? [...parsed.data] : parsed).toEqual([
      ["a", { kind: "item", value: { type: "integer", value: 3 }, params: new Map() }],
      ["b", { kind: "item", value: { type: "integer", value: 2 }, params: new Map() }],
    ]);
  });

  it("keeps the last value of a repeated parameter, in its first-seen place", () => {
    const item = readItem("Signature-Input", "a=1;x=1;y=2;x=3", "a");
    expect([...item.params]).toEqual([
      ["x", { type: "integer", value: 3 }],
      ["y", { type: "integer", value: 2 }],
    ]);
  });

  it("ignores leading and trailing spaces around the field value", () => {
    const parsed = parseStructuredDictionary("Signature-Input", "  a=1  ");
    expect(parsed.ok ? [...parsed.data] : parsed).toEqual([["a", { kind: "item", value: { type: "integer", value: 1 }, params: new Map() }]]);
  });

  it("parses spaces inside an inner list and after a parameter separator", () => {
    const list = readInnerList('a=( "x"  "y";  k=1 );p', "a");
    expect(serializeStructuredInnerList(list)).toBe('("x" "y";k=1);p');
  });

  it("parses an empty field value as an empty dictionary", () => {
    expect(parseStructuredDictionary("Signature", "")).toEqual({ ok: true, data: new Map() });
  });

  it("names the header and member when an inner list is cut off", () => {
    expect(parseStructuredDictionary("Signature-Input", 'sig1=("@authority";created=1')).toEqual({
      ok: false,
      error: {
        header: "Signature-Input",
        member: "sig1",
        offset: 28,
        message: 'Signature-Input: member "sig1": expected ")" or a space in an inner list at offset 28',
      },
    });
  });

  it("names the header and member at the first byte that is not base64 in a Signature member", () => {
    expect(parseStructuredDictionary("Signature", "sig1=:CGok!A==:")).toEqual({
      ok: false,
      error: { header: "Signature", member: "sig1", offset: 10, message: 'Signature: member "sig1": invalid byte sequence at offset 10' },
    });
  });

  it("names no member when the failure is at a member key", () => {
    expect(parseStructuredDictionary("Signature-Input", 'sig1=("@authority"), Sig2=("@authority")')).toEqual({
      ok: false,
      error: { header: "Signature-Input", member: undefined, offset: 21, message: "Signature-Input: expected a key at offset 21" },
    });
  });

  it("counts the offset into the field value as sent, leading spaces included", () => {
    const parsed = parseStructuredDictionary("Signature", "  a=?2");
    expect(parsed.ok ? parsed : parsed.error.offset).toBe(5);
  });

  const failures: ReadonlyArray<{ value: string; member: string | undefined; offset: number; problem: string }> = [
    { value: 'sig1=("@authority");keyid="abc', member: "sig1", offset: 30, problem: "unterminated string" },
    { value: 'a="ab\\', member: "a", offset: 6, problem: "unterminated string" },
    { value: 'sig1=("@authority");created=1.5', member: "sig1", offset: 29, problem: "decimals are not supported" },
    { value: "a=1,", member: undefined, offset: 4, problem: "trailing comma" },
    { value: "a=1 b=2", member: undefined, offset: 4, problem: 'expected "," between members' },
    { value: 'a="x\\n"', member: "a", offset: 5, problem: "invalid escape in string" },
    { value: 'a="é"', member: "a", offset: 3, problem: "invalid character in string" },
    { value: 'a="x\ty"', member: "a", offset: 4, problem: "invalid character in string" },
    { value: 'a="x\u007f"', member: "a", offset: 4, problem: "invalid character in string" },
    { value: "a=1234567890123456", member: "a", offset: 17, problem: "integer has more than 15 digits" },
    { value: "a=-x", member: "a", offset: 3, problem: "expected a digit" },
    { value: "a=:AAAA", member: "a", offset: 7, problem: "unterminated byte sequence" },
    { value: "a=:A:", member: "a", offset: 2, problem: "invalid byte sequence" },
    { value: "a=?2", member: "a", offset: 3, problem: "invalid boolean" },
    { value: "a=@1", member: "a", offset: 2, problem: "unsupported item type" },
    { value: 'a=%"x"', member: "a", offset: 2, problem: "unsupported item type" },
    { value: "a=)", member: "a", offset: 2, problem: "expected an item" },
    { value: "a=1;", member: "a", offset: 4, problem: "expected a key" },
    { value: "a=1;K", member: "a", offset: 4, problem: "expected a key" },
    { value: 'a=("x"', member: "a", offset: 6, problem: 'expected ")" or a space in an inner list' },
    { value: "a=(", member: "a", offset: 3, problem: 'expected ")" or a space in an inner list' },
    { value: 'a=("x""y")', member: "a", offset: 6, problem: 'expected ")" or a space in an inner list' },
    { value: "A=1", member: undefined, offset: 0, problem: "expected a key" },
  ];

  for (const { value, member, offset, problem } of failures) {
    it(`refuses ${JSON.stringify(value)} with "${problem}" at offset ${offset}`, () => {
      const memberClause = member === undefined ? "" : `member "${member}": `;
      expect(parseStructuredDictionary("Signature-Input", value)).toEqual({
        ok: false,
        error: { header: "Signature-Input", member, offset, message: `Signature-Input: ${memberClause}${problem} at offset ${offset}` },
      });
    });
  }
});

describe("parseStructuredItem", () => {
  it("parses the legacy sf-string Signature-Agent as a string with no parameters", () => {
    expect(parseStructuredItem("Signature-Agent", '"https://signature-agent.test"')).toEqual({
      ok: true,
      data: { kind: "item", value: { type: "string", value: "https://signature-agent.test" }, params: new Map() },
    });
  });

  it("parses an item's parameters", () => {
    expect(parseStructuredItem("Signature-Agent", '"x";a=1;b')).toEqual({
      ok: true,
      data: {
        kind: "item",
        value: { type: "string", value: "x" },
        params: new Map<string, unknown>([
          ["a", { type: "integer", value: 1 }],
          ["b", { type: "boolean", value: true }],
        ]),
      },
    });
  });

  it("refuses characters after the item, naming the header and no member", () => {
    expect(parseStructuredItem("Signature-Agent", 'sig2="https://signature-agent.test"')).toEqual({
      ok: false,
      error: {
        header: "Signature-Agent",
        member: undefined,
        offset: 4,
        message: "Signature-Agent: trailing characters after the item at offset 4",
      },
    });
  });

  it("refuses an empty field value", () => {
    expect(parseStructuredItem("Signature-Agent", "")).toEqual({
      ok: false,
      error: { header: "Signature-Agent", member: undefined, offset: 0, message: "Signature-Agent: expected an item at offset 0" },
    });
  });
});

describe("serializeStructuredItem", () => {
  const items: ReadonlyArray<{ input: StructuredItem; expected: string }> = [
    { input: { kind: "item", value: { type: "integer", value: -7 }, params: new Map() }, expected: "-7" },
    { input: { kind: "item", value: { type: "token", value: "tok" }, params: new Map() }, expected: "tok" },
    { input: { kind: "item", value: { type: "bytes", value: new Uint8Array([0xff, 0xfe]) }, params: new Map() }, expected: "://4=:" },
    { input: { kind: "item", value: { type: "boolean", value: false }, params: new Map() }, expected: "?0" },
    { input: { kind: "item", value: { type: "boolean", value: true }, params: new Map() }, expected: "?1" },
    {
      input: {
        kind: "item",
        value: { type: "string", value: "signature-agent" },
        params: new Map([
          ["key", { type: "string", value: "sig2" }],
          ["on", { type: "boolean", value: true }],
          ["off", { type: "boolean", value: false }],
        ]),
      },
      expected: '"signature-agent";key="sig2";on;off=?0',
    },
  ];

  for (const { input, expected } of items) {
    it(`serializes to ${expected}`, () => {
      expect(serializeStructuredItem(input)).toBe(expected);
    });
  }
});

describe("serializeStructuredInnerList", () => {
  it("serializes an empty inner list with its parameters", () => {
    expect(serializeStructuredInnerList({ kind: "inner-list", items: [], params: new Map([["created", { type: "integer", value: 1 }]]) })).toBe(
      "();created=1",
    );
  });
});
