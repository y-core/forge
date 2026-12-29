import { describe, expect, it } from "bun:test";

describe("the testing/d1 barrel", () => {
  it("exports no sql tag, so no fragment it mints reaches app code", async () => {
    expect("sql" in (await import("./mod"))).toBe(false);
  });

  it("exports the query recorder and the three budget functions beside the openers", async () => {
    const names = ["createQueryRecorder", "defineQueryBudgets", "evaluateQueryBudget", "measureQueryBudgets"];
    const barrel = await import("./mod");
    expect(names.filter((name) => !Object.hasOwn(barrel, name))).toEqual([]);
  });
});
