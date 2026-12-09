import { describe, expect, it } from "bun:test";

import { countComments, findMember, formatPath, parseJsoncTree, skipTrivia, stripJsonc } from "./jsonc";

describe("skipTrivia()", () => {
  it("skips whitespace", () => {
    expect(skipTrivia("   x", 0)).toBe(3);
  });

  it("skips line comments", () => {
    const src = "// note\nx";
    expect(src[skipTrivia(src, 0)]).toBe("x");
  });

  it("skips block comments, including multi-line ones", () => {
    const src = "/* a\n b */ x";
    expect(src[skipTrivia(src, 0)]).toBe("x");
  });

  it("skips a run of mixed trivia", () => {
    const src = "  // one\n  /* two */  x";
    expect(src[skipTrivia(src, 0)]).toBe("x");
  });
});

describe("stripJsonc() — trailing commas are token-aware", () => {
  it("does not corrupt a comma inside a string value", () => {
    const src = `{"a": "x, }"}`;
    expect(JSON.parse(stripJsonc(src)).a).toBe("x, }");
  });

  it("does not corrupt a comma-bracket sequence inside a string", () => {
    const src = `{"a": "trailing, ] here"}`;
    expect(JSON.parse(stripJsonc(src)).a).toBe("trailing, ] here");
  });

  it("leaves `//` and `/* */` inside a string alone", () => {
    expect(JSON.parse(stripJsonc('{"u": "http://x", "b": "a/*b*/c"}')) as unknown).toEqual({ u: "http://x", b: "a/*b*/c" });
  });

  it("does not let an escaped quote end the string", () => {
    expect(JSON.parse(stripJsonc('{"a": "x\\"// y"}')) as unknown).toEqual({ a: 'x"// y' });
  });

  it("still removes a real trailing comma separated by a comment", () => {
    const src = `{"a": 1, // note\n}`;
    expect(JSON.parse(stripJsonc(src))).toEqual({ a: 1 });
  });
});

describe("stripJsonc()", () => {
  it("passes plain JSON through unchanged", () => {
    const input = `{"name":"test","value":42}`;
    expect(stripJsonc(input)).toBe(input);
  });

  it("removes line comments", () => {
    const input = `{
  // this is a comment
  "name": "test"
}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.name).toBe("test");
  });

  it("removes block comments", () => {
    const input = `{"name": /* comment */ "test"}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.name).toBe("test");
  });

  it("removes trailing commas in objects", () => {
    const input = `{"name": "test",}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.name).toBe("test");
  });

  it("removes trailing commas in arrays", () => {
    const input = `{"items": [1, 2, 3,]}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.items).toEqual([1, 2, 3]);
  });

  it("does not strip // inside a string value", () => {
    const input = `{"url": "https://example.com"}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.url).toBe("https://example.com");
  });

  it("handles escaped quotes inside strings", () => {
    const input = `{"msg": "say \\"hello\\""}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.msg).toBe(`say "hello"`);
  });

  it("handles multiline block comments", () => {
    const input = `{
  /*
   * multi
   * line
   */
  "ok": true
}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.ok).toBe(true);
  });

  it("handles nested trailing commas", () => {
    const input = `{
  "a": {
    "b": [1, 2,],
  },
}`;
    const result = JSON.parse(stripJsonc(input));
    expect(result.a.b).toEqual([1, 2]);
  });
});

describe("parseJsoncTree()", () => {
  it("locates a member's key and value spans", () => {
    const src = `{"a": "v"}`;
    const tree = parseJsoncTree(src);
    expect(tree.ok).toBe(true);
    if (!tree.ok) return;
    const member = findMember(tree.data, "a");
    expect(src.slice(member!.keyStart, member!.keyEnd)).toBe(`"a"`);
    expect(src.slice(member!.value.start, member!.value.end)).toBe(`"v"`);
  });

  it("locates spans past comments and odd whitespace", () => {
    const src = `{\n  // note\n  "a"  :  42 // trailing\n}`;
    const tree = parseJsoncTree(src);
    if (!tree.ok) throw new Error(tree.error.message);
    const member = findMember(tree.data, "a")!;
    expect(src.slice(member.value.start, member.value.end)).toBe("42");
    expect(member.value.kind).toBe("number");
  });

  it("does not mistake a brace inside a string for structure", () => {
    const src = `{"a": "https://x.test/{}", "b": 1}`;
    const tree = parseJsoncTree(src);
    if (!tree.ok) throw new Error(tree.error.message);
    expect(tree.data.kind).toBe("object");
    expect(findMember(tree.data, "b")).toBeDefined();
  });

  it("parses arrays and records element spans", () => {
    const src = `{"kv": [{"binding": "A"}]}`;
    const tree = parseJsoncTree(src);
    if (!tree.ok) throw new Error(tree.error.message);
    const kv = findMember(tree.data, "kv")!;
    expect(kv.value.kind).toBe("array");
    if (kv.value.kind !== "array") return;
    expect(src.slice(kv.value.elements[0]?.start, kv.value.elements[0]?.end)).toBe(`{"binding": "A"}`);
  });

  it("tolerates trailing commas", () => {
    const tree = parseJsoncTree(`{"a": 1,}`);
    expect(tree.ok).toBe(true);
  });

  it("reports the offset of a syntax error", () => {
    const tree = parseJsoncTree(`{"a": }`);
    expect(tree.ok).toBe(false);
    if (tree.ok) return;
    expect(tree.error.offset).toBeGreaterThan(0);
  });

  it("reports an unterminated string rather than accepting the value it opened, nested or at the root", () => {
    expect([parseJsoncTree(`{"a": "x`), parseJsoncTree(`"abc`)]).toEqual([
      { ok: false, error: { message: "unterminated string", offset: 6 } },
      { ok: false, error: { message: "unterminated string", offset: 0 } },
    ]);
  });

  it("rejects a bare token that is no JSON number, boolean or null, at the token's offset", () => {
    for (const token of ["undefined", "NaN", "0x10", "+1", "01", "1.", "tru"]) {
      const tree = parseJsoncTree(`{"a": ${token}}`);
      expect([token, tree.ok, tree.ok ? undefined : tree.error.offset]).toEqual([token, false, 6]);
    }
  });

  it("accepts every JSON number form", () => {
    for (const token of ["0", "-0", "12", "-3.25", "1e9", "2.5E-3"]) expect(parseJsoncTree(`{"a": ${token}}`).ok).toBe(true);
  });

  it("rejects trailing content after the root value", () => {
    const tree = parseJsoncTree(`{"a": 1} garbage`);
    expect(tree.ok).toBe(false);
  });

  it("agrees with JSON.parse on every value in a realistic config", () => {
    const src = `{\n  // a comment with https:// in it\n  "name": "jsonc-fixture",\n  "url": "https://x.test", // trailing\n  "n": [1, 2,],\n}`;
    const tree = parseJsoncTree(src);
    expect(tree.ok).toBe(true);
    expect(JSON.parse(stripJsonc(src))).toEqual({ name: "jsonc-fixture", url: "https://x.test", n: [1, 2] });
  });
});

describe("countComments()", () => {
  it("counts line and block comments", () => {
    expect(countComments(`{\n// one\n/* two */ "a": 1 // three\n}`)).toBe(3);
  });

  it("does not count // inside a string", () => {
    expect(countComments(`{"url": "https://example.com"}`)).toBe(0);
  });

  it("returns zero for plain JSON", () => {
    expect(countComments(`{"a": 1}`)).toBe(0);
  });
});

describe("formatPath()", () => {
  it("renders keys and indices the way a user would point at them", () => {
    expect(formatPath(["kv_namespaces", 0, "id"])).toBe("kv_namespaces[0].id");
    expect(formatPath(["vars"])).toBe("vars");
    expect(formatPath([])).toBe("");
  });
});
