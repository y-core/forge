import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkClassOrder, findBareClassConstants, findDroppedToken, validateClassOrder } from "./class-order";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixtureRoot = (files: Record<string, string>): string => {
  const root = gateFixtureRoot(files, "forge-class-order-check-");
  roots.push(root);
  return root;
};

describe("findDroppedToken", () => {
  it("returns null for a literal no token of which conflicts", () => {
    expect(findDroppedToken("flex items-center gap-2 rounded-lg")).toBe(null);
  });

  it("names the token a later same-group token displaces", () => {
    expect(findDroppedToken("p-4 flex p-8")).toBe("p-4");
  });

  it("names the token a shorthand override consumes", () => {
    expect(findDroppedToken("px-2 p-4")).toBe("px-2");
  });

  it("returns null for a literal that only differs by whitespace", () => {
    expect(findDroppedToken("  flex   p-4 ")).toBe(null);
  });

  it("returns null when two same-named utilities sit under different modifiers", () => {
    expect(findDroppedToken("p-4 md:p-8")).toBe(null);
  });

  it("returns null for the wrapping utilities a color once displaced", () => {
    expect(findDroppedToken("text-sm text-muted-foreground text-pretty")).toBe(null);
  });
});

describe("findBareClassConstants", () => {
  it("names a module-level string const handed to cn or a class attribute, with its line", () => {
    const source =
      'import { cn } from "./cn";\nconst BASE = "flex p-4";\nconst ROW = "gap-2";\nconst A = () => <div class={cn(BASE, "x")}><b class={ROW} /></div>;\n';

    expect(findBareClassConstants(source)).toEqual([
      { name: "BASE", line: 2 },
      { name: "ROW", line: 3 },
    ]);
  });

  it("names a template literal with no interpolation, as it does a quoted string", () => {
    const source = "const BASE = `flex p-4`;\nconst A = () => <div class={BASE} />;\n";

    expect(findBareClassConstants(source)).toEqual([{ name: "BASE", line: 1 }]);
  });

  it("names a const reached through an object's class property", () => {
    const source = 'const RAIL = "h-full";\nconst props = { class: RAIL };\n';

    expect(findBareClassConstants(source)).toEqual([{ name: "RAIL", line: 1 }]);
  });

  it("passes an interpolated template literal, whose value is not one literal", () => {
    const source = "const LINE = `w-px ${rule}`;\nconst A = () => <div class={LINE} />;\n";

    expect(findBareClassConstants(source)).toEqual([]);
  });

  it("passes a const already wrapped in cn, and a string const no class position reads", () => {
    const source = 'const base = cn("flex p-4");\nconst LABEL = "Save";\nconst A = () => <div class={cn(base)} aria-label={LABEL} />;\n';

    expect(findBareClassConstants(source)).toEqual([]);
  });
});

describe("validateClassOrder — bare class constants", () => {
  it("fails a bare class constant in source, and leaves one in a test file alone", () => {
    const source = 'const BASE = "flex p-4";\nconst A = () => <div class={BASE} />;\n';

    expect(validateClassOrder("src/a.tsx", source).map(({ message, line }) => ({ message, line }))).toEqual([
      { message: "class constant is a bare string, so no class position reads it", line: 1 },
    ]);
    expect(validateClassOrder("src/a.test.tsx", source)).toEqual([]);
  });
});

describe("validateClassOrder", () => {
  it("reports a self-conflicting `class` attribute with the file, the line and the dropped token", () => {
    const findings = validateClassOrder("src/a.tsx", "const A = () => <div class='p-4 flex p-8' />;\n");

    expect(findings).toEqual([
      {
        level: "fail",
        message: "class literal is not a fixed point of `cn`",
        file: "src/a.tsx",
        line: 1,
        detail: ["`p-4 flex p-8`", "`p-4` is dropped — two tokens claim one conflict group, so sorting the literal would change what it renders"],
      },
    ]);
  });

  it("reports a `className` attribute", () => {
    expect(validateClassOrder("src/a.tsx", 'const A = () => <div className="h-4 h-8" />;\n').map((f) => f.line)).toEqual([1]);
  });

  it("reaches a `cn` argument list wrapped across lines", () => {
    const source = ["const a = cn(", '  "flex items-center",', '  "rounded-lg rounded-md",', ");", ""].join("\n");

    expect(validateClassOrder("src/a.ts", source).map((f) => f.line)).toEqual([3]);
  });

  it("reaches a `cva` variant map", () => {
    const source = ["const v = cva({", '  base: "inline-flex gap-2",', '  variants: { size: { sm: "h-8 h-9" } },', "});", ""].join("\n");

    expect(validateClassOrder("src/a.ts", source).map((f) => f.line)).toEqual([3]);
  });

  it("does not judge a string outside a class position", () => {
    expect(validateClassOrder("src/a.ts", 'const label = "p-4 p-8";\n')).toEqual([]);
  });

  it("does not judge a literal inside a block comment", () => {
    expect(validateClassOrder("src/a.ts", '/* class="p-4 p-8" */\nconst a = 1;\n')).toEqual([]);
  });

  it("does not judge a conflict spread across two arguments, which `cn` resolves by design", () => {
    expect(validateClassOrder("src/a.ts", 'const a = cn("p-4", "p-8");\n')).toEqual([]);
  });

  it("fails on a class position whose span never closes, naming the file and the line", () => {
    expect(validateClassOrder("src/a.ts", 'const a = cn("p-4", "p-8";\n')).toEqual([
      {
        level: "fail",
        message: "class position could not be read — refusing to report a green class-order gate that skipped it",
        file: "src/a.ts",
        line: 1,
        detail: ["`cn(`", "the span never closes, so every class literal in it went unjudged"],
      },
    ]);
  });

  it("reports no skip finding for a well-formed call", () => {
    expect(validateClassOrder("src/a.ts", 'const a = cn("flex p-4", "gap-2");\n')).toEqual([]);
  });

  it("reports one finding per literal, not one per token pair", () => {
    expect(validateClassOrder("src/a.tsx", "const A = () => <div class='p-4 p-6 p-8' />;\n")).toHaveLength(1);
  });
});

describe("checkClassOrder", () => {
  it("passes a tree whose every literal is a fixed point", () => {
    const root = fixtureRoot({ "src/a.tsx": "const A = () => <div class='flex items-center gap-2' />;\n" });
    const result = checkClassOrder({ root, sources: ["src"] });

    expect(result.ok).toBe(true);
    expect(result.summary).toBe("1 files: every class literal is a fixed point of `cn`");
  });

  it("fails a tree holding one self-conflicting literal", () => {
    const root = fixtureRoot({ "src/a.tsx": "const A = () => <div class='p-4 p-8' />;\n" });
    const result = checkClassOrder({ root, sources: ["src"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => f.file)).toEqual(["src/a.tsx"]);
  });

  it("honors a `!`-prefixed file exclusion", () => {
    const root = fixtureRoot({
      "src/a.tsx": "const A = () => <div class='p-4 p-8' />;\n",
      "src/b.tsx": "const B = () => <div class='flex gap-2' />;\n",
    });

    expect(checkClassOrder({ root, sources: ["src", "!src/a.tsx"] }).ok).toBe(true);
  });

  it("honors a `!`-prefixed directory exclusion", () => {
    const root = fixtureRoot({
      "src/fixtures/a.tsx": "const A = () => <div class='p-4 p-8' />;\n",
      "src/b.tsx": "const B = () => <div class='flex gap-2' />;\n",
    });

    expect(checkClassOrder({ root, sources: ["src", "!src/fixtures"] }).ok).toBe(true);
  });

  it("refuses a green verdict for a tree holding a class position it cannot read", () => {
    const root = fixtureRoot({ "src/a.tsx": 'const A = () => <div class=\'flex gap-2\' />;\nconst b = cn("p-4", "p-8";\n' });
    const result = checkClassOrder({ root, sources: ["src"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => ({ file: f.file, line: f.line, message: f.message }))).toEqual([
      { file: "src/a.tsx", line: 2, message: "class position could not be read — refusing to report a green class-order gate that skipped it" },
    ]);
  });

  it("refuses a green verdict when it scanned nothing", () => {
    const root = fixtureRoot({ "src/a.css": ".a { color: red; }\n" });
    const result = checkClassOrder({ root, sources: ["src"] });

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toBe("`src` matched no source — refusing to report a green class-order gate that scanned nothing");
  });

  it("fails on a `sources` entry naming nothing, even beside one that finds files", () => {
    const root = fixtureRoot({ "src/a.tsx": 'const a = "p-2";\n' });
    const result = checkClassOrder({ root, sources: ["src", "srcc"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `srcc` names no file or directory under the root"]);
  });
});

describe("validateClassOrder — the shapes the formatter sorts beyond a quoted attribute", () => {
  it("reports a conflicting pair inside a template chunk, at the chunk's line", () => {
    const source = ["const A = () => (", "  <div", "    class={`p-4 flex p-8 ${x} gap-2`}", "  />", ");", ""].join("\n");

    expect(validateClassOrder("src/a.tsx", source).map((f) => ({ line: f.line, detail: f.detail?.[0] }))).toEqual([
      { line: 3, detail: "`p-4 flex p-8 `" },
    ]);
  });

  it("reports a conflicting pair in a string inside an expression container", () => {
    expect(validateClassOrder("src/a.tsx", 'const A = () => <div class={"p-4 flex p-8"} />;\n').map((f) => f.line)).toEqual([1]);
  });

  it("reports a conflicting pair in either branch of a ternary", () => {
    expect(validateClassOrder("src/a.tsx", 'const A = () => <div class={c ? "flex gap-2" : "h-4 h-8"} />;\n').map((f) => f.line)).toEqual([1]);
  });

  it("does not judge a literal inside a `//` comment", () => {
    expect(validateClassOrder("src/a.tsx", '// const A = () => <div class="p-4 p-8" />;\nconst a = 1;\n')).toEqual([]);
  });

  it("does not report a container-wrapped `cn` call twice", () => {
    expect(validateClassOrder("src/a.tsx", 'const A = () => <div class={cn("p-4 flex p-8")} />;\n').map((f) => f.line)).toEqual([1]);
  });
});

describe("validateClassOrder — a `+` chain", () => {
  it("judges concatenated chunks as one literal", () => {
    expect(validateClassOrder("src/a.ts", 'const a = cn("flex p-4 " + "p-8 gap-2");\n').map((f) => f.detail?.[0])).toEqual([
      "`flex p-4 p-8 gap-2`",
    ]);
  });

  it("leaves two separate arguments separate", () => {
    expect(validateClassOrder("src/a.ts", 'const a = cn("flex p-4", "p-8 gap-2");\n')).toEqual([]);
  });
});
