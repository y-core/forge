import { describe, expect, it } from "bun:test";

import { createBuildEnvRef, createBuildFlagRef, resolveDefine } from "./config";

describe("resolveDefine()", () => {
  const src: Record<string, string | undefined> = { DEFINED: "hello", TRUTH: "true", ONE: "1", FALSY: "0" };

  it("string literal", () => expect(resolveDefine("hello", src)).toBe('"hello"'));
  it("number literal", () => expect(resolveDefine(42, src)).toBe("42"));
  it("boolean true", () => expect(resolveDefine(true, src)).toBe("true"));
  it("boolean false", () => expect(resolveDefine(false, src)).toBe("false"));
  it("null", () => expect(resolveDefine(null, src)).toBe("null"));

  describe("createBuildEnvRef()", () => {
    it("set var → JSON-stringified value", () => expect(resolveDefine(createBuildEnvRef("DEFINED"), src)).toBe('"hello"'));
    it("unset var → undefined literal", () => expect(resolveDefine(createBuildEnvRef("MISSING"), src)).toBe("undefined"));
  });

  describe("createBuildFlagRef()", () => {
    it('"true" → true', () => expect(resolveDefine(createBuildFlagRef("TRUTH"), src)).toBe("true"));
    it('"1" → true', () => expect(resolveDefine(createBuildFlagRef("ONE"), src)).toBe("true"));
    it('"0" → false', () => expect(resolveDefine(createBuildFlagRef("FALSY"), src)).toBe("false"));
    it("unset → false", () => expect(resolveDefine(createBuildFlagRef("MISSING"), src)).toBe("false"));
  });
});
