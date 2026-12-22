import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";

import { checkModernCss } from "./modern-css";
import { MODERN_CSS_DEFERRED } from "./modern-css-deferred";

const root = resolve(import.meta.dir, "../../../..");

describe("MODERN_CSS_DEFERRED", () => {
  it("holds only entries checkModernCss accepts against forge's own tree: owned, listed once, and each still violated", () => {
    const refused = checkModernCss({ root, sources: ["src/ui"], deferred: MODERN_CSS_DEFERRED })
      .findings.filter((finding) => finding.rule === undefined && finding.message.includes(" defers `"))
      .map((finding) => finding.message);

    expect(refused).toEqual([]);
  });
});
