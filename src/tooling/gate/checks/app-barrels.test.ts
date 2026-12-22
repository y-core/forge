import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkAppBarrels } from "./app-barrels";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const RULE = "app-architecture-no-internal-barrel";
const FIX = "import the declaring file directly; remove the barrel";
const ENTRY = "a Worker entry named `index` is renamed instead, such as `src/worker.ts`, and the wrangler config's `main` follows it";
const APP = { "src/worker.ts": "export default {};\n", "src/views/home.tsx": "export const Home = () => null;\n" };
const TREES = { ...APP, "tests/app.test.ts": "export {};\n", "config/steps.config.ts": "export {};\n" };

function root(files: Record<string, string>): string {
  const dir = gateFixtureRoot(files, "forge-app-barrels-");
  roots.push(dir);
  return dir;
}

type Row = [file: string | undefined, rule: string | undefined, message: string, detail: readonly string[] | undefined];

function rows(result: { findings: readonly { file?: string; rule?: string; message: string; detail?: readonly string[] }[] }): Row[] {
  return result.findings.map((finding) => [finding.file, finding.rule, finding.message, finding.detail]);
}

describe("checkAppBarrels — what it fails", () => {
  const cases: { name: string; file: string; detail: readonly string[] }[] = [
    { name: "a `mod.ts` barrel", file: "src/views/mod.ts", detail: [FIX] },
    { name: "a `mod.tsx` barrel", file: "src/views/mod.tsx", detail: [FIX] },
    { name: "an `index.ts` barrel, naming the Worker-entry rename", file: "src/services/index.ts", detail: [FIX, ENTRY] },
    { name: "an `index.ts` Worker entry, which is not exempt", file: "src/index.ts", detail: [FIX, ENTRY] },
    { name: "an `index.js` module", file: "config/index.js", detail: [FIX, ENTRY] },
    { name: "a barrel under the tests directory", file: "tests/helpers/mod.ts", detail: [FIX] },
  ];
  for (const { name, file, detail } of cases) {
    it(name, () => {
      const result = checkAppBarrels({ root: root({ ...TREES, [file]: 'export * from "./home";\n' }), sources: ["src", "tests", "config"] });
      expect(rows(result)).toEqual([[file, RULE, `\`${file}\` is a barrel inside the application`, detail]]);
    });
  }

  it("fails an empty barrel file too, since it still answers a directory import", () => {
    const result = checkAppBarrels({ root: root({ ...APP, "src/views/index.ts": "" }), sources: ["src"] });
    expect(rows(result)).toEqual([["src/views/index.ts", RULE, "`src/views/index.ts` is a barrel inside the application", [FIX, ENTRY]]]);
  });

  it("refuses a source entry that names no file or directory", () => {
    const result = checkAppBarrels({ root: root(APP), sources: ["src", "tests"] });
    expect(result.findings.map((finding) => finding.message)).toEqual(["`sources` entry `tests` names no file or directory under the root"]);
  });

  it("refuses a misspelled file entry as unresolved", () => {
    const result = checkAppBarrels({ root: root(APP), sources: ["src", "playwright.confg.ts"] });
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`sources` entry `playwright.confg.ts` names no file or directory under the root",
    ]);
  });

  it("fails a barrel listed as a file entry", () => {
    const result = checkAppBarrels({ root: root({ ...APP, "config/mod.ts": "export {};\n" }), sources: ["src", "config/mod.ts"] });
    expect(rows(result)).toEqual([["config/mod.ts", RULE, "`config/mod.ts` is a barrel inside the application", [FIX]]]);
  });

  it("refuses to pass a walk that matched no file", () => {
    const result = checkAppBarrels({ root: root({ "README.md": "app\n" }), sources: ["src"] });
    expect(result.findings.map((finding) => finding.message)).toEqual([
      "`src` matched no file — refusing to report a green app-barrels gate that scanned nothing",
    ]);
  });
});

describe("checkAppBarrels — what it passes", () => {
  it("passes an app whose modules are each named for what they declare", () => {
    const result = checkAppBarrels({ root: root(APP), sources: ["src"] });
    expect(result).toEqual({ ok: true, findings: [], summary: "2 files under `src` hold no `mod` or `index` module" });
  });

  it("passes a declaration file and a non-module asset that share the name", () => {
    const files = {
      ...APP,
      "src/types/index.d.ts": "declare const x: 1;\n",
      "src/assets/index.css": "a{}\n",
      "src/model/modal.ts": "export {};\n",
    };
    expect(checkAppBarrels({ root: root(files), sources: ["src"] }).findings).toEqual([]);
  });

  it("passes a root file listed beside a directory", () => {
    const result = checkAppBarrels({ root: root({ ...APP, "playwright.config.ts": "export {};\n" }), sources: ["src", "playwright.config.ts"] });
    expect(result).toEqual({ ok: true, findings: [], summary: "3 files under `src`, `playwright.config.ts` hold no `mod` or `index` module" });
  });

  it("passes a barrel under an excluded entry", () => {
    const result = checkAppBarrels({ root: root({ ...APP, "src/vendor/lib/index.ts": "export {};\n" }), sources: ["src", "!src/vendor"] });
    expect(result.findings).toEqual([]);
  });
});
