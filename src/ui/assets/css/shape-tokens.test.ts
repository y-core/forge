import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const cssDir = resolve(import.meta.dir);

function declaredProperties(css: string): string[] {
  return [...css.matchAll(/^\s*(--[a-z0-9]+(?:-[a-z0-9]+)*)\s*:/gm)].map((match) => match[1] as string);
}

function shapeBlock(css: string): string {
  const at = css.indexOf("--radius:");
  return css.slice(css.lastIndexOf("{", at) + 1, css.indexOf("}", at));
}

const themeBase = readFileSync(resolve(cssDir, "theme-base.css"), "utf-8");
const shapeTokens = declaredProperties(shapeBlock(themeBase));

const shapeFiles = readdirSync(cssDir).filter((name) => name.startsWith("shape-") && name.endsWith(".css"));

describe("the shape tokens `theme-base.css` owns", () => {
  it("is a non-empty set, so an unparsed block cannot make every assertion below vacuous", () => {
    expect(shapeTokens.length).toBeGreaterThan(0);
  });

  it("is exactly the nine the docs count", () => {
    expect(shapeTokens).toEqual([
      "--radius",
      "--radius-field",
      "--radius-box",
      "--radius-selector",
      "--control-h-sm",
      "--control-h-md",
      "--control-h-lg",
      "--border-width",
      "--elevation",
    ]);
  });

  it("appears in no color scheme, which is what lets any scheme compose with any shape", () => {
    const offenders = readdirSync(cssDir)
      .filter((name) => name.startsWith("theme-") && name !== "theme-base.css")
      .flatMap((name) => {
        const declared = new Set(declaredProperties(readFileSync(resolve(cssDir, name), "utf-8")));
        return shapeTokens.filter((token) => declared.has(token)).map((token) => `${name}: ${token}`);
      });

    expect(offenders).toEqual([]);
  });
});

describe("every shipped shape file re-declares that set exactly", () => {
  it("ships at least one, so the set equality below is asserted against something", () => {
    expect(shapeFiles).toEqual(["shape-compact.css"]);
  });

  for (const name of shapeFiles) {
    it(`${name} declares neither more nor less than the nine`, () => {
      const declared = declaredProperties(readFileSync(resolve(cssDir, name), "utf-8"));

      expect([...declared].sort()).toEqual([...shapeTokens].sort());
    });
  }
});
