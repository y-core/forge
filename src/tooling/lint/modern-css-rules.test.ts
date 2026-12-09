import { describe, expect, it } from "bun:test";

import { MODERN_CSS_CITED_RULES, MODERN_CSS_RULES, getModernCssRule } from "./modern-css-rules";
import type { ModernCssCitedRuleId, ModernCssRuleId } from "./types";

const fixedMinted = Object.keys(MODERN_CSS_RULES) as ModernCssRuleId[];

const fixedCited = Object.keys(MODERN_CSS_CITED_RULES) as ModernCssCitedRuleId[];

describe("getModernCssRule()", () => {
  it("resolves every minted id to its own row, over a table that is not empty", () => {
    const unresolved = fixedMinted.filter((id) => getModernCssRule(id) !== MODERN_CSS_RULES[id]);

    expect({ minted: fixedMinted.length === 0, unresolved }).toEqual({ minted: false, unresolved: [] });
  });

  it("resolves every cited id to the corpus row rather than to a minted one, over a table that is not empty", () => {
    const unresolved = fixedCited.filter((id) => getModernCssRule(id) !== MODERN_CSS_CITED_RULES[id]);

    expect({ cited: fixedCited.length === 0, unresolved }).toEqual({ cited: false, unresolved: [] });
  });
});

describe("MODERN_CSS_RULES — the ids it may mint", () => {
  it("mints no id it also cites, which would shadow the cited row", () => {
    expect(fixedMinted.filter((id) => (fixedCited as string[]).includes(id))).toEqual([]);
  });
});

describe("MODERN_CSS_RULES — what a finding can promise", () => {
  it("fails only on the textual tier, the one tier the check reads source to decide", () => {
    expect(fixedMinted.filter((id) => getModernCssRule(id).severity === "fail" && getModernCssRule(id).tier !== "A")).toEqual([]);
  });
});
