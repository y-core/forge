import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";

import { checkDeclaredImports, importedPackage } from "./declared-imports";
import { gateFixtureRoot } from "./gate.fixture";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(...args: Parameters<typeof gateFixtureRoot>): string {
  const root = gateFixtureRoot(...args);
  roots.push(root);
  return root;
}

const manifest = (fields: Record<string, unknown> = {}) => JSON.stringify({ name: "@acme/app", ...fields });

const declaring = (field: string, ...names: string[]) => manifest({ [field]: Object.fromEntries(names.map((name) => [name, "1.0.0"])) });

const DECLARE = "declare it in `dependencies`, or in `devDependencies` where only tests and tooling import it";

const undeclared = (pkg: string) =>
  `\`${pkg}\` is imported but \`package.json\` does not declare it, so it resolves only as another package's dependency`;

function check(files: Record<string, string>, sources: readonly string[] = ["src"]) {
  return checkDeclaredImports({ root: fixtureRoot(files), sources });
}

describe("importedPackage", () => {
  it.each([
    "./a",
    "../a",
    ".",
    "/abs",
    "#relax/x",
    "node:fs",
    "bun:test",
    "bun",
    "cloudflare:workers",
    "data:text/javascript;base64,AA",
    "fs",
    "fs/promises",
    "`${base}/x`",
    "https://esm.sh/left-pad",
  ])("names no package for %s", (specifier) => {
    expect(importedPackage(specifier, [])).toBeNull();
  });

  it("names no package for an exact or a starred `paths` alias", () => {
    expect(importedPackage("@assets", ["@assets"])).toBeNull();
    expect(importedPackage("@app/x", ["@app/*"])).toBeNull();
  });

  it("strips the subpath, keeping a scope", () => {
    expect(importedPackage("valibot/sub", [])).toBe("valibot");
    expect(importedPackage("@scope/pkg/sub", [])).toBe("@scope/pkg");
    expect(importedPackage("test", [])).toBe("test");
  });

  it("lets a bare `*` alias claim no package", () => {
    expect(importedPackage("left-pad", ["*"])).toBe("left-pad");
  });

  it("matches an exact alias only whole, and a starred one by both prefix and suffix", () => {
    expect(importedPackage("@assets/x", ["@assets"])).toBe("@assets/x");
    expect(importedPackage("@gen/x.js", ["@gen/*.js"])).toBeNull();
    expect(importedPackage("@gen/x", ["@gen/*.js"])).toBe("@gen/x");
  });
});

describe("checkDeclaredImports", () => {
  it("fails a package reached only transitively, at its import", () => {
    const result = check({ "package.json": manifest(), "src/a.ts": '\nimport { object } from "valibot";\n' });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ level: "fail", message: undeclared("valibot"), file: "src/a.ts", line: 2, detail: [DECLARE] }]);
  });

  it("passes with a summary counting the modules it scanned", () => {
    const result = check({
      "package.json": declaring("dependencies", "valibot"),
      "src/a.ts": 'import "valibot";\n',
      "src/b.ts": 'import "./a";\n',
      "src/notes.md": 'import "left-pad";\n',
    });
    expect(result).toEqual({ ok: true, findings: [], summary: "every package the 2 modules import is declared" });
  });

  it.each(["a.mts", "a.cts", "a.mjs", "a.cjs", "a.js", "a.jsx", "a.tsx"])("scans a `%s` module", (name) => {
    const result = check({ "package.json": manifest(), [`src/${name}`]: 'import "left-pad";\n' });
    expect(result.findings.map((finding) => finding.file)).toEqual([`src/${name}`]);
  });

  it("reports one finding per package, ordered by package name", () => {
    const result = check({ "package.json": manifest(), "src/a.ts": 'import "zod";\nimport "@b/c";\nimport "left-pad";\n' });
    expect(result.findings.map((finding) => [finding.message, finding.line])).toEqual([
      [undeclared("@b/c"), 2],
      [undeclared("left-pad"), 3],
      [undeclared("zod"), 1],
    ]);
  });

  it.each(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"])("is satisfied by `%s` alone", (field) => {
    expect(check({ "package.json": declaring(field, "valibot"), "src/a.ts": 'import "valibot/sub";\n' }).ok).toBe(true);
  });

  it("passes an import of the package's own name", () => {
    expect(check({ "package.json": manifest(), "src/a.ts": 'import { x } from "@acme/app/sub";\n' }).ok).toBe(true);
  });

  it.each([
    ["an import type", 'import type { T } from "left-pad";\n'],
    ["an export from", 'export { pad } from "left-pad";\n'],
    ["an export *", 'export * from "left-pad";\n'],
    ["a dynamic import", 'const pad = await import("left-pad");\n'],
  ])("fails %s of an undeclared package", (_, source) => {
    const result = check({ "package.json": manifest(), "src/a.ts": source });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => [finding.message, finding.line])).toEqual([[undeclared("left-pad"), 1]]);
  });

  it("accepts a declared `@types/*` package for a type-only import, and not for a value import", () => {
    const types = declaring("devDependencies", "@types/left-pad");
    expect(check({ "package.json": types, "src/a.ts": 'import type { T } from "left-pad";\n' }).ok).toBe(true);
    expect(check({ "package.json": types, "src/a.ts": 'import pad from "left-pad";\n' }).ok).toBe(false);
  });

  it("maps a scoped package to its `@types/scope__name`", () => {
    const types = declaring("devDependencies", "@types/s__n");
    expect(check({ "package.json": types, "src/a.ts": 'import type { T } from "@s/n";\n' }).ok).toBe(true);
  });

  it("reads every site in a `.d.ts` as type-only", () => {
    const types = declaring("devDependencies", "@types/left-pad");
    expect(check({ "package.json": types, "src/a.d.ts": 'import { T } from "left-pad";\n' }).ok).toBe(true);
  });

  it("names `@types/*` as a way out only when every site is type-only", () => {
    const typeOnly = check({ "package.json": manifest(), "src/a.ts": 'import type { T } from "@s/n";\n' });
    expect(typeOnly.findings.map((finding) => finding.detail)).toEqual([[`${DECLARE} — or declare \`@types/s__n\``]]);
    const mixed = check({ "package.json": manifest(), "src/a.ts": 'import type { T } from "left-pad";\nimport pad from "left-pad";\n' });
    expect(mixed.findings.map((finding) => finding.detail)).toEqual([[DECLARE, "also imported at: src/a.ts:2"]]);
  });

  it("reports only the value site where a declared `@types/*` satisfies the type-only one", () => {
    const types = declaring("devDependencies", "@types/left-pad");
    const result = check({ "package.json": types, "src/a.ts": 'import type { T } from "left-pad";\nimport pad from "left-pad";\n' });
    expect(result.findings).toEqual([{ level: "fail", message: undeclared("left-pad"), file: "src/a.ts", line: 2, detail: [DECLARE] }]);
  });

  it.each([
    ["in tsconfig.json", { "tsconfig.json": '{ "compilerOptions": { "paths": { "@app/*": ["./src/*"] } } }' }],
    [
      "through a relative extends",
      {
        "tsconfig.json": '{ "extends": "./config/tsconfig.base.json" }',
        "config/tsconfig.base.json": '{ "compilerOptions": { "paths": { "@app/*": ["../src/*"] } } }',
      },
    ],
    [
      "only in tsconfig.node.json",
      { "tsconfig.json": "{}", "tsconfig.node.json": '{ "compilerOptions": { "paths": { "@app/*": ["./src/*"] } } }' },
    ],
  ])("skips a `paths` alias declared %s", (_, tsconfigs) => {
    expect(check({ ...tsconfigs, "package.json": manifest(), "src/a.ts": 'import { x } from "@app/x";\n' }).ok).toBe(true);
  });

  it.each([
    [
      "an `extends` written without `.json`",
      {
        "tsconfig.json": '{ "extends": "./config/tsconfig.base" }',
        "config/tsconfig.base.json": '{ "compilerOptions": { "paths": { "@app/*": ["../src/*"] } } }',
      },
    ],
    [
      "the later base of an array `extends`",
      {
        "tsconfig.json": '{ "extends": ["./config/a.json", "./config/b.json"] }',
        "config/a.json": '{ "compilerOptions": { "paths": { "@other/*": ["../src/*"] } } }',
        "config/b.json": '{ "compilerOptions": { "paths": { "@app/*": ["../src/*"] } } }',
      },
    ],
    [
      "an earlier base of an array `extends` whose later base sets no `paths`",
      {
        "tsconfig.json": '{ "extends": ["./config/a.json", "./config/b.json"] }',
        "config/a.json": '{ "compilerOptions": { "paths": { "@app/*": ["../src/*"] } } }',
        "config/b.json": '{ "compilerOptions": {} }',
      },
    ],
  ])("skips a `paths` alias reached through %s, and still fails an unrelated import", (_, tsconfigs) => {
    const result = check({ ...tsconfigs, "package.json": manifest(), "src/a.ts": 'import "@app/x";\nimport "left-pad";\n' });
    expect(result.findings.map((finding) => [finding.message, finding.line])).toEqual([[undeclared("left-pad"), 2]]);
  });

  it("takes only the later base's `paths` from an array `extends`, so the earlier base's alias is reported", () => {
    const result = check({
      "tsconfig.json": '{ "extends": ["./config/a.json", "./config/b.json"] }',
      "config/a.json": '{ "compilerOptions": { "paths": { "@far/*": ["../src/*"] } } }',
      "config/b.json": '{ "compilerOptions": { "paths": { "@near/*": ["../src/*"] } } }',
      "package.json": manifest(),
      "src/a.ts": 'import "@near/x";\nimport "@far/x";\n',
    });
    expect(result.findings.map((finding) => finding.message)).toEqual([undeclared("@far/x")]);
  });

  it("stops at a base whose `paths` is empty, not reaching a grandparent's", () => {
    const result = check({
      "tsconfig.json": '{ "extends": "./config/a.json" }',
      "config/a.json": '{ "extends": "./b.json", "compilerOptions": { "paths": {} } }',
      "config/b.json": '{ "compilerOptions": { "paths": { "@app/*": ["../src/*"] } } }',
      "package.json": manifest(),
      "src/a.ts": 'import "@app/x";\n',
    });
    expect(result.findings.map((finding) => finding.message)).toEqual([undeclared("@app/x")]);
  });

  it("skips the aliases of every root tsconfig together", () => {
    const result = check({
      "tsconfig.json": '{ "compilerOptions": { "paths": { "@a/*": ["./src/*"] } } }',
      "tsconfig.node.json": '{ "compilerOptions": { "paths": { "@b/*": ["./src/*"] } } }',
      "package.json": manifest(),
      "src/a.ts": 'import "@a/x";\nimport "@b/x";\n',
    });
    expect(result.ok).toBe(true);
  });

  it("takes the nearest `paths` along an extends chain, not the parent's as well", () => {
    const result = check({
      "tsconfig.json": '{ "extends": "./config/base.json", "compilerOptions": { "paths": { "@near/*": ["./src/*"] } } }',
      "config/base.json": '{ "compilerOptions": { "paths": { "@far/*": ["../src/*"] } } }',
      "package.json": manifest(),
      "src/a.ts": 'import "@near/x";\nimport "@far/x";\n',
    });
    expect(result.findings.map((finding) => finding.message)).toEqual([undeclared("@far/x")]);
  });

  it("does not follow an `extends` naming a package", () => {
    const result = check({
      "tsconfig.json": '{ "extends": "@acme/tsconfig.json" }',
      "@acme/tsconfig.json": '{ "compilerOptions": { "paths": { "@app/*": ["./src/*"] } } }',
      "package.json": manifest(),
      "src/a.ts": 'import "@app/x";\n',
    });
    expect(result.findings.map((finding) => finding.message)).toEqual([undeclared("@app/x")]);
  });

  it("stops at an `extends` cycle and judges the imports", () => {
    const result = check({
      "tsconfig.json": '{ "extends": "./config/a.json" }',
      "config/a.json": '{ "extends": "../tsconfig.json" }',
      "package.json": manifest(),
      "src/a.ts": 'import "@app/x";\n',
    });
    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([["src/a.ts", undeclared("@app/x")]]);
  });

  it("fails at a tsconfig that does not parse", () => {
    const result = check({ "tsconfig.json": "{ nope", "package.json": manifest(), "src/a.ts": "export {};\n" });
    expect(result.ok).toBe(false);
    expect(result.findings[0]?.file).toBe("tsconfig.json");
  });

  it("reports no import written inside a comment or a string", () => {
    const source = '// import "left-pad";\nconst s = \'import "left-pad"\';\nexport { s };\n';
    expect(check({ "package.json": manifest(), "src/a.ts": source }).ok).toBe(true);
  });

  it("reports several sites of one package as one finding naming the rest", () => {
    const result = check({
      "package.json": manifest(),
      "src/a.ts": 'import pad from "left-pad";\n',
      "src/b.ts": '\n\nimport pad from "left-pad";\n',
    });
    expect(result.findings).toEqual([
      { level: "fail", message: undeclared("left-pad"), file: "src/a.ts", line: 1, detail: [DECLARE, "also imported at: src/b.ts:3"] },
    ]);
  });

  it("drops a subtree a `!` entry names", () => {
    const files = { "package.json": manifest(), "src/a.ts": "export {};\n", "src/gen/b.ts": 'import "left-pad";\n' };
    expect(check(files, ["src", "!src/gen"]).ok).toBe(true);
  });

  it("refuses a root with no package.json, at package.json", () => {
    const result = check({ "src/a.ts": "export {};\n" });
    expect(result.ok).toBe(false);
    expect(result.findings[0]?.file).toBe("package.json");
  });

  it.each([
    ["does not parse", "{ nope"],
    ["is not an object", '["valibot"]'],
  ])("refuses a package.json that %s, at package.json", (_, body) => {
    const result = check({ "package.json": body, "src/a.ts": "export {};\n" });
    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.file)).toEqual(["package.json"]);
  });

  it("refuses a `sources` entry that names nothing", () => {
    const result = check({ "package.json": manifest(), "src/a.ts": "export {};\n" }, ["src", "missing"]);
    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toContain("`missing`");
  });

  it("refuses to pass when no module was scanned", () => {
    const result = check({ "package.json": manifest(), "src/notes.md": "# notes\n" });
    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toContain("matched no module");
  });
});

describe("checkDeclaredImports — the imports map", () => {
  const SOURCE = { "src/a.ts": "export {};\n" };

  const withImports = (imports: unknown, fields: Record<string, unknown> = {}) => manifest({ ...fields, imports });

  function findingsOf(files: Record<string, string>): [string, string | undefined, number | undefined, readonly string[] | undefined][] {
    return check({ ...SOURCE, ...files }).findings.map((finding) => [finding.message, finding.file, finding.line, finding.detail]);
  }

  it("fails a bare target of an undeclared package, at its line in package.json", () => {
    const text = ["{", '  "name": "@acme/app",', '  "imports": {', '    "#db": "pg"', "  }", "}", ""].join("\n");
    const result = check({ ...SOURCE, "package.json": text });
    expect(result.ok).toBe(false);
    expect(result.findings).toEqual([{ level: "fail", message: undeclared("pg"), file: "package.json", line: 4, detail: [DECLARE] }]);
  });

  it("fails a subpath target nested in condition objects as its package", () => {
    const text = [
      "{",
      '  "name": "@acme/app",',
      '  "imports": {',
      '    "#db": {',
      '      "node": { "import": "pg/pool" },',
      '      "default": "./src/db.ts"',
      "    }",
      "  }",
      "}",
      "",
    ].join("\n");
    expect(findingsOf({ "package.json": text })).toEqual([[undeclared("pg"), "package.json", 5, [DECLARE]]]);
  });

  it("fails a bare target inside a fallback array", () => {
    const text = ["{", '  "name": "@acme/app",', '  "imports": {', '    "#pad": ["./src/pad.ts",', '      "left-pad"]', "  }", "}", ""].join("\n");
    expect(findingsOf({ "package.json": text })).toEqual([[undeclared("left-pad"), "package.json", 5, [DECLARE]]]);
  });

  it("fails a starred subpath target as its package", () => {
    const text = ["{", '  "name": "@acme/app",', '  "imports": {', '    "#vendor/*": "some-pkg/*"', "  }", "}", ""].join("\n");
    expect(findingsOf({ "package.json": text })).toEqual([[undeclared("some-pkg"), "package.json", 4, [DECLARE]]]);
  });

  it.each([
    ["a bare `*`", { "#all": "*" }],
    ["a starred scoped name", { "#scoped/*": "@acme/*" }],
  ])("judges no %s target", (_, imports) => {
    expect(findingsOf({ "package.json": withImports(imports) })).toEqual([]);
  });

  it.each([
    ["a declared package", withImports({ "#v": "valibot/sub" }, { dependencies: { valibot: "1.0.0" } })],
    ["the app's own name", withImports({ "#self": "@acme/app/sub" })],
    ["a relative file", withImports({ "#local": "./src/local.ts" })],
    ["a Node built-in", withImports({ "#fs": "node:fs" })],
    ["`bun`", withImports({ "#bun": "bun" })],
    ["`null`", withImports({ "#gone": null, "#cond": { browser: null, default: "./src/a.ts" } })],
  ])("passes a target naming %s", (_, text) => {
    expect(check({ ...SOURCE, "package.json": text })).toEqual({
      ok: true,
      findings: [],
      summary: "every package the 1 modules import is declared",
    });
  });

  it("does not let a declared `@types/*` package satisfy a target, which loads the package's value", () => {
    const text = withImports({ "#pad": "left-pad" }, { devDependencies: { "@types/left-pad": "1.0.0" } });
    expect(findingsOf({ "package.json": text }).map(([message, file]) => [message, file])).toEqual([[undeclared("left-pad"), "package.json"]]);
  });

  it("fails a target spelled like a `paths` alias, since `imports` resolves no tsconfig alias", () => {
    const files = {
      "tsconfig.json": '{ "compilerOptions": { "paths": { "@app/*": ["./src/*"] } } }',
      "package.json": withImports({ "#x": "@app/x" }),
    };
    expect(findingsOf(files).map(([message, file]) => [message, file])).toEqual([[undeclared("@app/x"), "package.json"]]);
  });

  it("reports a package both imported and targeted once, at the import, naming the target as a further site", () => {
    const text = ["{", '  "name": "@acme/app",', '  "imports": { "#pad": "left-pad" }', "}", ""].join("\n");
    const result = check({ "package.json": text, "src/a.ts": '\nimport pad from "left-pad";\n' });
    expect(result.findings).toEqual([
      { level: "fail", message: undeclared("left-pad"), file: "src/a.ts", line: 2, detail: [DECLARE, "also imported at: package.json:3"] },
    ]);
  });

  it.each([
    ["an array", ["left-pad"]],
    ["a string", "left-pad"],
    ["`null`", null],
  ])("refuses an `imports` that is %s, at package.json, before judging any import", (_, imports) => {
    const result = check({ "package.json": withImports(imports), "src/a.ts": 'import "zod";\n' });
    expect(result).toEqual({
      ok: false,
      findings: [{ level: "fail", message: "`imports` is not an object, so its targets cannot be judged", file: "package.json" }],
      summary: "",
    });
  });
});
