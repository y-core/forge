import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { createFailure } from "../finding";
import type { CheckResult } from "../types";
import { checkBarrelDiscipline } from "./barrel-discipline";
import { gateFixtureRoot } from "./gate.fixture";
import type { BarrelDisciplineCheckOptions, ExportsMap } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const EXPORTS: ExportsMap = { "./a": "./src/a/mod.ts", "./b": "./src/b/mod.ts" };

const CLEAN = {
  "src/a/mod.ts": 'export { a } from "./a";\n',
  "src/a/a.ts": "export const a = 1;\n",
  "src/b/mod.ts": 'export { b } from "./b";\n',
  "src/b/b.ts": 'import { a } from "../a/a";\n\nexport const b = a + 1;\n',
};

function check(files: Record<string, string>, extra: Partial<BarrelDisciplineCheckOptions> = {}): CheckResult {
  const root = gateFixtureRoot(files, "forge-barrel-discipline-");
  roots.push(root);
  return checkBarrelDiscipline({ root, exports: EXPORTS, ...extra });
}

function located(result: CheckResult): [string | undefined, number | undefined, string][] {
  return result.findings.map((finding) => [finding.file, finding.line, finding.message.split(" — ")[0] ?? ""]);
}

describe("checkBarrelDiscipline() — a tree that keeps the rule", () => {
  it("passes two published barrels whose leaves import each other directly, and names the count", () => {
    expect(check(CLEAN)).toEqual({ ok: true, findings: [], summary: "2 barrels — each re-exports only its own namespace, and each symbol once." });
  });
});

describe("checkBarrelDiscipline() — the three breaches, each at its file and line", () => {
  it("fails a published barrel's `../` re-export", () => {
    const result = check({ ...CLEAN, "src/b/mod.ts": 'export { b } from "./b";\nexport { a } from "../a/a";\n' });

    expect(located(result)).toContainEqual([
      "src/b/mod.ts",
      2,
      "re-exports from `../a/a`, which resolves to `src/a/a.ts` outside this barrel's namespace",
    ]);
    expect(result.ok).toBe(false);
  });

  it("fails a symbol exported under two names", () => {
    const result = check({ ...CLEAN, "src/a/mod.ts": 'export { a } from "./a";\nexport { a as alsoA } from "./a";\n' });

    expect(located(result)).toEqual([["src/a/mod.ts", 2, "exports `alsoA` as a second name for `a`"]]);
  });

  it("fails an unpublished barrel an outside source skips", () => {
    const result = check({
      ...CLEAN,
      "src/p/mod.ts": 'export { p } from "./p";\n',
      "src/p/p.ts": "export const p = 1;\n",
      "src/a/use.ts": 'import { p } from "../p/p";\n\nexport const q = p;\n',
    });

    expect(result.findings).toEqual([
      createFailure(
        "unpublished barrel its importers skip — `src/a/use.ts` imports `src/p/p.ts` directly; delete the barrel and point every importer at the file it uses",
        { file: "src/p/mod.ts", line: 1, detail: ["src/a/use.ts:1 imports src/p/p.ts"] },
      ),
    ]);
  });
});

describe("checkBarrelDiscipline() — a barrel that holds more than re-exports", () => {
  it("fails a side effect and a declaration in a published barrel, at the barrel and each line", () => {
    const result = check({
      ...CLEAN,
      "src/a/mod.ts": 'import { a } from "./a";\n\nconsole.log(a);\nexport { a } from "./a";\nexport const two = 2;\n',
    });

    expect(located(result)).toEqual([
      ["src/a/mod.ts", 1, 'holds `import { a } from "./a";`, which is not a re-export'],
      ["src/a/mod.ts", 3, "holds `console.log(a);`, which is not a re-export"],
      ["src/a/mod.ts", 5, "holds `export const two = 2;`, which is not a re-export"],
    ]);
  });
});

describe("checkBarrelDiscipline() — a foreign name a leaf passes on through `export *`", () => {
  it("fails the barrel that names it, as it fails the same name passed on by name", () => {
    const starred = check({
      ...CLEAN,
      "src/b/mod.ts": 'export { b, a } from "./b";\n',
      "src/b/b.ts": 'export const b = 2;\nexport * from "../a/a";\n',
    });
    const named = check({
      ...CLEAN,
      "src/b/mod.ts": 'export { b, a } from "./b";\n',
      "src/b/b.ts": 'export const b = 2;\nexport { a } from "../a/a";\n',
    });

    expect(starred.ok).toBe(false);
    expect(located(starred)).toEqual(located(named));
  });
});

describe("checkBarrelDiscipline() — importers that do not count", () => {
  it("does not count a test that skips an unpublished barrel, so the barrel is one nothing imports", () => {
    const result = check({
      ...CLEAN,
      "src/p/mod.ts": 'export { p } from "./p";\n',
      "src/p/p.ts": "export const p = 1;\n",
      "src/a/use.test.ts": 'import { p } from "../p/p";\n\nexport const q = p;\n',
    });

    expect(located(result)).toEqual([["src/p/mod.ts", 1, "unpublished barrel that nothing outside its directory imports"]]);
  });
});

describe("checkBarrelDiscipline() — a self-import through the package name", () => {
  it("resolves the specifier to the file it publishes, and fails it as a foreign target and as a second barrel for `b`", () => {
    const result = check(
      { ...CLEAN, "src/a/mod.ts": 'export { a } from "./a";\nexport { b } from "@fixture/pkg/b";\n' },
      { packageName: "@fixture/pkg" },
    );

    expect(located(result)).toEqual([
      ["src/a/mod.ts", 2, "re-exports from `@fixture/pkg/b`, which resolves to `src/b/mod.ts` outside this barrel's namespace"],
      ["src/a/mod.ts", 2, "exports `b`, which `src/b/mod.ts` exports too"],
    ]);
  });
});

describe("checkBarrelDiscipline() — what it refuses to pass on", () => {
  it("refuses `sources` that match no file", () => {
    expect(check({ ...CLEAN, "lib/a.md": "a\n" }, { sources: ["lib"] }).findings).toEqual([
      createFailure("`lib` matched no source — refusing to report a green barrel-discipline gate that scanned nothing"),
    ]);
  });

  it("fails on a `sources` entry naming no directory, even beside one that finds files", () => {
    expect(check(CLEAN, { sources: ["src", "waden/src", "src/a/a.ts"] }).findings.map((finding) => finding.message)).toEqual([
      "`sources` entry `waden/src` names no directory under the root",
      "`sources` entry `src/a/a.ts` names no directory under the root",
    ]);
  });

  it("refuses a tree with no `mod.ts`", () => {
    expect(check({ "src/a/a.ts": "export const a = 1;\n" }).findings).toEqual([
      createFailure("`src` holds no `mod.ts` barrel — refusing to report a green barrel-discipline gate that scanned nothing"),
    ]);
  });

  it("fails on a tsconfig.json that does not parse, since an alias it hides cannot be judged", () => {
    const result = check({ ...CLEAN, "tsconfig.json": "{ not json" });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.file)).toEqual(["tsconfig.json"]);
  });
});
