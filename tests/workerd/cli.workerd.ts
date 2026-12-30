import { expect, test } from "@playwright/test";

import { dropMemoryWarnings } from "./cli";

const WARNING = "cgroup working set is at least 90% of the memory limit (7421 MiB / 8192 MiB)";

test.describe("dropMemoryWarnings", () => {
  test("leaves nothing of a stderr that holds only the warning, however often, prefixed or unterminated", () => {
    expect(dropMemoryWarnings(`${WARNING}\n`)).toBe("");
    expect(dropMemoryWarnings(`${WARNING}\nworkerd: warning: ${WARNING}\n${WARNING}`)).toBe("");
  });

  test("leaves nothing of a warning printed in color, its color codes included", () => {
    expect(dropMemoryWarnings(`\u001B[31m${WARNING}\u001B[39m\n`)).toBe("");
    expect(dropMemoryWarnings(`Error: before\n\u001B[31m${WARNING}\u001B[39m\nError: after\n`)).toBe("Error: before\nError: after\n");
  });

  test("keeps every other line as it was written", () => {
    expect(dropMemoryWarnings(`Error: before\n${WARNING}\nError: after\n`)).toBe("Error: before\nError: after\n");
    expect(dropMemoryWarnings("cgroup memory limit: 8192 MiB\n")).toBe("cgroup memory limit: 8192 MiB\n");
    expect(dropMemoryWarnings("\u001B[31mError: colored\u001B[39m\n")).toBe("\u001B[31mError: colored\u001B[39m\n");
  });
});
