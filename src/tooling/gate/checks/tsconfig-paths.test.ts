import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { NO_PATH_ALIASES, pathAliasTargets, readTsconfigPaths } from "./tsconfig-paths";
import type { TsconfigPaths } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "forge-tsconfig-paths-");
  roots.push(root);
  return root;
}

const config = (value: unknown): string => JSON.stringify(value);

describe("readTsconfigPaths()", () => {
  const cases: { name: string; files: Record<string, string>; expected: (root: string) => TsconfigPaths }[] = [
    {
      name: "answers no aliases, based at the root, for a root with no tsconfig.json",
      files: { "src/a.ts": "" },
      expected: (root) => ({ root, paths: {}, pathsBase: root, baseUrl: null }),
    },
    {
      name: "reads JSONC: a line comment, a block comment and trailing commas",
      files: {
        "tsconfig.json": [
          "{",
          "  // the aliases",
          '  "compilerOptions": {',
          '    /* one wildcard */ "paths": { "~tooling/*": ["./src/tooling/*",], },',
          "  },",
          "}",
        ].join("\n"),
      },
      expected: (root) => ({ root, paths: { "~tooling/*": ["./src/tooling/*"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "inherits a parent's paths, resolving its targets against the parent's directory",
      files: {
        "tsconfig.json": config({ extends: "./config/base.json" }),
        "config/base.json": config({ compilerOptions: { paths: { "@a/*": ["./lib/*"] } } }),
      },
      expected: (root) => ({ root, paths: { "@a/*": ["./lib/*"] }, pathsBase: join(root, "config"), baseUrl: null }),
    },
    {
      name: "replaces a parent's paths whole with the child's, keeping none of the parent's keys",
      files: {
        "tsconfig.json": config({ extends: "./config/base.json", compilerOptions: { paths: { "@b/*": ["./b/*"] } } }),
        "config/base.json": config({ compilerOptions: { paths: { "@a/*": ["./lib/*"], "@b/*": ["./old/*"] } } }),
      },
      expected: (root) => ({ root, paths: { "@b/*": ["./b/*"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "lets the later parent of an extends array win",
      files: {
        "tsconfig.json": config({ extends: ["./one.json", "./two.json"] }),
        "one.json": config({ compilerOptions: { paths: { "@one/*": ["./one/*"] } } }),
        "two.json": config({ compilerOptions: { paths: { "@two/*": ["./two/*"] } } }),
      },
      expected: (root) => ({ root, paths: { "@two/*": ["./two/*"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "inherits a parent's baseUrl, resolved against the parent's directory, as the base the child's paths resolve against",
      files: {
        "tsconfig.json": config({ extends: "./config/base.json", compilerOptions: { paths: { "@a/*": ["./a/*"] } } }),
        "config/base.json": config({ compilerOptions: { baseUrl: "../lib" } }),
      },
      expected: (root) => ({ root, paths: { "@a/*": ["./a/*"] }, pathsBase: join(root, "lib"), baseUrl: join(root, "lib") }),
    },
    {
      name: "resolves a `${configDir}` target against the root's directory, and leaves another spelling as written",
      files: { "tsconfig.json": config({ compilerOptions: { paths: { "@a/*": ["${configDir}/a/*", "${CONFIGDIR}/b/*", "./c/*"] } } }) },
      expected: (root) => ({ root, paths: { "@a/*": [join(root, "a/*"), "${CONFIGDIR}/b/*", "./c/*"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "resolves a parent's `${configDir}` target against the root's directory, not the parent's",
      files: {
        "tsconfig.json": config({ extends: "./config/base.json" }),
        "config/base.json": config({ compilerOptions: { paths: { "@a/*": ["${configDir}/a/*"] } } }),
      },
      expected: (root) => ({ root, paths: { "@a/*": [join(root, "a/*")] }, pathsBase: join(root, "config"), baseUrl: null }),
    },
    {
      name: "resolves a `${configDir}` baseUrl against the root's directory",
      files: { "tsconfig.json": config({ compilerOptions: { baseUrl: "${configDir}/src" } }) },
      expected: (root) => ({ root, paths: {}, pathsBase: join(root, "src"), baseUrl: join(root, "src") }),
    },
    {
      name: "resolves a parent's `${configDir}` baseUrl against the root's directory, not the parent's",
      files: {
        "tsconfig.json": config({ extends: "./config/base.json" }),
        "config/base.json": config({ compilerOptions: { baseUrl: "${configDir}/src" } }),
      },
      expected: (root) => ({ root, paths: {}, pathsBase: join(root, "src"), baseUrl: join(root, "src") }),
    },
    {
      name: "terminates on an extends cycle, keeping what the configs on it declare",
      files: {
        "tsconfig.json": config({ extends: "./a.json" }),
        "a.json": config({ extends: "./tsconfig.json", compilerOptions: { paths: { "@a": ["./a.ts"] } } }),
      },
      expected: (root) => ({ root, paths: { "@a": ["./a.ts"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "reads a diamond's shared base through both arms",
      files: {
        "tsconfig.json": config({ extends: ["./x.json", "./y.json"] }),
        "x.json": config({ extends: "./base.json" }),
        "y.json": config({ extends: "./base.json" }),
        "base.json": config({ compilerOptions: { paths: { "@base/*": ["./base/*"] } } }),
      },
      expected: (root) => ({ root, paths: { "@base/*": ["./base/*"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "does not follow a package extends",
      files: { "tsconfig.json": config({ extends: "@tsconfig/strictest" }) },
      expected: (root) => ({ root, paths: {}, pathsBase: root, baseUrl: null }),
    },
    {
      name: "ignores a paths that is not an object",
      files: { "tsconfig.json": config({ compilerOptions: { paths: "x" } }) },
      expected: (root) => ({ root, paths: {}, pathsBase: root, baseUrl: null }),
    },
    {
      name: "drops a key whose targets are not an array, and every target that is not a string",
      files: { "tsconfig.json": config({ compilerOptions: { paths: { "@a": "x", "@b": ["./b", 3] } } }) },
      expected: (root) => ({ root, paths: { "@b": ["./b"] }, pathsBase: root, baseUrl: null }),
    },
    {
      name: "ignores a baseUrl that is not a string",
      files: { "tsconfig.json": config({ compilerOptions: { baseUrl: 5 } }) },
      expected: (root) => ({ root, paths: {}, pathsBase: root, baseUrl: null }),
    },
    {
      name: "reads a tsconfig.json that is a JSON array as declaring nothing",
      files: { "tsconfig.json": "[]" },
      expected: (root) => ({ root, paths: {}, pathsBase: root, baseUrl: null }),
    },
  ];

  for (const { name, files, expected } of cases) {
    it(name, () => {
      const root = fixtureRoot(files);
      expect(readTsconfigPaths(root)).toEqual({ ok: true, data: expected(root) });
    });
  }

  const malformed: { name: string; files: Record<string, string>; prefix: string }[] = [
    {
      name: "a root tsconfig.json",
      files: { "tsconfig.json": '{ "compilerOptions": ' },
      prefix: "`tsconfig.json` does not parse as JSONC, so the aliases its `paths` declares cannot be judged — ",
    },
    {
      name: "a parent it extends, named by its own path",
      files: { "tsconfig.json": config({ extends: "./config/base.json" }), "config/base.json": "{," },
      prefix: "`config/base.json` does not parse as JSONC, so the aliases its `paths` declares cannot be judged — ",
    },
  ];

  for (const { name, files, prefix } of malformed) {
    it(`refuses ${name} that does not parse, naming the file, with the parser's reason after the dash`, () => {
      const result = readTsconfigPaths(fixtureRoot(files));
      const error = result.ok ? "" : result.error;
      expect([result.ok, error.slice(0, prefix.length), error.length > prefix.length]).toEqual([false, prefix, true]);
    });
  }
});

describe("pathAliasTargets()", () => {
  const root = fixtureRoot({
    "src/tooling/cli/mod.ts": "",
    "src/lib/x.ts": "",
    "src/app/secrets.fixtures.ts": "",
    "a/x.ts": "",
    "a/tooling/x.ts": "",
    "t/x.ts": "",
    "exact.ts": "",
    "fx/keys.ts": "",
    "config/a.ts": "",
    "src/pkg/index.ts": "",
    "src/ui/button.tsx": "",
    "src/legacy/shim.js": "",
  });
  const aliases = (paths: TsconfigPaths["paths"], baseUrl: string | null = null): TsconfigPaths => ({ root, paths, pathsBase: root, baseUrl });

  const cases: { name: string; aliases: TsconfigPaths; specifier: string; expected: string[] }[] = [
    {
      name: "an exact key maps to its file",
      aliases: aliases({ "@fx": ["./src/app/secrets.fixtures.ts"] }),
      specifier: "@fx",
      expected: ["src/app/secrets.fixtures.ts"],
    },
    {
      name: "a wildcard key substitutes the match and resolves the module's extension",
      aliases: aliases({ "~tooling/*": ["./src/tooling/*"] }),
      specifier: "~tooling/cli/mod",
      expected: ["src/tooling/cli/mod.ts"],
    },
    {
      name: "a target repeated in the list is reported once",
      aliases: aliases({ "@lib/*": ["./src/lib/*", "./src/tooling/*", "./src/lib/*"] }),
      specifier: "@lib/x",
      expected: ["src/lib/x.ts"],
    },
    {
      name: "a later target of the list is tried when an earlier one names no module",
      aliases: aliases({ "@lib/*": ["./src/lib/*", "./src/tooling/*", "./src/lib/*"] }),
      specifier: "@lib/cli/mod",
      expected: ["src/tooling/cli/mod.ts"],
    },
    {
      name: "every target that exists is reported, in the order written",
      aliases: aliases({ "@both/*": ["./t/*", "./a/*"] }),
      specifier: "@both/x",
      expected: ["t/x.ts", "a/x.ts"],
    },
    {
      name: "the longest matching prefix wins over a shorter one that also reaches a module",
      aliases: aliases({ "@app/*": ["./a/*"], "@app/tooling/*": ["./t/*"] }),
      specifier: "@app/tooling/x",
      expected: ["t/x.ts"],
    },
    {
      name: "an exact key beats a pattern that also matches",
      aliases: aliases({ "@app/*": ["./a/*"], "@app/x": ["./exact"] }),
      specifier: "@app/x",
      expected: ["exact.ts"],
    },
    {
      name: "a suffix pattern matches between its prefix and suffix",
      aliases: aliases({ "*.fx": ["./fx/*.ts"] }),
      specifier: "keys.fx",
      expected: ["fx/keys.ts"],
    },
    {
      name: "of two patterns with equal prefixes, the first in key order wins",
      aliases: aliases({ "*.fx": ["./fx/*.ts"], "*": ["./src/*"] }),
      specifier: "keys.fx",
      expected: ["fx/keys.ts"],
    },
    {
      name: "of two patterns with equal prefixes, the first in key order wins even when it reaches nothing",
      aliases: aliases({ "*": ["./src/*"], "*.fx": ["./fx/*.ts"] }),
      specifier: "keys.fx",
      expected: [],
    },
    { name: "a key with two wildcards is ignored", aliases: aliases({ "a/*/*": ["./a/*"] }), specifier: "a/b/c", expected: [] },
    {
      name: "a bare `*` key maps any specifier into its target",
      aliases: aliases({ "*": ["./src/*"] }),
      specifier: "tooling/cli/mod",
      expected: ["src/tooling/cli/mod.ts"],
    },
    {
      name: "a bare `*` key maps a package name to nothing when no module exists there",
      aliases: aliases({ "*": ["./src/*"] }),
      specifier: "valibot",
      expected: [],
    },
    {
      name: "a directory target resolves through its index module",
      aliases: aliases({ "@pkg": ["./src/pkg"] }),
      specifier: "@pkg",
      expected: ["src/pkg/index.ts"],
    },
    {
      name: "a `.js`-suffixed wildcard target maps to the TypeScript source it names, as the bundler resolves it",
      aliases: aliases({ "~tooling/*": ["./src/tooling/*"] }),
      specifier: "~tooling/cli/mod.js",
      expected: ["src/tooling/cli/mod.ts"],
    },
    {
      name: "a `.jsx`-suffixed wildcard target maps to the `.tsx` source it names",
      aliases: aliases({ "~ui/*": ["./src/ui/*"] }),
      specifier: "~ui/button.jsx",
      expected: ["src/ui/button.tsx"],
    },
    {
      name: "a `.js`-suffixed target that exists as a `.js` file maps to that file",
      aliases: aliases({ "~legacy/*": ["./src/legacy/*"] }),
      specifier: "~legacy/shim.js",
      expected: ["src/legacy/shim.js"],
    },
    {
      name: "a `.js`-suffixed target with no source behind it maps to nothing",
      aliases: aliases({ "~tooling/*": ["./src/tooling/*"] }),
      specifier: "~tooling/cli/gone.js",
      expected: [],
    },
    { name: "a target naming no module maps to nothing", aliases: aliases({ "@gone/*": ["./src/gone/*"] }), specifier: "@gone/x", expected: [] },
    {
      name: "baseUrl alone resolves a bare specifier under it",
      aliases: aliases({}, join(root, "src")),
      specifier: "tooling/cli/mod",
      expected: ["src/tooling/cli/mod.ts"],
    },
    {
      name: "baseUrl alone maps a package name to nothing when no module exists there",
      aliases: aliases({}, join(root, "src")),
      specifier: "crypto",
      expected: [],
    },
    {
      name: "a matched key and baseUrl together give both, the key's targets first",
      aliases: aliases({ x: ["./a/x"] }, join(root, "t")),
      specifier: "x",
      expected: ["a/x.ts", "t/x.ts"],
    },
    {
      name: "a `./` specifier is never an alias, even where `*` would reach a module",
      aliases: aliases({ "*": ["./a/*"] }, join(root, "t", "sub")),
      specifier: "./x",
      expected: [],
    },
    {
      name: "a `../` specifier is never an alias, even where baseUrl would reach a module",
      aliases: aliases({ "*": ["./a/*"] }, join(root, "t", "sub")),
      specifier: "../x",
      expected: [],
    },
    {
      name: "a rooted specifier is never an alias, even where `*` would reach a module",
      aliases: aliases({ "*": ["./a/*"] }, join(root, "t", "sub")),
      specifier: "/x",
      expected: [],
    },
    {
      name: "targets resolve against pathsBase, not the root",
      aliases: { root, paths: { "@a": ["./a.ts"] }, pathsBase: join(root, "config"), baseUrl: null },
      specifier: "@a",
      expected: ["config/a.ts"],
    },
  ];

  for (const { name, aliases: given, specifier, expected } of cases) {
    it(`${name}: \`${specifier}\``, () => {
      expect(pathAliasTargets(given, specifier)).toEqual(expected);
    });
  }

  it("maps every specifier to nothing under NO_PATH_ALIASES, even one naming a module under the working directory", () => {
    expect(["src/tooling/cli/mod", "@fx", "valibot"].map((specifier) => pathAliasTargets(NO_PATH_ALIASES, specifier))).toEqual([[], [], []]);
  });
});
