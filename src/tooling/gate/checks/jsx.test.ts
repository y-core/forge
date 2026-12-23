import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createFailure } from "../finding";
import { checkJsx, resolveJsxSources, validateJsxSource } from "./jsx";

const PRAGMAS = ["@jsxRuntime automatic", "@jsxImportSource @y-core/forge/render/jsx"];
const HEADER = `/** @jsxRuntime automatic */\n/** @jsxImportSource @y-core/forge/render/jsx */\n`;

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "forge-jsx-check-"));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source, "utf-8");
  }
  return root;
}

describe("validateJsxSource() — the pragma rule", () => {
  it("returns nothing for a file carrying both pragmas", () => {
    expect(validateJsxSource("src/a.tsx", `${HEADER}export const A = () => <div />;`, PRAGMAS)).toEqual([]);
  });

  it("names each missing pragma verbatim, so the fix is copy-pasteable", () => {
    const findings = validateJsxSource("src/a.tsx", "export const A = () => <div />;", PRAGMAS);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.level).toBe("fail");
    expect(findings[0]?.file).toBe("src/a.tsx");
    expect(findings[0]?.detail).toEqual(["missing: /** @jsxRuntime automatic */", "missing: /** @jsxImportSource @y-core/forge/render/jsx */"]);
  });

  it("refuses a pragma that only a longer one, a string or a comment after the code states", () => {
    const missing = (source: string) => validateJsxSource("src/a.tsx", source).flatMap((finding) => finding.detail ?? []);

    expect(missing("/** @jsxRuntime automatic */\n/** @jsxImportSource @y-core/forge/render/jsxx */\nexport const a = 1;\n")).toEqual([
      "missing: /** @jsxImportSource @y-core/forge/render/jsx */",
    ]);
    expect(missing('/** @jsxRuntime automatic */\nexport const a = "@jsxImportSource @y-core/forge/render/jsx";\n')).toEqual([
      "missing: /** @jsxImportSource @y-core/forge/render/jsx */",
    ]);
    expect(missing("/** @jsxRuntime automatic */\nexport const a = 1;\n/** @jsxImportSource @y-core/forge/render/jsx */\n")).toEqual([
      "missing: /** @jsxImportSource @y-core/forge/render/jsx */",
    ]);
  });

  it("reports only the pragma that is actually absent", () => {
    const source = "/** @jsxRuntime automatic */\nexport const A = () => <div />;";

    expect(validateJsxSource("src/a.tsx", source, PRAGMAS)[0]?.detail).toEqual(["missing: /** @jsxImportSource @y-core/forge/render/jsx */"]);
  });

  it("accepts a project that declares its own pragmas", () => {
    expect(validateJsxSource("src/a.tsx", "/** @jsxImportSource preact */", ["@jsxImportSource preact"])).toEqual([]);
  });

  it("leaves a clobberable `data-slot` to `forge/data-slot-before-spread`, which reads it off the AST", () => {
    const source = `${HEADER}export const A = (rest) => <div data-slot="card" {...rest} />;`;

    expect(validateJsxSource("src/a.tsx", source, PRAGMAS)).toEqual([]);
  });
});

describe("resolveJsxSources()", () => {
  it("walks nested directories and skips test files", () => {
    const root = fixtureRoot({ "src/a.tsx": HEADER, "src/deep/b.tsx": HEADER, "src/a.test.tsx": HEADER, "src/c.ts": "export const c = 1;" });

    expect(
      resolveJsxSources({ root })
        .map((file) => file.slice(root.length + 1))
        .sort(),
    ).toEqual(["src/a.tsx", "src/deep/b.tsx"]);
  });

  it("walks every configured source directory", () => {
    const root = fixtureRoot({ "src/a.tsx": HEADER, "app/b.tsx": HEADER });

    expect(resolveJsxSources({ root, sources: ["src", "app"] })).toHaveLength(2);
  });
});

describe("checkJsx()", () => {
  it("passes a clean tree and says how many files it covered", () => {
    const result = checkJsx({ root: fixtureRoot({ "src/a.tsx": HEADER, "src/b.tsx": HEADER }) });

    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("2 .tsx files carry every JSX pragma.");
  });

  it("refuses a zero-file walk rather than reporting a green gate that judged nothing", () => {
    const result = checkJsx({ root: fixtureRoot({ "src/only.ts": "export const x = 1;" }) });

    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([createFailure("`src` matched no `.tsx` file — refusing to report a green jsx gate that scanned nothing")]);
    expect(result.summary).toBe("");
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    const result = checkJsx({ root: fixtureRoot({ "src/a.tsx": "export const A = 1;" }), sources: ["src", "app"] });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `app` names no directory under the root"]);
  });

  it("fails on a `sources` entry naming a file, rather than throwing", () => {
    const result = checkJsx({ root: fixtureRoot({ "src/a.tsx": HEADER }), sources: ["src", "src/a.tsx"] });

    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `src/a.tsx` names no directory under the root"]);
  });

  it("fails a tree with a violation, and closes with the rule it violated", () => {
    const result = checkJsx({ root: fixtureRoot({ "src/a.tsx": HEADER, "src/bad.tsx": "export const B = () => <div />;" }) });

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]?.file).toBe("src/bad.tsx");
    expect(result.findings[1]?.message).toContain("must carry every JSX pragma line");
  });

  it("holds a pragma-free `.tsx` to the rule and exempts the `.fixture.tsx` beside it", () => {
    const bare = "export const B = () => <div />;";
    const result = checkJsx({ root: fixtureRoot({ "src/bad.tsx": bare, "src/bad.fixture.tsx": bare }) });

    expect(result.ok).toBe(false);
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]?.file).toBe("src/bad.tsx");
    expect(result.summary).toBe("1 .tsx files carry every JSX pragma.");
  });

  it("reports paths relative to the root, never absolute", () => {
    const root = fixtureRoot({ "src/deep/bad.tsx": "export const B = () => <div />;" });
    const result = checkJsx({ root });

    expect(result.findings[0]?.file).toBe("src/deep/bad.tsx");
  });
});
