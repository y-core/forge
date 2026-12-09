import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { gateFixtureRoot } from "./gate.fixture";
import { checkTestImports, validateTestImports } from "./test-imports";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "forge-test-imports-");
  roots.push(root);
  return root;
}

const TREE: Record<string, string> = {
  "src/http/mod.ts": 'export { createCookie } from "./cookie";\nexport type { Cookie } from "./types";\n',
  "src/http/cookie.ts": "export function createCookie(): string {\n  return '';\n}\n",
  "src/http/types.ts": "export interface Cookie {}\n",
  "src/testing/d1/mod.ts": "export function openTestD1(): void {}\n",
};

const reader = (files: Record<string, string>) => (path: string) => files[path] ?? null;

const messages = (file: string, source: string): string[] => validateTestImports(file, source, reader(TREE)).map((finding) => finding.message);

describe("validateTestImports()", () => {
  it("fails a spec taking a re-exported name through a sibling barrel, naming the name", () => {
    expect(messages("src/http/cookie.test.ts", 'import { createCookie } from "./mod";\n')).toEqual([
      "`./mod` takes `createCookie` through the barrel `src/http/mod.ts`",
    ]);
  });

  it("fails a namespace import and a dynamic import of a barrel, which take the whole of it", () => {
    const source = 'import * as http from "../http/mod";\nconst late = await import("../http");\n';

    expect(messages("src/app/a.test.ts", source)).toEqual([
      "`../http/mod` takes the whole barrel through the barrel `src/http/mod.ts`",
      "`../http` takes the whole barrel through the barrel `src/http/mod.ts`",
    ]);
  });

  it("fails a type-only import of a re-exported type, at its line", () => {
    const [finding] = validateTestImports("src/app/a.test.ts", '\nimport type { Cookie } from "../http/mod";\n', reader(TREE));

    expect([finding?.line, finding?.message]).toEqual([2, "`../http/mod` takes `Cookie` through the barrel `src/http/mod.ts`"]);
  });

  it("passes a barrel's own spec, under any second suffix", () => {
    expect(messages("src/http/mod.test.ts", 'import * as http from "./mod";\n')).toEqual([]);
    expect(messages("src/http/mod.node.test.ts", 'import * as http from "./mod";\n')).toEqual([]);
  });

  it("passes a name the `mod.ts` declares itself, since that is the concrete module", () => {
    expect(messages("tests/workerd/d1.workerd.ts", 'import { openTestD1 } from "../../src/testing/d1/mod";\n')).toEqual([]);
  });

  it("passes the concrete module, a package specifier and an import inside a comment", () => {
    const source = 'import { createCookie } from "../http/cookie";\nimport { v } from "valibot";\n// import { createCookie } from "../http/mod";\n';

    expect(messages("src/app/a.test.ts", source)).toEqual([]);
  });
});

describe("checkTestImports()", () => {
  it("judges only specs, so a module importing a barrel passes", () => {
    const root = fixtureRoot({ ...TREE, "src/app/a.ts": 'export { createCookie } from "../http/mod";\n', "src/app/a.test.ts": "export {};\n" });
    const result = checkTestImports({ root, sources: ["src"] });

    expect([result.ok, result.summary]).toEqual([true, "1 specs take nothing through a barrel but their own"]);
  });

  it("fails a barrel import and closes with the rule", () => {
    const root = fixtureRoot({ ...TREE, "src/app/a.browser.ts": 'import { createCookie } from "../http/mod";\n' });
    const result = checkTestImports({ root, sources: ["src"] });

    expect([result.ok, result.findings.map((finding) => finding.file ?? "rule")]).toEqual([false, ["src/app/a.browser.ts", "rule"]]);
  });

  it("skips an exempt spec, and refuses an exemption with no reason or naming no spec", () => {
    const root = fixtureRoot({ ...TREE, "src/app/a.test.ts": 'import * as http from "../http/mod";\n' });

    expect(checkTestImports({ root, sources: ["src"], exempt: new Map([["src/app/a.test.ts", "reads the surface"]]) }).ok).toBe(true);
    expect(
      checkTestImports({
        root,
        sources: ["src"],
        exempt: new Map([
          ["src/app/a.test.ts", " "],
          ["src/gone.test.ts", "why"],
        ]),
      }).findings.map((finding) => finding.message),
    ).toEqual([
      "`src/app/a.test.ts` is exempt from the test-imports check with no reason",
      "exempt entry `src/gone.test.ts` names no spec the walk judges",
    ]);
  });

  it("refuses a walk that matched no spec", () => {
    const result = checkTestImports({ root: fixtureRoot(TREE), sources: ["src"] });

    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`src` matched no spec — refusing to report a green test-imports gate that scanned nothing",
    ]);
  });
});
