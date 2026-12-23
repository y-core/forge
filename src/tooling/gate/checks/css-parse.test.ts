import { describe, expect, it } from "bun:test";

import { findClassDeclarations, findSourceDirectives, isClassAnchor, namesClasses } from "./css-parse";

describe("isClassAnchor() — what reads as a utility", () => {
  it("accepts a bare layout keyword", () => {
    expect(isClassAnchor("flex")).toBe(true);
  });

  it("accepts a familied utility and a variant-prefixed one", () => {
    expect(isClassAnchor("px-4")).toBe(true);
    expect(isClassAnchor("hover:bg-red-500")).toBe(true);
  });

  it("accepts the alignment, type and sizing families, a fraction, an opacity and a decimal step", () => {
    const tokens = ["items-center", "justify-between", "font-bold", "max-w-prose", "w-1/2", "bg-black/50", "py-0.5", "top-0", "truncate"];
    expect(tokens.filter((token) => !isClassAnchor(token))).toEqual([]);
  });

  it("rejects a position word used as prose, and a fraction no utility takes", () => {
    expect(["top-level", "left-over", "p-4/5", "v1.2"].filter(isClassAnchor)).toEqual([]);
  });

  it("rejects a path-shaped token, which is an import specifier and not a class", () => {
    expect(isClassAnchor("./text-utils")).toBe(false);
    expect(isClassAnchor("p-4/5")).toBe(false);
  });
});

describe("findClassDeclarations() — the literals it reads", () => {
  it("reports a literal carrying at least two anchors", () => {
    expect(findClassDeclarations('const a = "flex items-center gap-2";')).toEqual([
      { literal: "flex items-center gap-2", anchors: ["flex", "items-center", "gap-2"] },
    ]);
  });

  it("reports one lone utility in a class position, and nowhere else", () => {
    expect(findClassDeclarations('const a = <p class="bg-primary" />;')).toEqual([{ literal: "bg-primary", anchors: ["bg-primary"] }]);
    expect(findClassDeclarations('const a = cn("cm-line", "");')).toEqual([]);
    expect(findClassDeclarations('const a = "bg-primary";')).toEqual([]);
  });

  it("ignores a literal inside a comment", () => {
    expect(findClassDeclarations('// const a = "flex gap-2";\nconst b = 1;')).toEqual([]);
  });

  it("keeps the literal on a line whose comment holds a URL, which a `//` strip would have eaten", () => {
    expect(findClassDeclarations('const a = "flex gap-2"; // see https://x.test/y')).toEqual([
      { literal: "flex gap-2", anchors: ["flex", "gap-2"] },
    ]);
  });

  it("keeps a literal that a string-borne `/*` would otherwise have blanked", () => {
    const source = 'const open = "/* start";\nconst a = "flex gap-2";\nconst close = "end */";';

    expect(findClassDeclarations(source).map((found) => found.literal)).toEqual(["flex gap-2"]);
  });
});

describe("namesClasses()", () => {
  it("counts any class in a class position, and a loose string only as a declaration", () => {
    const sources = [
      'cn("animate-spin object-cover self-center")',
      '<p class="bg-primary" />',
      'const a = "flex gap-2"',
      '<p class="" />',
      'const a = "bg-primary"',
    ];
    expect(sources.map(namesClasses)).toEqual([true, true, true, false, false]);
  });
});

describe("findSourceDirectives()", () => {
  it("returns each included path and drops the `not` exclusions", () => {
    expect(findSourceDirectives('@source "../../ui";\n@source not "../../ui/gallery";\n')).toEqual(["../../ui"]);
  });

  it("does not count a directive that a block comment holds", () => {
    expect(findSourceDirectives('/* @source "../../old"; */\n@source "../../ui";\n/*\n@source "../../gone";\n*/\n')).toEqual(["../../ui"]);
  });
});
