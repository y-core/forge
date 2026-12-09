import { describe, expect, it } from "bun:test";

import { createErrorPageWith, fallbackErrorDocument } from "./error-page";
import { buildGuardChain } from "./middleware-chain";
import * as appBarrel from "./mod";

describe("app barrel", () => {
  it("carries neither error-page seam, so no consumer reaches the disclosure", () => {
    expect([createErrorPageWith, fallbackErrorDocument].filter((seam) => Object.values<unknown>(appBarrel).includes(seam))).toEqual([]);
  });

  it("does not carry buildGuardChain", () => {
    expect(Object.values<unknown>(appBarrel).includes(buildGuardChain)).toBe(false);
  });
});
