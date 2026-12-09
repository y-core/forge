import { describe, expect, it } from "bun:test";

import { ReleaseError } from "./types";

describe("ReleaseError", () => {
  it("is an Error carrying its own name, its kind and its message", () => {
    const error = new ReleaseError("git-error", "git tag failed");
    expect([error instanceof Error, error.name, error.kind, error.message]).toEqual([true, "ReleaseError", "git-error", "git tag failed"]);
  });
});
