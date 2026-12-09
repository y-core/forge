import { describe, expect, it } from "bun:test";

import { assertD1BindValues } from "./bind-values";

describe("assertD1BindValues", () => {
  it("takes every value a real D1 bind takes", () => {
    expect(() =>
      assertD1BindValues([null, 0, "a", false, [0, 255], new ArrayBuffer(2), new Uint8Array(2), new DataView(new ArrayBuffer(1))]),
    ).not.toThrow();
  });

  const refused: { name: string; value: unknown; message: string }[] = [
    { name: "undefined", value: undefined, message: "D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'" },
    { name: "a plain object", value: { id: 1 }, message: "D1_TYPE_ERROR: Type 'object' not supported for value '[object Object]'" },
    { name: "an array holding a value outside a byte", value: [256], message: "D1_TYPE_ERROR: Type 'object' not supported for value '256'" },
    { name: "a bigint", value: 1n, message: "D1_TYPE_ERROR: Type 'bigint' not supported for value '1'" },
  ];

  for (const { name, value, message } of refused) {
    it(`refuses ${name} with D1's own message`, () => {
      expect(() => assertD1BindValues(["ok", value])).toThrow(new Error(message));
    });
  }
});
