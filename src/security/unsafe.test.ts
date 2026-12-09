import { describe, expect, it } from "bun:test";

import { UNSAFE_CSP_SOURCES, unsafeEval, unsafeHashes, unsafeInline, wasmUnsafeEval } from "./unsafe";

describe("unsafe CSP source placeholders", () => {
  it("are symbols carrying their documented description", () => {
    expect(unsafeInline.description).toBe("@y-core/forge/csp-unsafe-inline");
    expect(unsafeEval.description).toBe("@y-core/forge/csp-unsafe-eval");
    expect(unsafeHashes.description).toBe("@y-core/forge/csp-unsafe-hashes");
    expect(wasmUnsafeEval.description).toBe("@y-core/forge/csp-wasm-unsafe-eval");
  });

  it("are not interned, so no string can reconstruct one", () => {
    for (const { placeholder } of UNSAFE_CSP_SOURCES) {
      expect(typeof placeholder).toBe("symbol");
      expect(Symbol.keyFor(placeholder)).toBeUndefined();
    }
  });
});

describe("UNSAFE_CSP_SOURCES", () => {
  it("covers the four placeholders exactly once each", () => {
    expect(UNSAFE_CSP_SOURCES.map((s) => s.placeholder)).toEqual([unsafeInline, unsafeEval, unsafeHashes, wasmUnsafeEval]);
  });

  it("is unique by placeholder and by token", () => {
    expect(new Set(UNSAFE_CSP_SOURCES.map((s) => s.placeholder)).size).toBe(UNSAFE_CSP_SOURCES.length);
    expect(new Set(UNSAFE_CSP_SOURCES.map((s) => s.token)).size).toBe(UNSAFE_CSP_SOURCES.length);
  });

  it("names tokens that are lowercase, quoted CSP keywords", () => {
    for (const { token } of UNSAFE_CSP_SOURCES) {
      expect(token).toBe(token.toLowerCase());
      expect(token).toMatch(/^'[a-z-]+'$/);
    }
  });
});
