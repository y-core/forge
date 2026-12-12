import { describe, expect, it } from "bun:test";

describe("the testing/d1 barrel", () => {
  it("exports no sql tag, so no fragment it mints reaches app code", async () => {
    expect("sql" in (await import("./mod"))).toBe(false);
  });
});
