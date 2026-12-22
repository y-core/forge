import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { SURFACE_SPECS } from "../../../config/exemptions";
import { stripJsonc } from "../cli/jsonc";
import { OXLINT_BASE, TSCONFIG_BASE } from "../gate/checks/config-files";

const root = resolve(import.meta.dir, "../../..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as { name: string; exports: Record<string, unknown> };
const read = (file: string) => JSON.parse(stripJsonc(readFileSync(join(import.meta.dir, file), "utf-8")));

describe("the exported config bases", () => {
  it("are reached by the node_modules paths validate-config-files demands", () => {
    // Both by path: the linter never consults `exports`, and Bun's runtime transpiler ignores a package `extends`.
    for (const base of [OXLINT_BASE, TSCONFIG_BASE]) {
      expect(base.startsWith(`./node_modules/${pkg.name}/`)).toBe(true);
      expect(existsSync(join(root, base.replace(`./node_modules/${pkg.name}/`, "")))).toBe(true);
    }
  });

  it("export all three through the package's exports map", () => {
    for (const base of ["oxlint.base.json", "oxfmt.base.json", "tsconfig.app.json"]) {
      expect(Object.values(pkg.exports)).toContain(`./src/tooling/config/${base}`);
    }
  });

  it("name the lint plugin's TypeScript source beside the base", () => {
    // The linter resolves `jsPlugins` against the base file, and `bun lint` strips types under `node_modules`.
    const { jsPlugins } = read("oxlint.base.json") as { jsPlugins: string[] };
    expect(jsPlugins).toEqual(["../lint/plugin.ts"]);
    expect(existsSync(resolve(import.meta.dir, "../lint/plugin.ts"))).toBe(true);
  });

  it("leave the lint ignore list to each repository", () => {
    // The linter does not inherit `ignorePatterns` through `extends`, so one here would be inert.
    expect(read("oxlint.base.json")).not.toHaveProperty("ignorePatterns");
  });

  it("carry every compiler flag CONFIG_BASELINE §1 requires beyond strict", () => {
    const { compilerOptions } = read("tsconfig.app.json") as { compilerOptions: Record<string, unknown> };
    expect(compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      noImplicitOverride: true,
      noImplicitReturns: true,
      noFallthroughCasesInSwitch: true,
      allowUnreachableCode: false,
      erasableSyntaxOnly: true,
    });
  });

  it("keep a hoisted @types/node out of a program that imports wrangler", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-type-roots-"));
    try {
      symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(import.meta.dir, "tsconfig.app.json"), include: ["harness.ts"] }));
      writeFileSync(join(dir, "harness.ts"), 'import type { TestHarness } from "wrangler";\nexport type Harness = TestHarness;\n');
      const run = spawnSync("bun", ["check", "--no-script", "--no-pretty", "--listFiles", "-p", "tsconfig.json"], { cwd: dir, encoding: "utf8" });
      const files = run.stdout.split("\n");
      expect(files.some((file) => file.includes("/wrangler/wrangler-dist/cli.d.ts"))).toBe(true);
      expect(files.filter((file) => file.includes("/@types/node/"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answer a dependency's node type reference with a stub that declares nothing", () => {
    const stub = readFileSync(resolve(import.meta.dir, "types/node/index.d.ts"), "utf-8");
    expect(stub.replace(/^\/\/.*$/gm, "").trim()).toBe("export {};");
  });

  it("leave `paths` and `include` to the repository", () => {
    // `paths` resolves against the file that declares it, which for a base is inside `node_modules`.
    const tsconfig = read("tsconfig.app.json") as { compilerOptions: Record<string, unknown> };
    expect(tsconfig).not.toHaveProperty("include");
    expect(tsconfig.compilerOptions).not.toHaveProperty("paths");
  });
});

describe("the shipped lint base against the design register", () => {
  const FORGE_LOCAL = new Map([
    ["forge/a11y-state-attrs-source", "reads forge's own `STATE_ATTRS` contract, which only forge's components register"],
  ]);
  // Read as text: the register is published through warden, which the packaging row does not walk, so an import from here reads as test-only.
  const register = readFileSync(join(root, "src/ui/design/rules.ts"), "utf-8");
  const registered = [...new Set([...register.matchAll(/\{ kind: "lint", key: "([^"]+)" \}/g)].map((match) => match[1] ?? ""))].sort();
  const base = read("oxlint.base.json") as { rules: Record<string, unknown> };
  const enabled = Object.entries(base.rules)
    .filter(([key, level]) => key.startsWith("forge/") && level !== "off")
    .map(([key]) => key);

  it("reads the register's lint detectors", () => {
    expect(registered).toContain("forge/interaction-filter-group-required");
  });

  it("enables, for every file, each lint the register names as a rule's detector, save a reasoned forge-local one", () => {
    expect(registered.filter((key) => !enabled.includes(key) && !FORGE_LOCAL.has(key))).toEqual([]);
  });

  it("holds the forge-local list to lints the register still names and the base still leaves off", () => {
    expect([...FORGE_LOCAL.keys()].filter((key) => !registered.includes(key) || enabled.includes(key))).toEqual([]);
  });
});

describe("the shipped lint base's Worker-globals ban", () => {
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-base-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, "node_modules/@y-core"), { recursive: true });
  symlinkSync(root, join(app, `node_modules/${pkg.name}`));
  const files: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify({ extends: [OXLINT_BASE] }),
    "src/worker.ts": 'export const mode = process.env["MODE"];\n',
    "src/node.ts": 'import process from "node:process";\n\nexport const mode = process.env["MODE"];\n',
    "config/build.ts": 'export const mode = process.env["MODE"];\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  }

  it("refuses a global `process` and an imported `node:process` in Worker source, and leaves `config/` alone", () => {
    // The base's override globs resolve against the app that extends it, not against `node_modules`.
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", "src", "config"], {
      cwd: app,
      encoding: "utf8",
    });
    const flaggedBy = (rule: string) =>
      run.stdout
        .split("\n")
        .filter((line) => line.includes(`eslint(${rule})`))
        .map((line) => line.slice(0, line.indexOf(":")));
    expect(flaggedBy("no-restricted-globals")).toEqual(["src/worker.ts"]);
    expect(flaggedBy("no-restricted-imports")).toEqual(["src/node.ts"]);
    expect(run.status).toBe(1);
  });
});

describe("the shipped lint base's directive spelling", () => {
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-base-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, "node_modules/@y-core"), { recursive: true });
  symlinkSync(root, join(app, `node_modules/${pkg.name}`));
  writeFileSync(join(app, ".oxlintrc.json"), JSON.stringify({ extends: [OXLINT_BASE] }));
  mkdirSync(join(app, "src"));
  writeFileSync(join(app, "src/legacy.ts"), "export function legacy(): void {\n  // oxlint-disable-next-line\n  debugger;\n}\n");
  const lint = (...flags: string[]) =>
    spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", ...flags, "src"], { cwd: app, encoding: "utf8" }).stdout;

  it("reports a rule-less `oxlint-` directive that `bun lint` honors but hands no plugin, and only through `directive-eslint-spelling`", () => {
    expect(lint()).toContain("src/legacy.ts:2:3: [forge-lint-directive-eslint-spelling]");
    expect(lint("--rule", "forge/directive-eslint-spelling: off")).not.toContain("src/legacy.ts:2:");
  });
});

describe("the shipped lint base, installed as a real copy under `node_modules`", () => {
  // A symlinked forge resolves to its real path outside `node_modules`, so only a copy proves `bun lint` strips the plugin's types there.
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-copy-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  const installed = join(app, `node_modules/${pkg.name}`);
  for (const dir of ["src/tooling/lint", "src/tooling/config"]) cpSync(join(root, dir), join(installed, dir), { recursive: true });
  cpSync(join(root, "package.json"), join(installed, "package.json"));
  writeFileSync(join(app, ".oxlintrc.json"), JSON.stringify({ extends: [OXLINT_BASE] }));
  mkdirSync(join(app, "src"));
  writeFileSync(join(app, "src/blanket.ts"), "export function blanket(): void {\n  // eslint-disable-next-line\n  debugger;\n}\n");

  it("loads the plugin's TypeScript source from there and reports a forge rule", () => {
    expect(lstatSync(installed, { throwIfNoEntry: false })?.isSymbolicLink()).toBe(false);
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", "src"], { cwd: app, encoding: "utf8" });
    expect(run.stdout).toContain("src/blanket.ts:2:3: [forge-suppression-names-rule]");
  });
});

describe("the shipped lint base's Worker-globals ban, by global and by file", () => {
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-globals-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, "node_modules/@y-core"), { recursive: true });
  symlinkSync(root, join(app, `node_modules/${pkg.name}`));
  const files: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify({ extends: [OXLINT_BASE] }),
    "src/bun.ts": 'export const mode = Bun.env["MODE"];\n',
    "src/buffer.ts": 'export const encoded = Buffer.from("a").toString("base64");\n',
    "src/global-object.ts": 'export const mode = globalThis.process.env["MODE"];\n',
    "src/env.test.ts": 'export const mode = process.env["MODE"];\n',
    "src/file.test.ts": 'export const read = Bun.file("a.txt");\n',
    "src/imported.test.ts": 'import { file } from "bun";\n\nexport const read = file("a.txt");\n',
    "src/node.test.ts": 'import process from "node:process";\n\nexport const mode = process.env["MODE"];\n',
    "tests/node.workerd.ts": 'import { Buffer } from "node:buffer";\n\nexport const encoded = Buffer.from("a").toString("base64");\n',
    "tests/page.workerd.ts": 'export const mode = process.env["MODE"];\n',
    "scripts/release.ts": 'export const read = Bun.file("a.txt");\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  }

  it("refuses `Bun`, `Buffer` and `globalThis.process` in Worker source, only `Bun` in a spec, and none in tests/ or scripts/, where a node import passes too", () => {
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", "src", "tests", "scripts"], {
      cwd: app,
      encoding: "utf8",
    });
    const flagged = run.stdout
      .split("\n")
      .filter((line) => line.includes("eslint(no-restricted-globals)"))
      .map((line) => line.slice(0, line.indexOf(":")))
      .sort();
    expect(flagged).toEqual(["src/buffer.ts", "src/bun.ts", "src/file.test.ts", "src/global-object.ts"]);
    expect(run.stdout).not.toContain("eslint(no-restricted-imports)");
  });
});

describe("the shipped lint base's facade ban on the packages forge wraps", () => {
  const wrapped = ["@remix-run/headers", "@remix-run/fetch-router", "@remix-run/route-pattern/href", "@remix-run/session"];
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-facade-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, "node_modules/@y-core"), { recursive: true });
  symlinkSync(root, join(app, `node_modules/${pkg.name}`));
  const importsAll = wrapped.map((specifier) => `import "${specifier}";\n`).join("");
  const files: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify({ extends: [OXLINT_BASE] }),
    "src/worker.ts": importsAll,
    "src/controllers/home.ts": importsAll,
    "src/services/user.ts": importsAll,
    "src/views/page.ts": importsAll,
    "src/worker.test.ts": importsAll,
    "config/build.ts": importsAll,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  }

  it("refuses each wrapped package in Worker source, every layer, a spec and build-time code", () => {
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "json", "-c", ".oxlintrc.json", "src", "config"], {
      cwd: app,
      encoding: "utf8",
    });
    const { diagnostics } = JSON.parse(run.stdout) as { diagnostics: { filename: string; help?: string }[] };
    const flagged = diagnostics.filter(({ help }) => help?.startsWith("[apps-code-review-facade-breach]")).map(({ filename }) => filename);
    for (const path of Object.keys(files).filter((file) => file !== ".oxlintrc.json")) {
      expect(flagged.filter((file) => file === path)).toHaveLength(wrapped.length);
    }
    expect(flagged).toHaveLength(diagnostics.length);
  });
});

describe("forge's own Worker-source ban", () => {
  type Ban = { name: string };
  type Rules = { "eslint/no-restricted-globals": [string, { globals: Ban[] }]; "eslint/no-restricted-imports": [string, { paths: Ban[] }] };
  const names = (rules: Rules) => ({
    globals: rules["eslint/no-restricted-globals"][1].globals.map((ban) => ban.name),
    imports: rules["eslint/no-restricted-imports"][1].paths.map((ban) => ban.name),
  });

  const base = read("oxlint.base.json") as { rules: Rules };
  const own = JSON.parse(stripJsonc(readFileSync(join(root, ".oxlintrc.json"), "utf-8"))) as {
    overrides: { files: string[]; rules: Partial<Rules> }[];
  };

  it("names the globals and node modules the shipped base does, in its `src/**` override", () => {
    const worker = own.overrides.find((override) => override.files.length === 1 && override.files[0] === "src/**");
    expect(worker).toBeDefined();
    expect(names((worker?.rules ?? base.rules) as Rules)).toEqual(names(base.rules));
    expect(names(base.rules).imports).toEqual(["node:process", "process", "node:buffer", "buffer"]);
  });

  // The linter replaces a rule's options wholesale per override, so every Worker-source override that sets the rule restates the ban.
  const liftsBan = (files: string[]) =>
    files.includes("src/tooling/**") || files.every((glob) => glob.startsWith("src/tooling/") || /\.(?:test|browser)\.tsx?$/.test(glob));
  const restating = own.overrides.filter(
    (override) =>
      override.rules["eslint/no-restricted-imports"] !== undefined &&
      override.files.every((glob) => glob.startsWith("src/")) &&
      !liftsBan(override.files),
  );

  it("restates the ban in at least the four Worker-source overrides known to set the rule", () => {
    expect(restating.length).toBeGreaterThanOrEqual(4);
  });

  it.each(restating.map((override) => [override.files.join(", "), override] as const))(
    "names the node modules the shipped base does, in its `%s` override",
    (_files, override) => {
      const imports = override.rules["eslint/no-restricted-imports"]?.[1].paths?.map((ban) => ban.name);
      expect(imports).toEqual(names(base.rules).imports);
    },
  );
});

describe("forge's own ban on Node and Bun modules in Worker source", () => {
  const BANS = new Set(["eslint/no-restricted-imports", "import/no-nodejs-modules"]);
  const own = JSON.parse(stripJsonc(readFileSync(join(root, ".oxlintrc.json"), "utf-8"))) as {
    plugins: string[];
    overrides: { files: string[]; rules: Record<string, unknown> }[];
  };
  const overrides = own.overrides
    .map((override) => ({ files: override.files, rules: Object.fromEntries(Object.entries(override.rules).filter(([rule]) => BANS.has(rule))) }))
    .filter((override) => Object.keys(override.rules).length > 0);
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-node-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  const NODE_AND_BUN =
    'import { readFileSync } from "node:fs";\nimport { join } from "path";\nimport { file } from "bun";\n\nexport const used = [readFileSync, join, file];\n';
  const files: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify({ plugins: own.plugins, overrides }),
    "src/storage/kv/store.ts": NODE_AND_BUN,
    "src/auth/web/page.ts": NODE_AND_BUN,
    "src/storage/kv/store.test.ts": NODE_AND_BUN,
    "src/storage/kv/store.fixture.ts": NODE_AND_BUN,
    "src/ui/assets/build/cursors.ts": NODE_AND_BUN,
    "src/testing/snapshot.ts": NODE_AND_BUN,
    "src/tooling/cli/proc.ts": NODE_AND_BUN,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  }

  it("refuses a node module, bare or `node:`, and `bun` in Worker source; a fixture or build module may import node, and only a spec or tooling `bun`", () => {
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", "src"], { cwd: app, encoding: "utf8" });
    const flagged = run.stdout
      .split("\n")
      .filter((line) => line.includes("no-nodejs-modules") || line.includes("'bun' import is restricted"))
      .map((line) => line.split(":").slice(0, 2).join(":"))
      .sort();

    expect(flagged).toEqual([
      "src/auth/web/page.ts:1",
      "src/auth/web/page.ts:2",
      "src/auth/web/page.ts:3",
      "src/storage/kv/store.fixture.ts:3",
      "src/storage/kv/store.ts:1",
      "src/storage/kv/store.ts:2",
      "src/storage/kv/store.ts:3",
      "src/testing/snapshot.ts:3",
      "src/ui/assets/build/cursors.ts:3",
    ]);
  });
});

describe("forge's own sibling-barrel ban", () => {
  const own = JSON.parse(stripJsonc(readFileSync(join(root, ".oxlintrc.json"), "utf-8"))) as {
    plugins: string[];
    rules: Record<string, unknown>;
    overrides: { files: string[]; rules: Record<string, unknown> }[];
  };
  const RULE = "eslint/no-restricted-imports";
  const overrides = own.overrides
    .filter((override) => override.rules[RULE] !== undefined)
    .map((override) => ({ files: override.files, rules: { [RULE]: override.rules[RULE] } }));
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-barrel-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  const importing = (specifier: string) => `import * as barrel from "${specifier}";\n\nexport const used = barrel;\n`;
  const files: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify({ plugins: own.plugins, rules: { [RULE]: own.rules[RULE] }, overrides }),
    "src/arity.test.ts": importing("./ui/core/mod"),
    "src/ui/gallery.test.tsx": importing("./core/mod"),
    "src/ui/conformance.test.tsx": importing("./core/mod"),
    "src/ui/design/catalog.test.ts": importing("../core/mod"),
    "src/ui/core/button.ts": importing("../../http/mod"),
    "src/http/mod.test.ts": importing("./mod"),
    "src/auth/form.ts": importing("../validation/mod"),
    "src/auth/nested.ts": importing("./crypto/primitives/mod"),
    "warden/src/check.ts": importing("./rules/mod"),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  }

  it("refuses a barrel reached down from a parent directory as it refuses one reached up, and leaves a file's own barrel and the validation facade alone", () => {
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", "src", "warden"], {
      cwd: app,
      encoding: "utf8",
    });
    const flagged = run.stdout
      .split("\n")
      .filter((line) => line.includes("import is restricted"))
      .map((line) => line.split(":").slice(0, 2).join(":"))
      .sort();

    expect(flagged).toEqual([
      "src/arity.test.ts:1",
      "src/auth/nested.ts:1",
      "src/ui/core/button.ts:1",
      "src/ui/gallery.test.tsx:1",
      "warden/src/check.ts:1",
    ]);
  });

  it("exempts exactly the whole-surface specs `SURFACE_SPECS` names, and nothing else", () => {
    const exempting = own.overrides.filter(
      (override) => override.rules[RULE] !== undefined && !JSON.stringify(override.rules[RULE]).includes("sibling-barrel"),
    );
    const surfaceFiles = exempting.filter((override) => override.files.every((file) => SURFACE_SPECS.has(file)));

    expect(surfaceFiles.map((override) => [...override.files].sort())).toEqual([[...SURFACE_SPECS.keys()].sort()]);
  });
});

describe("the shipped lint base's row-removal rule", () => {
  const base = read("oxlint.base.json") as { overrides: { files: string[]; rules: Record<string, unknown> }[] };
  const overrides = base.overrides.filter((override) => "forge/sql-delete-authorized" in override.rules);
  const app = mkdtempSync(join(tmpdir(), "forge-oxlint-delete-"));
  afterAll(() => rmSync(app, { recursive: true, force: true }));
  const DELETES = "declare const sql: (parts: TemplateStringsArray) => unknown;\nexport const removed = sql`DELETE FROM t`;\n";
  const files: Record<string, string> = {
    ".oxlintrc.json": JSON.stringify({ jsPlugins: [resolve(import.meta.dir, "../lint/plugin.ts")], overrides }),
    "src/store.ts": DELETES,
    "src/page.tsx": DELETES,
    "src/store.test.ts": DELETES,
    "src/page.test.tsx": DELETES,
    "src/store.fixture.ts": DELETES,
    "src/page.browser.ts": DELETES,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), text);
  }

  it("judges the app's runtime source, `.tsx` included, and no test, browser spec or fixture", () => {
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "unix", "-c", ".oxlintrc.json", "src"], { cwd: app, encoding: "utf8" });
    const flagged = run.stdout
      .split("\n")
      .filter((line) => line.includes("sql-delete-authorized"))
      .map((line) => line.split(":")[0])
      .sort();

    expect(flagged).toEqual(["src/page.tsx", "src/store.ts"]);
  });
});

describe("the shipped lint base's layer rules, over the workers-consumer app", () => {
  const app = join(root, "tests/fixtures/workers-consumer/app");

  it("refuses the planted controller→controller import and nothing else in the app", () => {
    const run = spawnSync("bun", ["lint", "--no-script", "--format", "json", "-c", ".oxlintrc.json", "src"], { cwd: app, encoding: "utf-8" });
    const { diagnostics } = JSON.parse(run.stdout) as { diagnostics: { filename: string; help?: string; labels: { span: { line: number } }[] }[] };

    expect(diagnostics.map(({ filename, labels, help }) => [filename, labels[0]?.span.line, help?.split(" ")[0]])).toEqual([
      ["src/controllers/home.ts", 3, "[app-architecture-controller-imports-controller]"],
    ]);
  });

  // Each layer override replaces the rule's options wholesale, so it restates the base's bans beside its own pattern.
  const base = read("oxlint.base.json") as {
    rules: Record<string, [string, { paths: unknown[]; patterns: unknown[] }]>;
    overrides: { files: string[]; rules: Record<string, [string, { paths: unknown[]; patterns: unknown[] }] | undefined> }[];
  };
  const own = base.rules["eslint/no-restricted-imports"]?.[1];
  const layers = base.overrides.filter((override) => ["src/controllers/**", "src/services/**", "src/views/**"].includes(override.files[0] ?? ""));

  it.each(layers.map((override) => [override.files[0], override] as const))(
    "restates the base's import bans in its `%s` override",
    (_files, override) => {
      const options = override.rules["eslint/no-restricted-imports"]?.[1];
      expect(options?.paths).toEqual(own?.paths ?? []);
      expect(options?.patterns.slice(0, -1)).toEqual(own?.patterns ?? []);
    },
  );

  it("declares all three layer overrides", () => {
    expect(layers).toHaveLength(3);
  });
});
