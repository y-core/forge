import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { spawnSync } from "bun";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

// One violation per plugin the config enables, each on a line of its own so a report names the plant it came from.
const PLANTS: Record<string, string> = {
  "planted.ts": [
    'import * as v from "valibot";',
    'import missing from "./exports";',
    "export async function work(): Promise<number> {",
    "  return 1;",
    "}",
    "export function all(input: any, list: number[] | undefined, el: EventTarget): number {",
    "  const unused = 1;",
    "  if (input === NaN) return 0;",
    "  const n = list!.length;",
    "  work();",
    "  [1].map(function (x) { return x; });",
    "  const shadow = 1;",
    "  { const shadow = 2; void shadow; }",
    "  void Bun;",
    "  void v;",
    "  void missing;",
    "  if (n < 2 < 3) return 1;",
    "  void Promise.resolve(1, 2);",
    '  el.removeEventListener("click", () => {});',
    "  return n;",
    "}",
    "// eslint-disable-next-line eslint/no-debugger",
    "export const then = 1;",
    "// eslint-disable-next-line",
    "export const blanket = 2;",
    "",
  ].join("\n"),
  "exports.ts": "export const named = 1;\n",
  "planted.tsx": 'export const el = <img style={{ display: "none" }} />;\n',
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "preserve",
      noEmit: true,
      skipLibCheck: true,
    },
    include: ["*.ts", "*.tsx"],
  }),
};

const PLUGINS = ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "jsx-a11y", "forge"];

interface Diagnostic {
  code: string;
  filename: string;
  labels?: { span: { line: number } }[];
}

const dir = mkdtempSync(join(tmpdir(), "forge-lint-superset-"));
for (const [name, text] of Object.entries(PLANTS)) writeFileSync(join(dir, name), text);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function reports(...flags: string[]): string[] {
  const run = spawnSync(["bun", "lint", "--no-script", "-c", join(repoRoot, ".oxlintrc.json"), "--format", "json", ...flags, dir], {
    cwd: repoRoot,
  });
  const { diagnostics } = JSON.parse(run.stdout.toString()) as { diagnostics: Diagnostic[] };
  return diagnostics.map((report) => `${report.code} ${report.filename.slice(dir.length + 1)}:${report.labels?.[0]?.span.line}`).sort();
}

describe("lint:types against plain lint", () => {
  const plain = reports();
  const typed = reports("--type-aware");

  it("plants a violation the plain pass reports under every enabled plugin", () => {
    const fired = new Set(plain.map((report) => report.slice(0, report.indexOf("("))));
    expect(PLUGINS.filter((plugin) => !fired.has(plugin))).toEqual([]);
  });

  it("reports everything the plain pass reports, so the plain pass adds nothing to the gate", () => {
    expect(plain.filter((report) => !typed.includes(report))).toEqual([]);
  });

  it("reports what only type information can find", () => {
    expect(typed.filter((report) => !plain.includes(report))).toContain("typescript(no-floating-promises) planted.ts:10");
  });
});

describe("bun lint's directive handoff", () => {
  it("hands the plugin an `eslint-disable` directive, which `forge/suppression-names-rule` alone reads, so a rule-less one is reported", () => {
    expect(reports()).toContain("forge(suppression-names-rule) planted.ts:24");
  });
});
