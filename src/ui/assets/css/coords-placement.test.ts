import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const FORGE_UI = readFileSync(resolve(import.meta.dir, "forge-ui.css"), "utf-8");

/** The declarations of every rule whose selector is exactly `selector`, as one property-to-value map per rule. */
function rulesFor(css: string, selector: string): Map<string, string>[] {
  const escaped = selector.replaceAll(/[[\]]/g, String.raw`\$&`);
  return [...css.matchAll(new RegExp(String.raw`(?:^|[}\s])${escaped}\s*\{([^}]*)\}`, "g"))].map((match) => {
    const body = (match[1] as string).replaceAll(/\/\*[\s\S]*?\*\//g, "");
    const declarations = body.split(";").map((part) => part.split(":").map((side) => side.trim()));
    return new Map(declarations.filter(([property]) => property).map(([property, ...value]) => [property as string, value.join(":")]));
  });
}

describe("forge-ui.css's coordinate placement rule", () => {
  const placement = rulesFor(FORGE_UI, "[popover][data-coords]").filter((rule) => rule.get("position") === "fixed");

  it("exists once, so the assertions below judge a rule rather than nothing", () => {
    expect(placement).toHaveLength(1);
  });

  it("resets the UA popover's inset and margin, which would otherwise centre the panel", () => {
    const [rule] = placement;

    expect({ inset: rule?.get("inset"), margin: rule?.get("margin") }).toEqual({ inset: "auto", margin: "0" });
  });
});
