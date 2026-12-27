import { expect, test } from "@playwright/test";

import { dropMemoryWarnings } from "./cli";

const WARNING = "cgroup working set is at least 90% of the memory limit (7421 MiB / 8192 MiB)";

test.describe("dropMemoryWarnings", () => {
  test("leaves nothing of a stderr that holds only the warning, however often, prefixed or unterminated", () => {
    expect(dropMemoryWarnings(`${WARNING}\n`)).toBe("");
    expect(dropMemoryWarnings(`${WARNING}\nworkerd: warning: ${WARNING}\n${WARNING}`)).toBe("");
  });

  test("keeps every other line as it was written", () => {
    expect(dropMemoryWarnings(`Error: before\n${WARNING}\nError: after\n`)).toBe("Error: before\nError: after\n");
    expect(dropMemoryWarnings("cgroup memory limit: 8192 MiB\n")).toBe("cgroup memory limit: 8192 MiB\n");
  });
});
