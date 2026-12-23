import { describe, expect, it } from "bun:test";

import { countComments, stripJsonc } from "./jsonc";
import { applyJsoncEdits } from "./jsonc-edit";

function apply(src: string, edits: Parameters<typeof applyJsoncEdits>[1]): string {
  const res = applyJsoncEdits(src, edits);
  if (!res.ok) throw new Error(`unexpected refusal: ${res.error.message}`);
  return res.data;
}

function refusal(src: string, edits: Parameters<typeof applyJsoncEdits>[1]): string {
  const res = applyJsoncEdits(src, edits);
  if (res.ok) throw new Error("expected a refusal, got a successful edit");
  return res.error.message;
}

describe("applyJsoncEdits() — replacing an existing value", () => {
  it("replaces a string in place", () => {
    expect(apply(`{"a": "old"}`, [{ path: ["a"], value: "new" }])).toBe(`{"a": "new"}`);
  });

  it("replaces a number without touching its neighbors", () => {
    expect(apply(`{"a": 1, "b": 2}`, [{ path: ["b"], value: 42 }])).toBe(`{"a": 1, "b": 42}`);
  });

  it("replaces inside an array element", () => {
    const src = `{"kv": [{"binding": "A", "id": "old"}]}`;
    expect(apply(src, [{ path: ["kv", 0, "id"], value: "new" }])).toBe(`{"kv": [{"binding": "A", "id": "new"}]}`);
  });

  it("leaves comments untouched when replacing", () => {
    const src = `{\n  // keep me\n  "a": "old" // and me\n}`;
    expect(apply(src, [{ path: ["a"], value: "new" }])).toBe(`{\n  // keep me\n  "a": "new" // and me\n}`);
  });

  it("refuses to overwrite an object with a scalar", () => {
    expect(refusal(`{"a": {"b": 1}}`, [{ path: ["a"], value: "x" }])).toMatch(/refusing to overwrite an object/);
  });

  it("refuses to overwrite an array with a scalar", () => {
    expect(refusal(`{"a": [1]}`, [{ path: ["a"], value: "x" }])).toMatch(/refusing to overwrite an array/);
  });
});

describe("applyJsoncEdits() — writing a container whole", () => {
  it("replaces an array with a longer one, keeping the comments around it", () => {
    const src = `{\n  // the list\n  "required": ["A"] // drifted\n}`;
    expect(apply(src, [{ path: ["required"], value: ["A", "B"] }])).toBe(`{\n  // the list\n  "required": ["A","B"] // drifted\n}`);
  });

  it("replaces an object with an object", () => {
    expect(apply(`{"vars": {"A": 1}, "b": 2}`, [{ path: ["vars"], value: { A: 1, B: "x" } }])).toBe(`{"vars": {"A":1,"B":"x"}, "b": 2}`);
  });

  it("inserts an object member holding an array", () => {
    expect(apply(`{"name": "w"}`, [{ path: ["secrets"], value: { required: ["K_A", "K_B"] } }])).toBe(
      `{"name": "w", "secrets": {"required":["K_A","K_B"]}}`,
    );
  });

  it("inserts an object member into a multi-line object, leaving the file parseable to the value written", () => {
    const src = `{\n  // env\n  "staging": {\n    "vars": { "MODE": "s" }\n  }\n}`;
    const out = apply(src, [{ path: ["staging", "secrets"], value: { required: ["K"] } }]);
    expect(JSON.parse(stripJsonc(out))).toEqual({ staging: { vars: { MODE: "s" }, secrets: { required: ["K"] } } });
  });

  const kindRefusals = [
    { name: "an array with an object", src: `{"a": [1]}`, value: { b: 1 }, expected: "refusing to overwrite an array at a with an object" },
    { name: "an object with an array", src: `{"a": {"b": 1}}`, value: [1], expected: "refusing to overwrite an object at a with an array" },
    { name: "a single value with an array", src: `{"a": 1}`, value: [1], expected: "refusing to overwrite a single value at a with an array" },
    {
      name: "a single value with an object",
      src: `{"a": "x"}`,
      value: { b: 1 },
      expected: "refusing to overwrite a single value at a with an object",
    },
  ];
  for (const { name, src, value, expected } of kindRefusals) {
    it(`refuses to overwrite ${name}`, () => {
      expect(refusal(src, [{ path: ["a"], value }])).toBe(expected);
    });
  }
});

describe("applyJsoncEdits() — inserting a new member", () => {
  it("inserts into a single-line object, keeping it on one line", () => {
    expect(apply(`{"binding": "A"}`, [{ path: ["id"], value: "ns-1" }])).toBe(`{"binding": "A", "id": "ns-1"}`);
  });

  it("inserts into a multi-line object with the sibling's indentation", () => {
    const src = `{\n  "binding": "A"\n}`;
    expect(apply(src, [{ path: ["id"], value: "ns-1" }])).toBe(`{\n  "binding": "A",\n  "id": "ns-1"\n}`);
  });

  it("keeps a trailing comment attached to the member it was written for", () => {
    const src = `{\n  "binding": "A" // the binding name\n}`;
    expect(apply(src, [{ path: ["id"], value: "ns-1" }])).toBe(`{\n  "binding": "A", // the binding name\n  "id": "ns-1"\n}`);
  });

  it("does not double an existing trailing comma", () => {
    const src = `{\n  "binding": "A",\n}`;
    expect(apply(src, [{ path: ["id"], value: "ns-1" }])).toBe(`{\n  "binding": "A",\n  "id": "ns-1"\n}`);
  });

  it("does not double a trailing comma in a single-line object", () => {
    expect(apply(`{ "a": 1, }`, [{ path: ["b"], value: 2 }])).toBe(`{ "a": 1, "b": 2 }`);
  });

  it("leaves a single-line trailing-comma insertion parseable", () => {
    const out = apply(`{ "a": 1, }`, [{ path: ["b"], value: 2 }]);
    expect(JSON.parse(stripJsonc(out)) as unknown).toEqual({ a: 1, b: 2 });
  });

  it("preserves CRLF in an empty multi-line object", () => {
    const src = `{\r\n  "a": {\r\n  }\r\n}`;
    expect(apply(src, [{ path: ["a", "id"], value: "x" }])).toBe(`{\r\n  "a": {\r\n    "id": "x"\r\n  }\r\n}`);
  });

  it("preserves deep indentation", () => {
    const src = `{\n  "kv": [\n    {\n      "binding": "A"\n    }\n  ]\n}`;
    expect(apply(src, [{ path: ["kv", 0, "id"], value: "ns-1" }])).toBe(
      `{\n  "kv": [\n    {\n      "binding": "A",\n      "id": "ns-1"\n    }\n  ]\n}`,
    );
  });

  it("preserves CRLF line endings", () => {
    const src = `{\r\n  "binding": "A"\r\n}`;
    expect(apply(src, [{ path: ["id"], value: "ns-1" }])).toBe(`{\r\n  "binding": "A",\r\n  "id": "ns-1"\r\n}`);
  });

  it("handles an empty single-line object", () => {
    expect(apply(`{"a": {}}`, [{ path: ["a", "id"], value: "x" }])).toBe(`{"a": { "id": "x" }}`);
  });

  it("handles an empty multi-line object", () => {
    const src = `{\n  "a": {\n  }\n}`;
    expect(apply(src, [{ path: ["a", "id"], value: "x" }])).toBe(`{\n  "a": {\n    "id": "x"\n  }\n}`);
  });

  it("inserts several members across different objects in one pass", () => {
    const src = `{\n  "kv": [\n    { "binding": "A" },\n    { "binding": "B" }\n  ]\n}`;
    const out = apply(src, [
      { path: ["kv", 0, "id"], value: "one" },
      { path: ["kv", 1, "id"], value: "two" },
    ]);
    expect(out).toBe(`{\n  "kv": [\n    { "binding": "A", "id": "one" },\n    { "binding": "B", "id": "two" }\n  ]\n}`);
  });
});

describe("applyJsoncEdits() — inserting past the comments after the last member", () => {
  it.each([
    ["with no comma", '{\n  "name": "a" /* why\n     two lines */\n}\n', '{\n  "name": "a", /* why\n     two lines */\n  "id": "NEW"\n}\n'],
    ["after a comma", '{\n  "name": "a", /* why\n     two lines */\n}\n', '{\n  "name": "a", /* why\n     two lines */\n  "id": "NEW"\n}\n'],
  ])("writes the member after a block comment that spans lines, %s", (_what, src, expected) => {
    expect(apply(src, [{ path: ["id"], value: "NEW" }])).toBe(expected);
  });

  it("reads back as the edited value, no comment lost, whatever trivia surrounds the last member", () => {
    const trivia = ["", " ", "\n  ", "\r\n  ", " // x\n", " /* x */", " /* x\n , } */", " /* x */ // y\n", "\n/* x\n*/\n", " /* x */ /* y\r\n */ "];
    const tails = trivia.flatMap((before) => [before, ...trivia.map((after) => `${before},${after}`)]);
    const wrong = tails
      .flatMap((tail) => [`{"a": 1${tail}}`, `{\n  "z": 0,\n  "a": 1${tail}}`])
      .filter((src) => {
        const out = apply(src, [{ path: ["id"], value: "NEW" }]);
        const expected = { ...(JSON.parse(stripJsonc(src)) as object), id: "NEW" };
        return JSON.stringify(JSON.parse(stripJsonc(out))) !== JSON.stringify(expected) || countComments(out) !== countComments(src);
      });
    expect(wrong).toEqual([]);
  });
});

describe("applyJsoncEdits() — refusals", () => {
  it("returns the source unchanged when there are no edits", () => {
    const src = `{ /* hi */ "a": 1 }`;
    expect(apply(src, [])).toBe(src);
  });

  it("refuses an array index that has no slot", () => {
    expect(refusal(`{"kv": []}`, [{ path: ["kv", 0, "id"], value: "x" }])).toMatch(/no element at index 0/);
  });

  it("refuses a path through a missing intermediate key", () => {
    expect(refusal(`{"a": 1}`, [{ path: ["nope", "deep"], value: "x" }])).toMatch(/no such key: nope/);
  });

  it("refuses when the source does not parse", () => {
    expect(refusal(`{"a": }`, [{ path: ["a"], value: "x" }])).toMatch(/could not parse the config for editing/);
  });

  it("refuses to replace the root", () => {
    expect(refusal(`{"a": 1}`, [{ path: [], value: "x" }])).toMatch(/cannot replace the root value/);
  });
});

describe("applyJsoncEdits() — several new members in one object", () => {
  it("separates them with commas and keeps the trailing comment with its own member", () => {
    const src = `{\n  "d1": [\n    {\n      "binding": "DB" // the binding\n    }\n  ]\n}`;
    expect(
      apply(src, [
        { path: ["d1", 0, "database_id"], value: "uuid-1" },
        { path: ["d1", 0, "database_name"], value: "PROJ_DB" },
      ]),
    ).toBe(
      `{\n  "d1": [\n    {\n      "binding": "DB", // the binding\n      "database_id": "uuid-1",\n      "database_name": "PROJ_DB"\n    }\n  ]\n}`,
    );
  });

  it("does the same without a comment", () => {
    const src = `{\n  "d1": [\n    {\n      "binding": "DB"\n    }\n  ]\n}`;
    expect(
      apply(src, [
        { path: ["d1", 0, "database_id"], value: "uuid-1" },
        { path: ["d1", 0, "database_name"], value: "PROJ_DB" },
      ]),
    ).toBe(`{\n  "d1": [\n    {\n      "binding": "DB",\n      "database_id": "uuid-1",\n      "database_name": "PROJ_DB"\n    }\n  ]\n}`);
  });

  it("keeps a single-line object on one line", () => {
    expect(
      apply(`{ "binding": "DB" }`, [
        { path: ["database_id"], value: "u" },
        { path: ["database_name"], value: "n" },
      ]),
    ).toBe(`{ "binding": "DB", "database_id": "u", "database_name": "n" }`);
  });

  it("fills an empty object with all of them", () => {
    const src = `{\n  "a": {\n  }\n}`;
    expect(
      apply(src, [
        { path: ["a", "x"], value: 1 },
        { path: ["a", "y"], value: 2 },
      ]),
    ).toBe(`{\n  "a": {\n    "x": 1,\n    "y": 2\n  }\n}`);
  });

  it("keeps a block comment inside an empty one-line object", () => {
    expect(apply(`{ "a": { /* c */ } }`, [{ path: ["a", "x"], value: 1 }])).toBe(`{ "a": { /* c */ "x": 1 } }`);
  });

  it("keeps a line comment inside an empty object, writing the new members after it", () => {
    const src = `{\r\n  "a": {\r\n    // c\r\n  }\r\n}`;
    expect(
      apply(src, [
        { path: ["a", "x"], value: 1 },
        { path: ["a", "y"], value: 2 },
      ]),
    ).toBe(`{\r\n  "a": {\r\n    // c\r\n    "x": 1,\r\n    "y": 2\r\n  }\r\n}`);
  });

  it("combines an insertion and a replacement in the same object", () => {
    const src = `{\n  "binding": "DB",\n  "database_id": "old"\n}`;
    expect(
      apply(src, [
        { path: ["database_id"], value: "new" },
        { path: ["database_name"], value: "n" },
      ]),
    ).toBe(`{\n  "binding": "DB",\n  "database_id": "new",\n  "database_name": "n"\n}`);
  });

  it("preserves CRLF across a multi-member insertion", () => {
    const src = `{\r\n  "binding": "DB"\r\n}`;
    expect(
      apply(src, [
        { path: ["a"], value: 1 },
        { path: ["b"], value: 2 },
      ]),
    ).toBe(`{\r\n  "binding": "DB",\r\n  "a": 1,\r\n  "b": 2\r\n}`);
  });
});

describe("applyJsoncEdits() — two edits to one path", () => {
  it("refuses two insertions of the same missing key, as it refuses two replacements of one value", () => {
    const src = `{ "binding": "DB" }`;
    const twice = (value: number) => ({ path: ["d1", 0, "database_id"] as (string | number)[], value });
    expect(refusal(`{ "d1": [{ "binding": "DB" }] }`, [twice(1), twice(2)])).toBe("two edits insert the same missing key at d1[0].database_id");
    expect(
      refusal(`{ "database_id": "old" }`, [
        { path: ["database_id"], value: 1 },
        { path: ["database_id"], value: 2 },
      ]),
    ).toMatch(/^edits overlap/);
    expect(apply(src, [{ path: ["database_id"], value: 1 }])).toBe(`{ "binding": "DB", "database_id": 1 }`);
  });
});

describe("applyJsoncEdits() — a duplicated key", () => {
  it("edits the occurrence the parser reads, which is the last one", () => {
    const src = `{\n  "name": "old",\n  "name": "stale"\n}`;
    const out = apply(src, [{ path: ["name"], value: "new" }]);

    expect(out).toBe(`{\n  "name": "old",\n  "name": "new"\n}`);
    expect((JSON.parse(stripJsonc(out)) as { name: string }).name).toBe("new");
  });
});
