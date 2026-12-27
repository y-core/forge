import { afterAll, describe, expect, it } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { DB_LAYOUT } from "../../db/migrations";
import type { CheckResult } from "../types";
import { checkConfigBaseline, checkConfigFiles, findLoadedConfigExport, OXLINT_BASE, TSCONFIG_BASE } from "./config-files";
import { gateFixtureRoot } from "./gate.fixture";
import type { ConfigFileCheckOptions } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function check(files: Record<string, string>, options: Omit<ConfigFileCheckOptions, "root"> = {}): CheckResult {
  const root = gateFixtureRoot(files, "forge-config-files-");
  roots.push(root);
  return checkConfigFiles({ root, ...options });
}

function findingsOf(source: string): [string | undefined, number | undefined, string][] {
  return check({ "config/x.config.ts": source }).findings.map((finding) => [finding.file, finding.line, finding.message]);
}

const NOT_A_DEFINE_CALL = "named export is not a call to an imported `define*` helper";

const ONLY_EXPORT = "a config module's only export is the value its loader reads";

const statement = (token: string): string =>
  `top-level \`${token}\` statement — a config module holds only imports, \`const\` declarations and its one named export`;

const PASSING = 'import { defineX } from "x";\n\nexport const x = defineX({});\n';

describe("checkConfigFiles() — a conforming module", () => {
  it("passes imports, constants and one named export calling an imported define helper", () => {
    expect(check({ "config/x.config.ts": 'import { defineX } from "x";\n\nconst A = 1;\n\nexport const x = defineX({ a: A });\n' })).toEqual({
      ok: true,
      findings: [],
      summary: "1 config module(s)",
    });
  });

  it("passes multi-line constants, indented continuations, a multi-line template literal and comments naming an export", () => {
    const source = [
      "/** The table. */",
      "",
      "import {",
      "  defineX,",
      "  type Shape,",
      '} from "x";',
      "",
      "// export const LOOKS_LIKE_AN_EXPORT = 1;",
      "const ROWS: Shape[] = [",
      "  { a: 1 },",
      "  { a: 2 },",
      "];",
      "",
      "const LONG =",
      '  "continued";',
      "",
      "const BANNER = `",
      "export const INSIDE_A_TEMPLATE = 1;",
      "let notAStatement;",
      "`;",
      "",
      "/*",
      "export const IN_A_BLOCK_COMMENT = 1;",
      "*/",
      "export const x = defineX({",
      "  rows: ROWS,",
      "  long: LONG,",
      "  banner: BANNER,",
      "});",
      "",
    ].join("\n");

    expect(findingsOf(source)).toEqual([]);
  });

  for (const { source, form } of [
    { form: "a helper bound by an aliased named import", source: 'import { make as defineX } from "x";\n\nexport const x = defineX({});\n' },
    { form: "a helper bound by a default import", source: 'import defineX from "x";\n\nexport const x = defineX({});\n' },
    {
      form: "a helper bound by a default import beside named ones",
      source: 'import defineX, { other } from "x";\n\nexport const x = defineX({ other });\n',
    },
    {
      form: "a side-effect import beside the helper's own",
      source: 'import "x/register";\nimport { defineX } from "x";\n\nexport const x = defineX({});\n',
    },
    { form: "a call split across lines", source: 'import { defineX } from "x";\n\nexport const x = defineX(\n  {},\n);\n' },
    { form: "a call with no trailing semicolon", source: 'import { defineX } from "x";\n\nexport const x = defineX({})\n' },
  ]) {
    it(`accepts ${form}`, () => {
      expect(findingsOf(source)).toEqual([]);
    });
  }
});

describe("checkConfigFiles() — exports beside the named one", () => {
  for (const { form, line } of [
    { form: "export const A = 1;", line: "export const A = 1;" },
    { form: "export { A };", line: "export { A };" },
    { form: "export type T = string;", line: "export type T = string;" },
    { form: "export function f() {\n  return 1;\n}", line: "export function f() {" },
  ]) {
    it(`fails \`${line}\`, naming the file, the line and the statement's first line`, () => {
      expect(findingsOf(`import { defineX } from "x";\n\nconst A = 1;\n${form}\n\nexport const x = defineX({ a: A });\n`)).toEqual([
        ["config/x.config.ts", 4, `exports \`${line}\` — ${ONLY_EXPORT}`],
      ]);
    });
  }
});

describe("checkConfigFiles() — the named export", () => {
  it("fails a module with no named export, naming the file and no line", () => {
    expect(findingsOf('import { defineX } from "x";\n\nconst A = defineX({});\n')).toEqual([
      ["config/x.config.ts", undefined, "has no named export calling a `define*` helper"],
    ]);
  });

  for (const { source, form } of [
    { form: "an object literal", source: "export const x = { a: 1 };\n" },
    { form: "an object literal under `satisfies`", source: 'import type { T } from "x";\n\nexport const x = { a: 1 } satisfies T;\n' },
    { form: "a bare identifier", source: 'import { defineX } from "x";\n\nconst A = defineX({});\n\nexport const x = A;\n' },
    { form: "a call to a local define helper", source: "const defineX = <T>(x: T): T => x;\n\nexport const x = defineX({});\n" },
    { form: "a call to an imported helper not named define*", source: 'import { createX } from "x";\n\nexport const x = createX({});\n' },
    { form: "a call to a lower-case define", source: 'import { define } from "x";\n\nexport const x = define({});\n' },
    { form: "a call to a helper imported as a type only", source: 'import type { defineX } from "x";\n\nexport const x = defineX({});\n' },
    { form: "a call to a helper with an inline type specifier", source: 'import { type defineX } from "x";\n\nexport const x = defineX({});\n' },
    { form: "a define helper imported under another name", source: 'import { defineX as make } from "x";\n\nexport const x = make({});\n' },
    { form: "a member read off the call", source: 'import { defineX } from "x";\n\nexport const x = defineX({}).tiers;\n' },
    { form: "a member read on a continuation line", source: 'import { defineX } from "x";\n\nexport const x = defineX({})\n  .tiers;\n' },
  ]) {
    it(`fails ${form}, at the export's line`, () => {
      const line = source.split("\n").findIndex((text) => text.startsWith("export const x")) + 1;

      expect(findingsOf(source)).toEqual([["config/x.config.ts", line, NOT_A_DEFINE_CALL]]);
    });
  }
});

describe("checkConfigFiles() — the export's name", () => {
  it("passes a `defineStepsConfig` call exported as `stepsConfig`", () => {
    expect(findingsOf('import { defineStepsConfig } from "x";\n\nexport const stepsConfig = defineStepsConfig({});\n')).toEqual([]);
  });

  it("passes a `defineRules` call exported as `rules`", () => {
    expect(findingsOf('import { defineRules } from "x";\n\nexport const rules = defineRules([]);\n')).toEqual([]);
  });

  it("fails a call exported under a name its loader does not read, at its line", () => {
    expect(findingsOf('import { defineStepsConfig } from "x";\n\nexport const config = defineStepsConfig({});\n')).toEqual([
      ["config/x.config.ts", 3, "exports the `defineStepsConfig` call as `config` — its loader reads `stepsConfig`"],
    ]);
  });

  it("fails a default export at its line, and the module for lacking the named one", () => {
    expect(findingsOf('import { defineX } from "x";\n\nexport default defineX({});\n')).toEqual([
      ["config/x.config.ts", 3, "exports a default — a config module exports its value by name, `export const <name> = define…(…)`"],
      ["config/x.config.ts", undefined, "has no named export calling a `define*` helper"],
    ]);
  });

  it("passes a type-annotated export of the call", () => {
    expect(
      findingsOf('import { defineStepsConfig, type StepsConfig } from "x";\n\nexport const stepsConfig: StepsConfig = defineStepsConfig({});\n'),
    ).toEqual([]);
  });

  it("fails an annotated call exported under a name its loader does not read", () => {
    expect(
      findingsOf('import { defineStepsConfig, type StepsConfig } from "x";\n\nexport const config: StepsConfig = defineStepsConfig({});\n'),
    ).toEqual([["config/x.config.ts", 3, "exports the `defineStepsConfig` call as `config` — its loader reads `stepsConfig`"]]);
  });

  it("keeps the define call as the module's export when another export comes first, failing only the other", () => {
    expect(findingsOf('import { defineX } from "x";\n\nexport const y = 1;\nexport const x = defineX({});\n')).toEqual([
      ["config/x.config.ts", 3, `exports \`export const y = 1;\` — ${ONLY_EXPORT}`],
    ]);
  });

  it("fails a second named export beside a valid one", () => {
    expect(findingsOf('import { defineX } from "x";\n\nexport const x = defineX({});\nexport const y = 1;\n')).toEqual([
      ["config/x.config.ts", 4, `exports \`export const y = 1;\` — ${ONLY_EXPORT}`],
    ]);
  });
});

describe("checkConfigFiles() — code that runs", () => {
  it("fails `import.meta.main` anywhere, at its line", () => {
    expect(
      findingsOf('import { defineX } from "x";\n\nconst DIRECT = import.meta.main;\n\nexport const x = defineX({ direct: DIRECT });\n'),
    ).toEqual([["config/x.config.ts", 3, "runs code when executed directly (`import.meta.main`) — a config module only declares"]]);
  });

  it("fails an `import.meta.main` guard twice over, for the guard and for the statement holding it", () => {
    expect(findingsOf('import { defineX } from "x";\n\nif (import.meta.main) {\n  run();\n}\n\nexport const x = defineX({});\n')).toEqual([
      ["config/x.config.ts", 3, "runs code when executed directly (`import.meta.main`) — a config module only declares"],
      ["config/x.config.ts", 3, statement("if")],
    ]);
  });

  for (const { token, form } of [
    { token: "let", form: "let count = 1;" },
    { token: "var", form: "var count = 1;" },
    { token: "function", form: "function build() {\n  return 1;\n}" },
    { token: "await", form: "await Promise.resolve();" },
    { token: "register", form: "register();" },
    { token: "class", form: "class Table {}" },
    { token: "(", form: "(() => 1)();" },
  ]) {
    it(`fails a top-level \`${token}\` statement, at its line`, () => {
      expect(findingsOf(`import { defineX } from "x";\n\n${form}\n\nexport const x = defineX({});\n`)).toEqual([
        ["config/x.config.ts", 3, statement(token)],
      ]);
    });
  }

  it("reports every violation in a module, in source order, beside a broken named export", () => {
    expect(findingsOf("let a = 1;\nexport const x = { a };\nexport const B = 2;\n")).toEqual([
      ["config/x.config.ts", 1, statement("let")],
      ["config/x.config.ts", 2, NOT_A_DEFINE_CALL],
      ["config/x.config.ts", 3, `exports \`export const B = 2;\` — ${ONLY_EXPORT}`],
    ]);
  });
});

describe("checkConfigFiles() — literals that read like code", () => {
  it("keeps scanning past a regex holding an unbalanced bracket, so a later statement is still judged", () => {
    expect(findingsOf('import { defineX } from "x";\n\nconst RE = /[(]/;\nexport let b = 1;\n\nexport const x = defineX({ re: RE });\n')).toEqual([
      ["config/x.config.ts", 4, `exports \`export let b = 1;\` — ${ONLY_EXPORT}`],
    ]);
  });

  it("passes a define call whose argument holds a regex with a closing bracket", () => {
    expect(findingsOf('import { defineX } from "x";\n\nexport const x = defineX({ re: /\\)/ });\n')).toEqual([]);
  });

  it("passes `import.meta.main` named inside a string", () => {
    expect(findingsOf('import { defineX } from "x";\n\nconst A = "import.meta.main";\n\nexport const x = defineX({ a: A });\n')).toEqual([]);
  });
});

describe("checkConfigFiles() — what it scans", () => {
  it("reads every `*.config.ts` directly under `config/`, failing each that breaks the shape", () => {
    const result = check({ "config/a.config.ts": PASSING, "config/b.config.ts": "export const x = {};\n", "config/c.config.ts": PASSING });

    expect([result.ok, result.findings.map((finding) => finding.file), result.summary]).toEqual([
      false,
      ["config/b.config.ts"],
      "3 config module(s)",
    ]);
  });

  it("holds only `*.config.ts` to the module shape, and never a config file outside `config/`", () => {
    const BROKEN = "export const A = 1;\n";

    expect(
      check({
        "config/x.config.ts": 'import { A } from "./paths";\nimport { defineX } from "x";\n\nexport const x = defineX({ A });\n',
        "config/paths.ts": BROKEN,
        "playwright.config.ts": BROKEN,
      }),
    ).toEqual({ ok: true, findings: [], summary: "1 config module(s)" });
  });

  for (const { files, tree } of [
    { tree: "a `config/` holding no config module", files: { "config/paths.ts": "export const A = 1;\n" } },
    { tree: "a root with no `config/` at all", files: { "x.config.ts": PASSING } },
  ]) {
    it(`refuses to report green over ${tree}`, () => {
      expect(check(files)).toEqual({
        ok: false,
        findings: [
          { level: "fail", message: "`config/` holds no `*.config.ts` module — refusing to report a green config-files gate that scanned nothing" },
        ],
        summary: "",
      });
    });
  }
});

describe("checkConfigFiles() — what `config/` holds", () => {
  const ENTRY = 'import { A } from "./data";\nimport { defineX } from "x";\n\nexport const x = defineX({ A });\n';
  const DATA = 'import { B } from "./more.ts";\n\nexport const A = B;\n';
  const TREE = { "config/x.config.ts": ENTRY, "config/data.ts": DATA, "config/more.ts": "export const B = 1;\n" };
  const found = (files: Record<string, string>, options: Omit<ConfigFileCheckOptions, "root"> = {}) =>
    check({ ...TREE, ...files }, options).findings.map((finding) => [finding.file, finding.message]);

  it("passes the entry points, the modules they import directly or through another, and the default state files", () => {
    expect(found({ "config/changelog-sections.json": "{}", "config/rules-baseline.json": "{}" })).toEqual([]);
  });

  it("fails a test file", () => {
    expect(found({ "config/x.test.ts": "" })).toEqual([
      ["config/x.test.ts", "is a test — a config gets no test; test the code that reads it, beside that code"],
    ]);
  });

  it("fails a script, at its `import.meta.main`, though an entry point imports it", () => {
    expect(
      check({ ...TREE, "config/data.ts": `${DATA}if (import.meta.main) run();\n` }).findings.map((finding) => [
        finding.file,
        finding.line,
        finding.message,
      ]),
    ).toEqual([["config/data.ts", 4, "runs code when executed directly (`import.meta.main`) — a script belongs beside the code it serves"]]);
  });

  it("passes the comment budget's baseline at its documented path, as a default state file", () => {
    expect(found({ "config/comment-budget-baseline.json": '{"helperSummaries":{}}' })).toEqual([]);
  });

  it("fails a `.ts` nothing imports", () => {
    expect(found({ "config/orphan.ts": "export const C = 1;\n" })).toEqual([
      ["config/orphan.ts", "is a module no `*.config.ts` imports — fold it into the code that uses it, or delete it"],
    ]);
  });

  it("fails an undeclared `.json`, and passes it once `stateFiles` declares it", () => {
    const message = "is neither a module a `*.config.ts` imports nor a declared state file — move it, or declare it in `stateFiles`";

    expect(found({ "config/cache.json": "{}" })).toEqual([["config/cache.json", message]]);
    expect(found({ "config/cache.json": "{}" }, { stateFiles: ["config/cache.json"] })).toEqual([]);
  });

  it("passes `forge db`'s files at their `DB_LAYOUT` defaults, and fails any other subdirectory unless `stateDirs` declares it", () => {
    const db = {
      "config/db.config.ts": 'import { defineDb } from "x";\n\nexport const db = defineDb({});\n',
      [`${DB_LAYOUT.migrations}/0001_x.sql`]: "",
      [DB_LAYOUT.snapshot]: "{}",
      [DB_LAYOUT.types]: "export interface Row {}\n",
    };
    const message = "is a directory no tool is declared to write — move what it holds to the code it serves, or declare it in `stateDirs`";

    expect(found(db)).toEqual([]);
    expect(found({ ...db, "config/extra/x.json": "{}" })).toEqual([["config/extra", message]]);
    expect(found({ "config/extra/x.json": "{}" }, { stateDirs: ["config/extra/"] })).toEqual([]);
    expect(found(db, { stateDirs: [] })).toEqual([["config/db", message]]);
  });

  it("reports `config/` entries in name order, whatever order the directory lists them in", () => {
    const orphan = "export const C = 1;\n";
    const findings = found({
      "config/gamma/x.json": "{}",
      "config/alpha/x.json": "{}",
      "config/z.json": "{}",
      "config/c.ts": orphan,
      "config/m.json": "{}",
      "config/a.ts": orphan,
    });
    expect(findings.map(([file]) => file)).toEqual([
      "config/alpha",
      "config/gamma",
      "config/a.ts",
      "config/c.ts",
      "config/m.json",
      "config/z.json",
    ]);
  });
});

describe("checkConfigFiles() — markdown off the formatter", () => {
  it("passes an `.oxfmtrc.json` ignoring `**/*.md`, and fails one that does not", () => {
    const formatter = (ignorePatterns: string[]) => ({ "config/x.config.ts": PASSING, ".oxfmtrc.json": JSON.stringify({ ignorePatterns }) });

    expect(check(formatter(["**/*.md"]), { markdown: true }).findings).toEqual([]);
    expect(check(formatter([]), { markdown: true }).findings.map((finding) => [finding.file, finding.message])).toEqual([
      [
        ".oxfmtrc.json",
        "`ignorePatterns` leaves out `**/*.md` while the table runs `validate-markdown` — the formatter and the check would own the same bytes",
      ],
    ]);
  });

  it("holds nothing to it without `markdown`", () => {
    expect(check({ "config/x.config.ts": PASSING, ".oxfmtrc.json": "{}" }).findings).toEqual([]);
  });
});

describe("checkConfigFiles() — the Playwright config's forge imports", () => {
  const playwright = (body: string) => ({ "config/x.config.ts": PASSING, "playwright.config.ts": body });

  it("passes a listed subpath, by specifier or by its source directory, and any import outside forge", () => {
    const body = [
      'import { defineConfig } from "@playwright/test";',
      'import { a } from "@y-core/forge/tooling/playwright";',
      'import { b } from "./src/tooling/playwright/config.ts";',
      'import { c } from "./tests/setup.ts";',
    ].join("\n");

    expect(check(playwright(body), { nodeSubpaths: ["./tooling/playwright"] }).findings).toEqual([]);
  });

  it("fails an unlisted subpath and a source module outside every listed one, at its line", () => {
    const body = ['import { a } from "@y-core/forge/ui/core";', 'import { b } from "./src/ui/core/mod.ts";'].join("\n");

    expect(check(playwright(body), { nodeSubpaths: ["./tooling/playwright"] }).findings.map((finding) => [finding.file, finding.line])).toEqual([
      ["playwright.config.ts", 1],
      ["playwright.config.ts", 2],
    ]);
  });

  it("fails a single-quoted, side-effect or dynamic import outside every listed subpath, and ignores one a comment holds", () => {
    const body = [
      "import { a } from '@y-core/forge/ui/core';",
      'import "./src/ui/setup.ts";',
      'const lazy = () => import("@y-core/forge/render/jsx");',
      '// import { gone } from "@y-core/forge/app";',
    ].join("\n");

    expect(check(playwright(body), { nodeSubpaths: ["./tooling/playwright"] }).findings.map((finding) => finding.line)).toEqual([1, 2, 3]);
  });

  it("passes a root with no Playwright config", () => {
    expect(check({ "config/x.config.ts": PASSING }, { nodeSubpaths: [] }).findings).toEqual([]);
  });
});

describe("checkConfigFiles() — baseline", () => {
  const OXLINT = JSON.stringify({ extends: [OXLINT_BASE], ignorePatterns: [".forge/**", ".types/**"] });
  const OXFMT = readFileSync(join(import.meta.dir, "../../config/oxfmt.base.json"), "utf-8");
  const TSCONFIG = JSON.stringify({
    extends: TSCONFIG_BASE,
    compilerOptions: { paths: { "@assets": ["./.forge/assets.ts"] } },
    include: ["src/**/*.ts"],
  });
  const CONFORMING = {
    "config/x.config.ts": PASSING,
    ".oxlintrc.json": OXLINT,
    ".oxfmtrc.json": OXFMT,
    "tsconfig.json": TSCONFIG,
    "tsconfig.node.json": JSON.stringify({ extends: "./tsconfig.json", include: ["tests/**/*.ts"] }),
    "tsconfig.config.json": JSON.stringify({
      extends: "./tsconfig.json",
      compilerOptions: { types: ["@y-core/forge/tooling/build-time"] },
      include: ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts", ".types/**/*.d.ts"],
    }),
  };

  function baseline(files: Record<string, string>): [string | undefined, string][] {
    const root = gateFixtureRoot({ ...CONFORMING, ...files }, "forge-config-baseline-");
    roots.push(root);
    return checkConfigFiles({ root, baseline: true }).findings.map((finding) => [finding.file, finding.message]);
  }

  it("answers the baseline alone as a check result whose summary counts the tool configs it held", () => {
    const root = gateFixtureRoot(CONFORMING, "forge-config-baseline-");
    roots.push(root);

    expect(checkConfigBaseline(root)).toEqual({ ok: true, findings: [], summary: "5 tool configs held to forge's bases" });
  });

  it("passes three configs that extend their bases and only add to them", () => {
    const oxlint = {
      extends: [OXLINT_BASE],
      ignorePatterns: [".forge/**", ".types/**", "src/vendor/**"],
      rules: { "forge/a11y-state-attrs-source": "error" },
    };
    const oxfmt = { ...JSON.parse(OXFMT), ignorePatterns: [...JSON.parse(OXFMT).ignorePatterns, "**/*.md"] };
    const tsconfig = { extends: TSCONFIG_BASE, compilerOptions: { resolveJsonModule: true }, include: ["src/**/*.ts"] };

    expect(
      baseline({ ".oxlintrc.json": JSON.stringify(oxlint), ".oxfmtrc.json": JSON.stringify(oxfmt), "tsconfig.json": JSON.stringify(tsconfig) }),
    ).toEqual([]);
  });

  it("holds none of the three configs unless asked, so a library keeps its own", () => {
    const root = gateFixtureRoot({ "config/x.config.ts": PASSING }, "forge-config-baseline-off-");
    roots.push(root);

    expect(checkConfigFiles({ root })).toEqual({ ok: true, findings: [], summary: "1 config module(s)" });
  });

  it("names each config that does not extend its base", () => {
    expect(baseline({ ".oxlintrc.json": JSON.stringify({ ignorePatterns: [".forge/**", ".types/**"] }), "tsconfig.json": "{}" })).toEqual([
      [".oxlintrc.json", `does not extend \`${OXLINT_BASE}\``],
      ["tsconfig.json", `does not extend \`${TSCONFIG_BASE}\``],
      [
        "tsconfig.json",
        "with no `include`, it covers `config/` — build-time code is compiled by `tsconfig.config.json`, apart from this program's",
      ],
    ]);
  });

  it("names a second `extends` entry, which could turn a base rule off", () => {
    const oxlint = { extends: [OXLINT_BASE, "./local.json"], ignorePatterns: [".forge/**", ".types/**"] };
    const local = { rules: { "typescript/no-explicit-any": "off" } };
    expect(baseline({ ".oxlintrc.json": JSON.stringify(oxlint), "local.json": JSON.stringify(local) })).toEqual([
      [".oxlintrc.json", "extends `./local.json` beside the base, which can turn the base's rules off — state its rules in this file and drop it"],
    ]);
  });

  it("names a local rule or compiler option that overrides a base key, which a local entry may only add to", () => {
    const oxlint = { extends: [OXLINT_BASE], ignorePatterns: [".forge/**", ".types/**"], rules: { "eslint/no-shadow": "off" } };
    const tsconfig = { extends: TSCONFIG_BASE, compilerOptions: { strict: false }, include: ["src/**/*.ts"] };

    expect(baseline({ ".oxlintrc.json": JSON.stringify(oxlint), "tsconfig.json": JSON.stringify(tsconfig) })).toEqual([
      [".oxlintrc.json", "overrides the base's `eslint/no-shadow` — a local rule is an addition; a change to a base rule is made in the base"],
      ["tsconfig.json", "overrides the base's `strict` — a local compiler option is an addition; a change to a base one is made in the base"],
    ]);
  });

  it("names a base rule a local `overrides` entry sets, since the linter applies it after the base's", () => {
    const rule = "eslint/no-shadow";
    const oxlint = {
      extends: [OXLINT_BASE],
      ignorePatterns: [".forge/**", ".types/**"],
      overrides: [{ files: ["**/*"], rules: { [rule]: "off", "forge/a11y-state-attrs-source": "error" } }],
    };

    expect(baseline({ ".oxlintrc.json": JSON.stringify(oxlint) })).toEqual([
      [
        ".oxlintrc.json",
        `an \`overrides\` entry sets the base's \`${rule}\` — a local override is an addition; a change to a base rule is made in the base`,
      ],
    ]);
  });

  it("names an oxlint key the base states, since a local value replaces the base's", () => {
    const oxlint = { extends: [OXLINT_BASE], ignorePatterns: [".forge/**", ".types/**"], jsPlugins: ["@y-core/forge/tooling/lint/plugin"] };

    expect(baseline({ ".oxlintrc.json": JSON.stringify(oxlint) })).toEqual([
      [".oxlintrc.json", "sets `jsPlugins` — the base states it, and a local value replaces the base's"],
    ]);
  });

  it("names a lint ignore list that leaves a generated tree out", () => {
    expect(baseline({ ".oxlintrc.json": JSON.stringify({ extends: [OXLINT_BASE], ignorePatterns: [".types/**"] }) })).toEqual([
      [".oxlintrc.json", "`ignorePatterns` leaves out `.forge/**`"],
    ]);
  });

  it("names a formatter option that differs from the base and an ignore it dropped", () => {
    const oxfmt = { ...JSON.parse(OXFMT), printWidth: 100, ignorePatterns: [".claude"] };

    expect(
      baseline({ ".oxfmtrc.json": JSON.stringify(oxfmt) }).map(([file, message]) => [file, message.split(" — ")[0]?.split(" differs")[0]]),
    ).toEqual([
      [".oxfmtrc.json", "`printWidth`"],
      [
        ".oxfmtrc.json",
        "`ignorePatterns` leaves out `**/*.snapshot.json`, `.forge/**`, `.types/**`, `public/**`, `test-results/**`, `playwright-report/**`",
      ],
    ]);
  });

  it("names a `.jsonc` spelling, a missing config and an `exclude` beside `include`", () => {
    const tsconfig = { extends: TSCONFIG_BASE, include: ["src/**/*.ts"], exclude: ["tests/**"] };
    const root = gateFixtureRoot(
      { ...CONFORMING, ".oxlintrc.json": "", "tsconfig.json": JSON.stringify(tsconfig) },
      "forge-config-baseline-shape-",
    );
    roots.push(root);
    rmSync(join(root, ".oxlintrc.json"));
    writeFileSync(join(root, ".oxfmtrc.jsonc"), OXFMT);

    expect(checkConfigFiles({ root, baseline: true }).findings.map((finding) => [finding.file, finding.message])).toEqual([
      [".oxlintrc.json", "is missing"],
      [".oxfmtrc.jsonc", "name it `.oxfmtrc.json` — the fleet spells every tool config `.json`"],
      ["tsconfig.json", "has an `exclude` key — `include` is the whole answer"],
    ]);
  });

  it("reads comments and trailing commas, as `bun lint` and tsc do", () => {
    expect(baseline({ "tsconfig.json": `{\n  // the base\n  "extends": "${TSCONFIG_BASE}",\n  "include": ["src/**/*.ts"],\n}\n` })).toEqual([]);
  });
});

describe("checkConfigFiles() — the node program", () => {
  const SHIM_FILE = join(import.meta.dir, "../../../testing/node.d.ts");
  const SHIM_REFERENCE = '/// <reference types="@y-core/forge/testing/node" />\n';
  const NODE_TSCONFIG = JSON.stringify({ extends: "./tsconfig.json", include: ["tests/**/*.ts", ".types/**/*.d.ts"] });
  const LAYOUT: Record<string, string> = {
    "config/x.config.ts": PASSING,
    ".oxlintrc.json": JSON.stringify({ extends: [OXLINT_BASE], ignorePatterns: [".forge/**", ".types/**"] }),
    ".oxfmtrc.json": readFileSync(join(import.meta.dir, "../../config/oxfmt.base.json"), "utf-8"),
    "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE, include: ["src/**/*.ts", ".types/**/*.d.ts"] }),
    "tsconfig.node.json": NODE_TSCONFIG,
    "tsconfig.config.json": JSON.stringify({
      extends: "./tsconfig.json",
      compilerOptions: { types: ["@y-core/forge/tooling/build-time"] },
      include: ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts", ".types/**/*.d.ts"],
    }),
    "tests/forge-node.d.ts": SHIM_REFERENCE,
    ".types/forge.d.ts": '/// <reference types="@y-core/forge/testing/bun" />\n',
    "src/worker.ts": "export default {};\n",
  };
  const reached = (program: string): string =>
    `references \`@y-core/forge/testing/node\`, and \`${program}\` compiles it with the Worker files, where \`node:*\` would then typecheck — reference it from a file only the node program compiles`;
  const LISTED =
    "lists `@y-core/forge/testing/node` in `types`, so every file it compiles sees the node modules — reference the shim from the node program instead";
  const WORKER = reached("tsconfig.json");

  type Row = [string | undefined, number | undefined, string];

  function findingsAt(root: string, options: Omit<ConfigFileCheckOptions, "root">): Row[] {
    return checkConfigFiles({ root, ...options }).findings.map((finding) => [finding.file, finding.line, finding.message]);
  }

  function fixture(files: Record<string, string | undefined>, base: Record<string, string>): string {
    const tree = Object.entries({ ...base, ...files }).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const root = gateFixtureRoot(Object.fromEntries(tree), "forge-config-node-");
    roots.push(root);
    return root;
  }

  const baseline = (files: Record<string, string | undefined> = {}, workerPrograms?: readonly string[]): Row[] =>
    findingsAt(fixture(files, LAYOUT), workerPrograms === undefined ? { baseline: true } : { baseline: true, workerPrograms });

  const library = (files: Record<string, string>, workerPrograms?: readonly string[]): Row[] =>
    findingsAt(fixture(files, { "config/x.config.ts": PASSING }), workerPrograms === undefined ? {} : { workerPrograms });

  it("passes the layout: the Worker program on src/ and .types/, the node program on tests/, the shim referenced from tests/ alone", () => {
    expect(checkConfigFiles({ root: fixture({}, LAYOUT), baseline: true })).toEqual({
      ok: true,
      findings: [],
      summary: "1 config module(s) and the tool configs",
    });
  });

  describe("the node tsconfig's shape", () => {
    it("fails a missing `tsconfig.node.json`", () => {
      expect(baseline({ "tsconfig.node.json": undefined })).toEqual([["tsconfig.node.json", undefined, "is missing"]]);
    });

    it("fails a `.jsonc` spelling in its place, naming the `.json` it should be", () => {
      expect(baseline({ "tsconfig.node.json": undefined, "tsconfig.node.jsonc": NODE_TSCONFIG })).toEqual([
        ["tsconfig.node.jsonc", undefined, "name it `tsconfig.node.json` — the fleet spells every tool config `.json`"],
      ]);
    });

    it("fails a `tsconfig.node.json` that is not a JSON object", () => {
      expect(baseline({ "tsconfig.node.json": "[]" })).toEqual([["tsconfig.node.json", undefined, "is not a JSON object"]]);
    });

    const NOT_EXTENDING = "does not extend `./tsconfig.json` — the node program takes the Worker program's options and adds only its `include`";
    const NO_INCLUDE = "has no `include` — the node program names the tree it compiles, `tests/`";
    const EXCLUDE = "has an `exclude` key — `include` is the whole answer";
    const OPTIONS = "sets `compilerOptions` — the node program differs from the Worker program in its `include` alone";
    for (const { shape, config, expected } of [
      { shape: "extends another file", config: { extends: "./tsconfig.base.json", include: ["tests/**/*.ts"] }, expected: [NOT_EXTENDING] },
      { shape: "extends forge's base directly", config: { extends: TSCONFIG_BASE, include: ["tests/**/*.ts"] }, expected: [NOT_EXTENDING] },
      { shape: "extends nothing", config: { include: ["tests/**/*.ts"] }, expected: [NOT_EXTENDING] },
      { shape: "has no `include`", config: { extends: "./tsconfig.json" }, expected: [NO_INCLUDE] },
      {
        shape: "has an `exclude`",
        config: { extends: "./tsconfig.json", include: ["tests/**/*.ts"], exclude: ["tests/x/**"] },
        expected: [EXCLUDE],
      },
      {
        shape: "sets compiler options",
        config: { extends: "./tsconfig.json", include: ["tests/**/*.ts"], compilerOptions: { types: ["node"] } },
        expected: [OPTIONS],
      },
      {
        shape: "breaks every rule, keys reported in the order the file writes them",
        config: { exclude: [], compilerOptions: {}, extends: "../tsconfig.json" },
        expected: [
          NOT_EXTENDING,
          NO_INCLUDE,
          EXCLUDE,
          OPTIONS,
          "with no `include`, it covers `config/` — build-time code is compiled by `tsconfig.config.json`, apart from this program's",
        ],
      },
      {
        shape: "sets compiler options before an `exclude`",
        config: { extends: "./tsconfig.json", compilerOptions: {}, include: ["tests/**/*.ts"], exclude: [] },
        expected: [OPTIONS, EXCLUDE],
      },
    ]) {
      it(`fails a node tsconfig that ${shape}`, () => {
        expect(baseline({ "tsconfig.node.json": JSON.stringify(config) })).toEqual(
          expected.map((message): Row => ["tsconfig.node.json", undefined, message]),
        );
      });
    }

    it("holds no `tsconfig.node.json` to anything without `baseline`", () => {
      expect(library({ "tsconfig.node.json": JSON.stringify({ compilerOptions: { types: [] } }) })).toEqual([]);
    });
  });

  describe("the shim named from a file the Worker program compiles", () => {
    for (const { form, source, line } of [
      { form: "a types reference on the first line", source: SHIM_REFERENCE, line: 1 },
      { form: "a types reference below a comment", source: `// the node surface\n${SHIM_REFERENCE}`, line: 2 },
      { form: "a single-quoted types reference", source: "/// <reference types='@y-core/forge/testing/node' />\n", line: 1 },
      { form: "a side-effect import", source: 'export {};\nimport "@y-core/forge/testing/node";\n', line: 2 },
      { form: "a type-only import", source: 'export {};\n\nimport type {} from "@y-core/forge/testing/node";\n', line: 3 },
      { form: "a dynamic import", source: 'export const load = () => import("@y-core/forge/testing/node");\n', line: 1 },
    ]) {
      it(`fails ${form} in src/, at its line`, () => {
        expect(baseline({ "src/x.ts": source })).toEqual([["src/x.ts", line, WORKER]]);
      });
    }

    for (const { form, source, line } of [
      {
        form: "a side-effect import",
        source: `/// <reference types="@y-core/forge/testing/bun" />\nimport "@y-core/forge/testing/node";\n`,
        line: 2,
      },
      {
        form: "a type-only import",
        source: `/// <reference types="@y-core/forge/testing/bun" />\n\nimport type {} from "@y-core/forge/testing/node";\n`,
        line: 3,
      },
      { form: "a types reference beside the bun one", source: `/// <reference types="@y-core/forge/testing/bun" />\n${SHIM_REFERENCE}`, line: 2 },
    ]) {
      it(`fails ${form} in .types/forge.d.ts, at its line`, () => {
        expect(baseline({ ".types/forge.d.ts": source })).toEqual([[".types/forge.d.ts", line, WORKER]]);
      });
    }

    it("fails a path reference that resolves to the shim's own file", () => {
      const root = fixture({}, LAYOUT);
      const target = relative(join(root, ".types"), SHIM_FILE);
      writeFileSync(join(root, ".types/forge.d.ts"), `/// <reference types="@y-core/forge/testing/bun" />\n/// <reference path="${target}" />\n`);

      expect(findingsAt(root, { baseline: true })).toEqual([[".types/forge.d.ts", 2, WORKER]]);
    });

    it("passes a path reference to another file named node.d.ts", () => {
      expect(baseline({ "src/node.d.ts": "export {};\n", ".types/forge.d.ts": '/// <reference path="../src/node.d.ts" />\n' })).toEqual([]);
    });
  });

  describe("a file outside the include, reached from one inside it", () => {
    const HELPER = { "tests/helper.ts": `${SHIM_REFERENCE}export const h = 1;\n` };
    for (const { form, files } of [
      { form: "an extensionless import", files: { "src/worker.ts": 'import { h } from "../tests/helper";\nexport default h;\n' } },
      { form: "an import naming the `.ts`", files: { "src/worker.ts": 'import "../tests/helper.ts";\n' } },
      { form: "an import naming the emitted `.js`", files: { "src/worker.ts": 'import { h } from "../tests/helper.js";\nexport default h;\n' } },
      { form: "a re-export", files: { "src/worker.ts": 'export * from "../tests/helper";\n' } },
      { form: "a dynamic import", files: { "src/worker.ts": 'export const load = () => import("../tests/helper");\n' } },
      { form: "a chain of two imports", files: { "src/worker.ts": 'import "./setup";\n', "src/setup.ts": 'import "../tests/helper";\n' } },
      { form: "a path reference from .types/", files: { ".types/forge.d.ts": '/// <reference path="../tests/helper.ts" />\n' } },
    ]) {
      it(`fails the reached file, through ${form}`, () => {
        expect(baseline({ ...HELPER, ...files })).toEqual([["tests/helper.ts", 1, WORKER]]);
      });
    }

    it("fails a directory's index file, reached through an import of the directory", () => {
      expect(baseline({ "tests/support/index.ts": SHIM_REFERENCE, "src/worker.ts": 'import "../tests/support";\n' })).toEqual([
        ["tests/support/index.ts", 1, WORKER],
      ]);
    });

    it("fails the shim's home in tests/ once .types/ reaches it by path", () => {
      expect(baseline({ ".types/forge.d.ts": '/// <reference path="../tests/forge-node.d.ts" />\n' })).toEqual([
        ["tests/forge-node.d.ts", 1, WORKER],
      ]);
    });
  });

  describe("what does not name the shim", () => {
    for (const { form, files } of [
      { form: "a commented-out import", files: { "src/x.ts": '// import "@y-core/forge/testing/node";\nexport {};\n' } },
      { form: "an import inside a block comment", files: { "src/x.ts": '/*\nimport "@y-core/forge/testing/node";\n*/\nexport {};\n' } },
      { form: "the specifier held in a string", files: { "src/x.ts": 'export const NAME = "@y-core/forge/testing/node";\n' } },
      { form: "a reference to another types package", files: { "src/x.ts": '/// <reference types="node" />\nexport {};\n' } },
      { form: "a reference to a subpath beside the shim", files: { "src/x.ts": '/// <reference types="@y-core/forge/testing/node-extra" />\n' } },
      { form: "a referencing file in tests/ that nothing imports", files: { "tests/helper.ts": SHIM_REFERENCE } },
      {
        form: "a commented-out import of a referencing file",
        files: { "tests/helper.ts": SHIM_REFERENCE, "src/worker.ts": '// import "../tests/helper";\nexport default {};\n' },
      },
      {
        form: "an import into node_modules/",
        files: { "node_modules/x/index.d.ts": SHIM_REFERENCE, "src/worker.ts": 'import "../node_modules/x/index";\n' },
      },
      {
        form: "node_modules/ under a whole-tree include",
        files: {
          "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE, include: ["**/*.d.ts"] }),
          "tests/forge-node.d.ts": undefined,
          "node_modules/x/index.d.ts": SHIM_REFERENCE,
        },
      },
      { form: "a dot-directory under a `**` include", files: { "src/.cache/x.ts": SHIM_REFERENCE } },
    ]) {
      it(`passes ${form}`, () => {
        expect(baseline(files)).toEqual([]);
      });
    }
  });

  describe("what the Worker program includes", () => {
    const REFERENCING = `${SHIM_REFERENCE}export {};\n`;
    for (const { form, tsconfig, file } of [
      { form: "a bare directory", tsconfig: { extends: TSCONFIG_BASE, include: ["src"] }, file: "src/a/b.ts" },
      { form: "a file named in `include`", tsconfig: { extends: TSCONFIG_BASE, include: ["lib/x.ts"] }, file: "lib/x.ts" },
      { form: "a `?` wildcard", tsconfig: { extends: TSCONFIG_BASE, include: ["lib/?.ts"] }, file: "lib/x.ts" },
      { form: "a `.tsx` under `**`", tsconfig: { extends: TSCONFIG_BASE, include: ["src/**/*.tsx"] }, file: "src/a/view.tsx" },
      { form: "a `files` entry", tsconfig: { extends: TSCONFIG_BASE, files: ["lib/x.ts"] }, file: "lib/x.ts" },
    ]) {
      it(`reaches ${form}`, () => {
        expect(baseline({ "tsconfig.json": JSON.stringify(tsconfig), [file]: REFERENCING })).toEqual([[file, 1, WORKER]]);
      });
    }

    it("reaches every file, tests/ included, when the tsconfig names neither `include` nor `files`", () => {
      expect(baseline({ "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE }), "lib/x.ts": REFERENCING })).toEqual([
        [
          "tsconfig.json",
          undefined,
          "with no `include`, it covers `config/` — build-time code is compiled by `tsconfig.config.json`, apart from this program's",
        ],
        ["lib/x.ts", 1, WORKER],
        ["tests/forge-node.d.ts", 1, WORKER],
      ]);
    });

    it("reaches no file outside the patterns it does name", () => {
      expect(baseline({ "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE, include: ["src/*.ts"] }), "src/a/b.ts": REFERENCING })).toEqual(
        [],
      );
    });

    it("takes `include` from a relative base it extends, without the `.json` spelled", () => {
      const files = {
        "tsconfig.shared.json": JSON.stringify({ compilerOptions: { types: [] }, include: ["lib/**/*.ts"] }),
        "tsconfig.worker.json": JSON.stringify({ extends: "./tsconfig.shared" }),
        "lib/x.ts": REFERENCING,
        "src/x.ts": REFERENCING,
      };

      expect(library(files, ["tsconfig.worker.json"])).toEqual([["lib/x.ts", 1, reached("tsconfig.worker.json")]]);
    });

    it("reaches everything under the program's directory when its `extends` chain loops without an `include`", () => {
      const files = {
        "w/tsconfig.json": JSON.stringify({ extends: "./tsconfig.loop.json" }),
        "w/tsconfig.loop.json": JSON.stringify({ extends: "./tsconfig.json" }),
        "w/x.ts": REFERENCING,
        "lib/x.ts": REFERENCING,
      };

      expect(library(files, ["w/tsconfig.json"])).toEqual([["w/x.ts", 1, reached("w/tsconfig.json")]]);
    });
  });

  describe("the shim in a Worker program's `types`", () => {
    it("fails it under `baseline` both as an override of the base and as the shim", () => {
      const tsconfig = { extends: TSCONFIG_BASE, include: ["src/**/*.ts"], compilerOptions: { types: ["@y-core/forge/testing/node"] } };

      expect(baseline({ "tsconfig.json": JSON.stringify(tsconfig) })).toEqual([
        [
          "tsconfig.json",
          undefined,
          "overrides the base's `types` — a local compiler option is an addition; a change to a base one is made in the base",
        ],
        ["tsconfig.json", undefined, LISTED],
      ]);
    });

    it("fails it in a named program, and in the base a named program extends", () => {
      const listed = { compilerOptions: { types: ["@y-core/forge/testing/node"] }, include: ["src/**/*.ts"] };

      expect(library({ "tests/fixtures/x/tsconfig.json": JSON.stringify(listed) }, ["tests/fixtures/x/tsconfig.json"])).toEqual([
        ["tests/fixtures/x/tsconfig.json", undefined, LISTED],
      ]);
      expect(
        library(
          { "tests/fixtures/x/base.json": JSON.stringify(listed), "tests/fixtures/x/tsconfig.json": JSON.stringify({ extends: "./base.json" }) },
          ["tests/fixtures/x/tsconfig.json"],
        ),
      ).toEqual([["tests/fixtures/x/tsconfig.json", undefined, LISTED]]);
    });

    it("fails it in a base a named program extends without the `.json` spelled", () => {
      const listed = { compilerOptions: { types: ["@y-core/forge/testing/node"] }, include: ["src/**/*.ts"] };

      expect(
        library({ "tests/fixtures/x/base.json": JSON.stringify(listed), "tests/fixtures/x/tsconfig.json": JSON.stringify({ extends: "./base" }) }, [
          "tests/fixtures/x/tsconfig.json",
        ]),
      ).toEqual([["tests/fixtures/x/tsconfig.json", undefined, LISTED]]);
    });

    it("passes a program whose `types` names another package", () => {
      const program = { compilerOptions: { types: ["@y-core/forge/testing/bun"] }, include: ["src/**/*.ts"] };

      expect(library({ "tests/fixtures/x/tsconfig.json": JSON.stringify(program) }, ["tests/fixtures/x/tsconfig.json"])).toEqual([]);
    });
  });

  describe("`workerPrograms`", () => {
    const PROGRAM = "tests/fixtures/x/tsconfig.json";
    const PROGRAM_CONFIG = JSON.stringify({ compilerOptions: { types: [] }, include: ["src/**/*.ts"] });

    it("fails a referencing file a named program reaches, naming that program", () => {
      expect(library({ [PROGRAM]: PROGRAM_CONFIG, "tests/fixtures/x/src/worker.ts": SHIM_REFERENCE }, [PROGRAM])).toEqual([
        ["tests/fixtures/x/src/worker.ts", 1, reached(PROGRAM)],
      ]);
    });

    it("fails a named program that is missing", () => {
      expect(library({}, [PROGRAM])).toEqual([[PROGRAM, undefined, "is missing — `workerPrograms` names it"]]);
    });

    it("fails a named program that is not a JSON object", () => {
      expect(library({ [PROGRAM]: "[]" }, [PROGRAM])).toEqual([[PROGRAM, undefined, "is not a JSON object"]]);
    });

    it("judges no program without `workerPrograms` or `baseline`", () => {
      expect(library({ "tsconfig.json": JSON.stringify({ compilerOptions: { types: [] } }), "src/x.ts": SHIM_REFERENCE })).toEqual([]);
    });

    it("judges every program it names under `baseline`, the root tsconfig among them", () => {
      expect(
        baseline({ [PROGRAM]: PROGRAM_CONFIG, "tests/fixtures/x/src/worker.ts": SHIM_REFERENCE, "src/x.ts": SHIM_REFERENCE }, [
          "tsconfig.json",
          PROGRAM,
        ]),
      ).toEqual([
        ["src/x.ts", 1, WORKER],
        ["tests/fixtures/x/src/worker.ts", 1, reached(PROGRAM)],
      ]);
    });

    it("reports a missing default `tsconfig.json` once, as the baseline's own finding", () => {
      expect(baseline({ "tsconfig.json": undefined })).toEqual([["tsconfig.json", undefined, "is missing"]]);
    });
  });

  it("reports findings by file, then by line, whatever order they are reached in", () => {
    const files = {
      "src/worker.ts": 'import "../lib/a";\n',
      "src/z.ts": SHIM_REFERENCE,
      "lib/a.ts": `import "@y-core/forge/testing/node";\n${SHIM_REFERENCE}`,
    };

    expect(baseline(files)).toEqual([
      ["lib/a.ts", 1, WORKER],
      ["lib/a.ts", 2, WORKER],
      ["src/z.ts", 1, WORKER],
    ]);
  });
});

describe("checkConfigFiles() — the build-time program", () => {
  const BUILD_TIME = "@y-core/forge/tooling/build-time";
  const BUILD_TIME_FILE = join(import.meta.dir, "../../config/build-time.d.ts");
  const BUILD_TIME_REFERENCE = `/// <reference types="${BUILD_TIME}" />\n`;
  const CANONICAL = {
    extends: "./tsconfig.json",
    compilerOptions: { types: [BUILD_TIME] },
    include: ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts", ".types/**/*.d.ts"],
  };
  const LAYOUT: Record<string, string> = {
    "config/x.config.ts": PASSING,
    ".oxlintrc.json": JSON.stringify({ extends: [OXLINT_BASE], ignorePatterns: [".forge/**", ".types/**"] }),
    ".oxfmtrc.json": readFileSync(join(import.meta.dir, "../../config/oxfmt.base.json"), "utf-8"),
    "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE, include: ["src/**/*.ts", ".types/**/*.d.ts"] }),
    "tsconfig.node.json": JSON.stringify({ extends: "./tsconfig.json", include: ["tests/**/*.ts"] }),
    "tsconfig.config.json": JSON.stringify(CANONICAL),
    "scripts/seed.ts": "export {};\n",
    "playwright.config.ts": "export default {};\n",
    "src/worker.ts": "export default {};\n",
    "tests/worker.test.ts": "export {};\n",
  };
  const FILE = "tsconfig.config.json";
  const leftOut = (path: string): string =>
    `its \`include\` leaves out \`${path}\` — Bun and Playwright load it untyped, so only this program compiles it`;
  const reaches = (tree: string): string =>
    `its \`include\` reaches \`${tree}/\` — the Worker and node programs compile it; this program reaches it only through imports`;
  const covers = (tree: string): string =>
    `its \`include\` covers \`${tree}\` — build-time code is compiled by \`tsconfig.config.json\`, apart from this program's`;
  const LISTED = `lists \`${BUILD_TIME}\` in \`types\`, so every file it compiles sees node's globals — only \`tsconfig.config.json\` names it`;
  const reached = (program: string): string =>
    `references \`${BUILD_TIME}\`, and \`${program}\` compiles it with the Worker files, where node's globals would then typecheck — only \`tsconfig.config.json\` names it`;
  const WORKER = reached("tsconfig.json");

  type Row = [string | undefined, number | undefined, string];

  function fixture(files: Record<string, string | undefined>, base: Record<string, string>): string {
    const tree = Object.entries({ ...base, ...files }).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const root = gateFixtureRoot(Object.fromEntries(tree), "forge-config-build-time-");
    roots.push(root);
    return root;
  }

  function findingsAt(root: string, options: Omit<ConfigFileCheckOptions, "root">): Row[] {
    return checkConfigFiles({ root, ...options }).findings.map((finding) => [finding.file, finding.line, finding.message]);
  }

  const baseline = (files: Record<string, string | undefined> = {}): Row[] => findingsAt(fixture(files, LAYOUT), { baseline: true });

  const withProgram = (config: unknown, files: Record<string, string | undefined> = {}): Row[] =>
    baseline({ ...files, [FILE]: JSON.stringify(config) });

  it("passes the canonical program: extends the Worker program, the build-time types alone, an include of config/, scripts/ and the Playwright config", () => {
    expect(checkConfigFiles({ root: fixture({}, LAYOUT), baseline: true })).toEqual({
      ok: true,
      findings: [],
      summary: "1 config module(s) and the tool configs",
    });
  });

  describe("the file", () => {
    it("fails a missing `tsconfig.config.json`", () => {
      expect(baseline({ [FILE]: undefined })).toEqual([[FILE, undefined, "is missing"]]);
    });

    it("fails a `.jsonc` spelling in its place, naming the `.json` it should be", () => {
      expect(baseline({ [FILE]: undefined, "tsconfig.config.jsonc": JSON.stringify(CANONICAL) })).toEqual([
        ["tsconfig.config.jsonc", undefined, "name it `tsconfig.config.json` — the fleet spells every tool config `.json`"],
      ]);
    });

    it("fails a `tsconfig.config.json` that is not a JSON object", () => {
      expect(baseline({ [FILE]: "[]" })).toEqual([[FILE, undefined, "is not a JSON object"]]);
    });

    it("holds no `tsconfig.config.json` to anything without `baseline`", () => {
      const root = fixture({}, { "config/x.config.ts": PASSING, "tsconfig.json": JSON.stringify({ compilerOptions: { types: [] } }) });

      expect(findingsAt(root, {})).toEqual([]);
    });
  });

  describe("its shape", () => {
    const NOT_EXTENDING =
      "does not extend `./tsconfig.json` — the build-time program takes the Worker program's options and adds only its `types` and `include`";
    const NO_INCLUDE = "has no `include` — the build-time program names the trees it compiles, `config/`, `scripts/` and `playwright.config.ts`";
    const EXCLUDE = "has an `exclude` key — `include` is the whole answer";
    const extraKey = (key: string): string =>
      `sets \`${key}\` — the build-time program differs from the Worker program in its \`types\` and \`include\` alone`;
    const OPTIONS = `\`compilerOptions\` is not exactly \`{ "types": ["${BUILD_TIME}"] }\` — the build-time program adds the build-time globals and nothing else`;
    const { include, compilerOptions } = CANONICAL;

    for (const { shape, config, expected } of [
      { shape: "extends the node program", config: { extends: "./tsconfig.node.json", compilerOptions, include }, expected: [NOT_EXTENDING] },
      { shape: "extends forge's base directly", config: { extends: TSCONFIG_BASE, compilerOptions, include }, expected: [NOT_EXTENDING] },
      { shape: "extends nothing", config: { compilerOptions, include }, expected: [NOT_EXTENDING] },
      {
        shape: "has no `include`, leaving every build-time file out",
        config: { extends: "./tsconfig.json", compilerOptions },
        expected: [NO_INCLUDE, leftOut("config/x.config.ts"), leftOut("scripts/seed.ts"), leftOut("playwright.config.ts")],
      },
      { shape: "has an `exclude`", config: { ...CANONICAL, exclude: ["scripts/old/**"] }, expected: [EXCLUDE] },
      { shape: "adds a top-level `files`", config: { ...CANONICAL, files: ["scripts/seed.ts"] }, expected: [extraKey("files")] },
      { shape: "adds a top-level `references`", config: { ...CANONICAL, references: [] }, expected: [extraKey("references")] },
      { shape: "has no `compilerOptions`", config: { extends: "./tsconfig.json", include }, expected: [OPTIONS] },
      {
        shape: "adds a compiler option beside `types`",
        config: { ...CANONICAL, compilerOptions: { types: [BUILD_TIME], strict: false } },
        expected: [OPTIONS],
      },
      { shape: "sets `types` to `[]`", config: { ...CANONICAL, compilerOptions: { types: [] } }, expected: [OPTIONS] },
      {
        shape: "lists another package in place of the subpath",
        config: { ...CANONICAL, compilerOptions: { types: ["node"] } },
        expected: [OPTIONS],
      },
      {
        shape: "lists the node shim in place of the subpath",
        config: { ...CANONICAL, compilerOptions: { types: ["@y-core/forge/testing/node"] } },
        expected: [OPTIONS],
      },
      {
        shape: "lists the node shim beside the subpath",
        config: { ...CANONICAL, compilerOptions: { types: [BUILD_TIME, "@y-core/forge/testing/node"] } },
        expected: [OPTIONS],
      },
      {
        shape: "breaks every rule, extra keys reported in the order the file writes them",
        config: { exclude: [], files: [], extends: "../tsconfig.json" },
        expected: [
          NOT_EXTENDING,
          NO_INCLUDE,
          EXCLUDE,
          extraKey("files"),
          OPTIONS,
          leftOut("config/x.config.ts"),
          leftOut("scripts/seed.ts"),
          leftOut("playwright.config.ts"),
        ],
      },
    ]) {
      it(`fails a build-time tsconfig that ${shape}`, () => {
        expect(withProgram(config)).toEqual(expected.map((message): Row => [FILE, undefined, message]));
      });
    }

    it("reads comments and trailing commas, as tsc does", () => {
      const source = `{\n  // the build-time trees\n  "extends": "./tsconfig.json",\n  "compilerOptions": { "types": ["${BUILD_TIME}"], },\n  "include": ${JSON.stringify(include)},\n}\n`;

      expect(baseline({ [FILE]: source })).toEqual([]);
    });
  });

  describe("what its `include` covers", () => {
    const ENTRY = 'import { A } from "./data";\nimport { defineX } from "x";\n\nexport const x = defineX({ A });\n';

    it("fails a module under config/ its include leaves out, though an entry point imports it", () => {
      const config = { ...CANONICAL, include: ["config/*.config.ts", "scripts/**/*.ts", "playwright.config.ts"] };

      expect(withProgram(config, { "config/x.config.ts": ENTRY, "config/data.ts": "export const A = 1;\n" })).toEqual([
        [FILE, undefined, leftOut("config/data.ts")],
      ]);
    });

    it("fails a `playwright.config.ts` its include leaves out", () => {
      expect(withProgram({ ...CANONICAL, include: ["config/**/*.ts", "scripts/**/*.ts"] })).toEqual([
        [FILE, undefined, leftOut("playwright.config.ts")],
      ]);
    });

    it("fails a script under scripts/ its include leaves out, nested or not", () => {
      const config = { ...CANONICAL, include: ["config/**/*.ts", "scripts/*.ts", "playwright.config.ts"] };

      expect(withProgram(config, { "scripts/db/reset.ts": "export {};\n" })).toEqual([[FILE, undefined, leftOut("scripts/db/reset.ts")]]);
    });

    it("reports the scripts its include leaves out by name, whatever order the directory lists them in", () => {
      const config = { ...CANONICAL, include: ["config/**/*.ts", "playwright.config.ts"] };
      const scripts = {
        "scripts/seed.ts": undefined,
        "scripts/c.ts": "export {};\n",
        "scripts/a.ts": "export {};\n",
        "scripts/b.ts": "export {};\n",
      };

      expect(withProgram(config, scripts)).toEqual(
        ["scripts/a.ts", "scripts/b.ts", "scripts/c.ts"].map((path): Row => [FILE, undefined, leftOut(path)]),
      );
    });

    it("passes an app with no scripts/ and no Playwright config, whose include still names them", () => {
      expect(baseline({ "scripts/seed.ts": undefined, "playwright.config.ts": undefined })).toEqual([]);
    });

    it("passes an include naming the trees without `.types/`, which only the Worker program then compiles", () => {
      expect(withProgram({ ...CANONICAL, include: ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts"] })).toEqual([]);
    });

    it("holds only `.ts` under config/ and scripts/ to coverage, not a JSON state file or a shell script", () => {
      expect(baseline({ "scripts/deploy.sh": "#!/bin/sh\n", "config/comment-budget-baseline.json": "{}\n" })).toEqual([]);
    });

    for (const { form, pattern, expected } of [
      { form: "src/", pattern: "src/**/*.ts", expected: [reaches("src")] },
      { form: "tests/", pattern: "tests/**/*.ts", expected: [reaches("tests")] },
      {
        form: "src/ and tests/ alike, through a whole-tree pattern, in name order",
        pattern: "**/*.ts",
        expected: [reaches("src"), reaches("tests")],
      },
    ]) {
      it(`fails an include that reaches ${form}`, () => {
        expect(withProgram({ ...CANONICAL, include: [...CANONICAL.include, pattern] })).toEqual(
          expected.map((message): Row => [FILE, undefined, message]),
        );
      });
    }
  });

  describe("the build-time trees in the other two programs", () => {
    for (const { form, file, include, expected } of [
      {
        form: "the Worker program covering config/",
        file: "tsconfig.json",
        include: ["src/**/*.ts", ".types/**/*.d.ts", "config/**/*.ts"],
        expected: ["config/"],
      },
      {
        form: "the Worker program covering the Playwright config",
        file: "tsconfig.json",
        include: ["src/**/*.ts", "playwright.config.ts"],
        expected: ["playwright.config.ts"],
      },
      {
        form: "the node program covering scripts/",
        file: "tsconfig.node.json",
        include: ["tests/**/*.ts", "scripts/**/*.ts"],
        expected: ["scripts/"],
      },
      {
        form: "the node program covering every build-time tree, in name order",
        file: "tsconfig.node.json",
        include: ["tests/**/*.ts", "*.ts", "config/**/*.ts", "scripts/**/*.ts"],
        expected: ["config/", "playwright.config.ts", "scripts/"],
      },
    ]) {
      it(`fails ${form}`, () => {
        const config = file === "tsconfig.json" ? { extends: TSCONFIG_BASE, include } : { extends: "./tsconfig.json", include };

        expect(baseline({ [file]: JSON.stringify(config) })).toEqual(expected.map((tree): Row => [file, undefined, covers(tree)]));
      });
    }

    it("fails a `${configDir}` include and files entry as it does the relative spelling, directly and through `extends`", () => {
      const include = ["src/**/*.ts", "${configDir}/config/**/*.ts"];
      const row: Row = ["tsconfig.json", undefined, covers("config/")];
      const chained = (base: object): Record<string, string> => ({
        "tsconfig.json": JSON.stringify({ extends: "./bases/shared.json" }),
        "bases/shared.json": JSON.stringify(base),
      });
      const covering = (files: Record<string, string>): Row[] => baseline(files).filter(([, , message]) => message.includes(" covers `"));

      expect(covering({ "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE, include }) })).toEqual([row]);
      expect(covering(chained({ include }))).toEqual([row]);
      expect(covering(chained({ files: ["${configDir}/config/x.config.ts"] }))).toEqual([
        ["tsconfig.json", undefined, covers("config/").replace("`include`", "`files`")],
      ]);
    });

    it("reads the build-time program's own `${configDir}` include", () => {
      const patterns = ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts", ".types/**/*.d.ts"].map((path) => `\${configDir}/${path}`);
      const config = { extends: "./tsconfig.json", compilerOptions: { types: [BUILD_TIME] }, include: patterns };
      expect(baseline({ "tsconfig.config.json": JSON.stringify(config) })).toEqual([]);
    });

    it("passes a Worker include of src/ whose files import nothing from a build-time tree", () => {
      expect(baseline({ "src/config.ts": "export const CONFIG = 1;\n" })).toEqual([]);
    });

    it("fails a Worker program with no `include`, which compiles every build-time tree", () => {
      const noInclude = (tree: string): string =>
        `with no \`include\`, it covers \`${tree}\` — build-time code is compiled by \`tsconfig.config.json\`, apart from this program's`;

      expect(baseline({ "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE }) })).toEqual(
        ["config/", "playwright.config.ts", "scripts/"].map((tree): Row => ["tsconfig.json", undefined, noInclude(tree)]),
      );
    });

    it("fails a Worker program whose `files` names a config module", () => {
      const tsconfig = { extends: TSCONFIG_BASE, files: ["src/worker.ts", "config/x.config.ts"] };

      expect(baseline({ "tsconfig.json": JSON.stringify(tsconfig) })).toEqual([
        [
          "tsconfig.json",
          undefined,
          "its `files` covers `config/` — build-time code is compiled by `tsconfig.config.json`, apart from this program's",
        ],
      ]);
    });
  });

  describe("the subpath named from the Worker program", () => {
    it("fails it in the Worker program's `types` under `baseline`, both as an override of the base and as the subpath", () => {
      const tsconfig = { extends: TSCONFIG_BASE, include: ["src/**/*.ts"], compilerOptions: { types: [BUILD_TIME] } };

      expect(baseline({ "tsconfig.json": JSON.stringify(tsconfig) })).toEqual([
        [
          "tsconfig.json",
          undefined,
          "overrides the base's `types` — a local compiler option is an addition; a change to a base one is made in the base",
        ],
        ["tsconfig.json", undefined, LISTED],
      ]);
    });

    it("fails it in a named Worker program's `types` without `baseline`", () => {
      const program = "tests/fixtures/x/tsconfig.json";
      const root = fixture(
        {},
        { "config/x.config.ts": PASSING, [program]: JSON.stringify({ compilerOptions: { types: [BUILD_TIME] }, include: ["src/**/*.ts"] }) },
      );

      expect(findingsAt(root, { workerPrograms: [program] })).toEqual([[program, undefined, LISTED]]);
    });

    for (const { form, file, source, line } of [
      { form: "a types reference in src/", file: "src/x.ts", source: BUILD_TIME_REFERENCE, line: 1 },
      { form: "a single-quoted types reference in src/", file: "src/x.ts", source: `/// <reference types='${BUILD_TIME}' />\n`, line: 1 },
      { form: "a side-effect import in src/", file: "src/x.ts", source: `export {};\nimport "${BUILD_TIME}";\n`, line: 2 },
      { form: "a type-only import in src/", file: "src/x.ts", source: `export {};\n\nimport type {} from "${BUILD_TIME}";\n`, line: 3 },
      { form: "a types reference in .types/", file: ".types/forge.d.ts", source: `// the ambient surface\n${BUILD_TIME_REFERENCE}`, line: 2 },
    ]) {
      it(`fails ${form}, at its line`, () => {
        expect(baseline({ [file]: source })).toEqual([[file, line, WORKER]]);
      });
    }

    it("fails a path reference that resolves to the subpath's own file", () => {
      const root = fixture({ ".types/forge.d.ts": "export {};\n" }, LAYOUT);
      writeFileSync(join(root, ".types/forge.d.ts"), `/// <reference path="${relative(join(root, ".types"), BUILD_TIME_FILE)}" />\n`);

      expect(findingsAt(root, { baseline: true })).toEqual([[".types/forge.d.ts", 1, WORKER]]);
    });

    it("fails a script under scripts/ that names it once a Worker file imports that script", () => {
      expect(
        baseline({
          "scripts/env.ts": `${BUILD_TIME_REFERENCE}export const env = 1;\n`,
          "src/worker.ts": 'import { env } from "../scripts/env";\nexport default env;\n',
        }),
      ).toEqual([["scripts/env.ts", 1, WORKER]]);
    });

    it("passes it named from a script and from the Playwright config, which only the build-time program compiles", () => {
      expect(
        baseline({
          "scripts/seed.ts": `${BUILD_TIME_REFERENCE}export {};\n`,
          "playwright.config.ts": `${BUILD_TIME_REFERENCE}export default {};\n`,
        }),
      ).toEqual([]);
    });

    it("passes the specifier held in a string or a comment", () => {
      expect(baseline({ "src/x.ts": `// import "${BUILD_TIME}";\nexport const NAME = "${BUILD_TIME}";\n` })).toEqual([]);
    });
  });
});

describe("checkConfigFiles() — the manifest", () => {
  const SCRIPTS = {
    "verify:edit": "forge verify --tier static",
    "verify:review": "forge verify --tier unit",
    "verify:commit": "forge verify --tier runtime",
    "verify:push": "forge verify --tier=scheduled",
  };
  const GATED = { scripts: SCRIPTS };

  function manifestFindings(manifest: unknown, files: Record<string, string> = {}, baseline = false): [string | undefined, string][] {
    const root = gateFixtureRoot({ "config/x.config.ts": PASSING, "package.json": JSON.stringify(manifest), ...files }, "forge-config-manifest-");
    roots.push(root);
    return checkConfigFiles({ root, baseline }).findings.map((finding) => [finding.file, finding.message]);
  }

  it("passes a manifest whose four gate scripts each run their tier", () => {
    expect(manifestFindings(GATED)).toEqual([]);
  });

  it.each([
    ["verify:edit", "it is the check run while writing"],
    ["verify:review", "it is the check run before review"],
    ["verify:commit", "it is the gate run before a commit is approved"],
    ["verify:push", "the push hook looks for it, and the release and the daily cron run it"],
  ])("fails a manifest with no `%s`, which bare `verify` does not stand in for", (name, runs) => {
    const { [name as keyof typeof SCRIPTS]: _, ...rest } = SCRIPTS;
    expect(manifestFindings({ scripts: { ...rest, verify: "forge verify" } })).toEqual([
      ["package.json", `\`scripts\` has no \`${name}\` — ${runs}`],
    ]);
  });

  it.each([
    ["verify:edit", "static", "unit"],
    ["verify:review", "unit", "static"],
    ["verify:commit", "runtime", "unit"],
    ["verify:push", "scheduled", "runtime"],
  ])("fails a `%s` that does not run `--tier %s`", (name, tier, other) => {
    const wrong: [string, string][] = [["package.json", `\`${name}\` does not run the gate with \`--tier ${tier}\``]];
    expect(manifestFindings({ scripts: { ...SCRIPTS, [name]: `forge verify --tier ${other}` } })).toEqual(wrong);
    expect(manifestFindings({ scripts: { ...SCRIPTS, [name]: "forge verify" } })).toEqual(wrong);
  });

  it.each([
    ["verify:static", "verify:edit"],
    ["verify:unit", "verify:review"],
    ["verify:scheduled", "verify:push"],
  ])("fails a leftover `%s`, naming `%s` as its replacement", (was, name) => {
    const { [name as keyof typeof SCRIPTS]: command, ...rest } = SCRIPTS;
    expect(manifestFindings({ scripts: { ...rest, [was]: command } })).toEqual([
      ["package.json", `\`scripts\` still has \`${was}\` — rename it to \`${name}\``],
    ]);
    expect(manifestFindings({ scripts: { ...SCRIPTS, [was]: command } })).toEqual([
      ["package.json", `\`scripts\` still has \`${was}\` — remove it, because \`${name}\` replaces it`],
    ]);
  });

  describe("under `baseline`", () => {
    const OXLINT = JSON.stringify({ extends: [OXLINT_BASE], ignorePatterns: [".forge/**", ".types/**"] });
    const OXFMT = readFileSync(join(import.meta.dir, "../../config/oxfmt.base.json"), "utf-8");
    const BUNFIG = "[install]\nminimumReleaseAge = 259200\n";
    const CONFIGS = {
      ".oxlintrc.json": OXLINT,
      ".oxfmtrc.json": OXFMT,
      "tsconfig.json": JSON.stringify({ extends: TSCONFIG_BASE, include: ["src/**/*.ts"] }),
      "tsconfig.node.json": JSON.stringify({ extends: "./tsconfig.json", include: ["tests/**/*.ts"] }),
      "tsconfig.config.json": JSON.stringify({
        extends: "./tsconfig.json",
        compilerOptions: { types: ["@y-core/forge/tooling/build-time"] },
        include: ["config/**/*.ts"],
      }),
      "bunfig.toml": BUNFIG,
    };
    const FORGE = JSON.parse(readFileSync(join(import.meta.dir, "../../../../package.json"), "utf-8")) as {
      packageManager: string;
      devDependencies: Record<string, string>;
    };
    const TOOLCHAIN = { "@playwright/test": FORGE.devDependencies["@playwright/test"] };
    const APP = { ...GATED, packageManager: FORGE.packageManager, devDependencies: TOOLCHAIN };

    it("passes an app pinning forge's toolchain with neither oxlint nor oxlint-tsgolint", () => {
      expect(manifestFindings(APP, CONFIGS, true)).toEqual([]);
    });

    it("fails a Bun that differs from the installed forge's", () => {
      expect(manifestFindings({ ...APP, packageManager: "bun@0.0.1" }, CONFIGS, true)).toEqual([
        ["package.json", `\`packageManager\` is \`bun@0.0.1\`, where forge's is \`${FORGE.packageManager}\``],
      ]);
    });

    it("passes an app still pinning oxlint and oxlint-tsgolint at any version, since forge pins neither", () => {
      const app = { ...APP, devDependencies: { ...TOOLCHAIN, oxlint: "0.0.1", "oxlint-tsgolint": "0.0.1" } };
      expect(manifestFindings(app, CONFIGS, true)).toEqual([]);
    });

    it("fails a Playwright pin that differs from the installed forge's", () => {
      const app = { ...APP, devDependencies: { ...TOOLCHAIN, "@playwright/test": "^1.65.1" } };
      expect(manifestFindings(app, CONFIGS, true)).toEqual([
        ["package.json", `pins \`@playwright/test\` at \`^1.65.1\`, where forge pins \`${TOOLCHAIN["@playwright/test"]}\``],
      ]);
    });

    it("passes a release age at or above three days in `[install]`, underscores and a trailing comment allowed", () => {
      expect(manifestFindings(APP, { ...CONFIGS, "bunfig.toml": "[install]\nminimumReleaseAge = 604_800 # a week\n" }, true)).toEqual([]);
    });

    it("fails a missing `bunfig.toml`, a release age outside `[install]`, and one under three days", () => {
      const noBunfig = Object.fromEntries(Object.entries(CONFIGS).filter(([file]) => file !== "bunfig.toml"));
      const missing = ["bunfig.toml", "sets no `[install] minimumReleaseAge` — set it to at least `259200` (three days)"];
      expect(manifestFindings(APP, noBunfig, true)).toEqual([missing]);
      expect(manifestFindings(APP, { ...CONFIGS, "bunfig.toml": "[test]\nminimumReleaseAge = 259200\n" }, true)).toEqual([missing]);
      expect(manifestFindings(APP, { ...CONFIGS, "bunfig.toml": "[install]\nminimumReleaseAge = 3600\n" }, true)).toEqual([
        ["bunfig.toml", "sets `minimumReleaseAge` to `3600` — the fleet's floor is `259200` (three days)"],
      ]);
    });
  });
});

describe("checkConfigFiles() — a library's ambient types", () => {
  function typesFindings(files: Record<string, string>): [string | undefined, string][] {
    const root = gateFixtureRoot({ "config/x.config.ts": PASSING, ...files }, "forge-config-types-");
    roots.push(root);
    return checkConfigFiles({ root }).findings.map((finding) => [finding.file, finding.message]);
  }

  it("passes every root tsconfig that sets `types: []`, itself or through a relative base", () => {
    expect(
      typesFindings({
        "tsconfig.json": JSON.stringify({ compilerOptions: { types: [] } }),
        "tsconfig.build.json": JSON.stringify({ extends: "./tsconfig.json" }),
        "tests/tsconfig.json": JSON.stringify({}),
      }),
    ).toEqual([]);
  });

  it("fails a tsconfig with no `types` anywhere in its chain, and one that lists a package", () => {
    expect(
      typesFindings({
        "tsconfig.json": JSON.stringify({ extends: "@tsconfig/strictest" }),
        "tsconfig.node.json": JSON.stringify({ compilerOptions: { types: ["node"] } }),
      }),
    ).toEqual([
      [
        "tsconfig.json",
        "sets no `compilerOptions.types`, so every installed `@types/*` is included — a library's compiler includes no ambient type package, so set it to `[]`",
      ],
      ["tsconfig.node.json", 'sets `types` to `["node"]` — a library\'s compiler includes no ambient type package, so set it to `[]`'],
    ]);
  });

  const UNSET =
    "sets no `compilerOptions.types`, so every installed `@types/*` is included — a library's compiler includes no ambient type package, so set it to `[]`";
  const NODE_LISTED = 'sets `types` to `["node"]` — a library\'s compiler includes no ambient type package, so set it to `[]`';

  it("follows an `extends` written without `.json`, failing the package its base lists and passing its base's `[]`", () => {
    const child = JSON.stringify({ extends: "./bases/library" });

    expect(typesFindings({ "tsconfig.json": child, "bases/library.json": JSON.stringify({ compilerOptions: { types: ["node"] } }) })).toEqual([
      ["tsconfig.json", NODE_LISTED],
    ]);
    expect(typesFindings({ "tsconfig.json": child, "bases/library.json": JSON.stringify({ compilerOptions: { types: [] } }) })).toEqual([]);
  });

  it("follows an absolute `extends`", () => {
    const root = gateFixtureRoot({ "bases/library.json": JSON.stringify({ compilerOptions: { types: [] } }) }, "forge-config-types-");
    roots.push(root);

    expect(typesFindings({ "tsconfig.json": JSON.stringify({ extends: join(root, "bases/library") }) })).toEqual([]);
  });

  it.each([
    { order: "the listing base last", parents: ["./bases/empty.json", "./bases/node.json"], expected: [["tsconfig.json", NODE_LISTED]] },
    { order: "the empty base last", parents: ["./bases/node.json", "./bases/empty.json"], expected: [] },
    { order: "a base setting no `types` last", parents: ["./bases/empty.json", "./bases/unset.json"], expected: [] },
    { order: "only bases setting no `types`", parents: ["./bases/unset.json", "./bases/unset.json"], expected: [["tsconfig.json", UNSET]] },
  ])("takes `types` from the later base of an array `extends`, with $order", ({ parents, expected }) => {
    expect(
      typesFindings({
        "tsconfig.json": JSON.stringify({ extends: parents }),
        "bases/empty.json": JSON.stringify({ compilerOptions: { types: [] } }),
        "bases/node.json": JSON.stringify({ compilerOptions: { types: ["node"] } }),
        "bases/unset.json": JSON.stringify({ compilerOptions: {} }),
      }),
    ).toEqual(expected);
  });

  it("reports root tsconfigs in name order, whatever order the directory lists them in", () => {
    const unset = JSON.stringify({});
    const findings = typesFindings({ "tsconfig.z.json": unset, "tsconfig.json": unset, "tsconfig.a.json": unset });
    expect(findings.map(([file]) => file)).toEqual(["tsconfig.a.json", "tsconfig.json", "tsconfig.z.json"]);
  });
});

describe("findLoadedConfigExport()", () => {
  const STEPS = 'import { defineStepsConfig } from "../src/tiers";\n\nconst TIERS = {};\n\n';

  it("answers the `define*` call's export and its line when the name is the one its loader reads", () => {
    expect(findLoadedConfigExport(`${STEPS}export const stepsConfig = defineStepsConfig({\n  tiers: TIERS,\n});\n`)).toEqual({
      name: "stepsConfig",
      line: 5,
    });
    expect(findLoadedConfigExport('import { defineRules } from "./define";\nexport const rules = defineRules([]);\n')).toEqual({
      name: "rules",
      line: 2,
    });
    expect(findLoadedConfigExport('import { defineSecrets } from "../src/config/secrets";\nexport const secrets = defineSecrets({});\n')).toEqual({
      name: "secrets",
      line: 2,
    });
  });

  it("answers the derived-name `define*` export when another export comes before it", () => {
    expect(
      findLoadedConfigExport('import { defineSecrets } from "x";\nexport const NAMES = ["A"];\nexport const secrets = defineSecrets({});\n'),
    ).toEqual({ name: "secrets", line: 3 });
  });

  it("answers nothing for a name the helper's loader does not read", () => {
    expect(findLoadedConfigExport(`${STEPS}export const steps = defineStepsConfig({});\n`)).toBeUndefined();
  });

  it("answers nothing for a helper the module does not import", () => {
    expect(findLoadedConfigExport("export const stepsConfig = defineStepsConfig({});\n")).toBeUndefined();
  });

  it("answers nothing for a call that is not to a `define*` helper", () => {
    expect(findLoadedConfigExport('import { build } from "x";\nexport const stepsConfig = build({});\n')).toBeUndefined();
  });

  it("answers nothing when the `define*` call is not the whole initializer", () => {
    expect(findLoadedConfigExport(`${STEPS}export const stepsConfig = defineStepsConfig({}).tiers;\n`)).toBeUndefined();
  });
});
