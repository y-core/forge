import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { worktreeFixture } from "../../cli/worktree.fixture";
import type { CheckResult } from "../types";
import { gateFixtureRoot } from "./gate.fixture";
import { resolveModuleResolution } from "./module-resolution";
import { checkReachableFiles, resolveEntryPoints } from "./reachable-files";
import type { EntryPoint, ReachableFilesCheckOptions } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Files = Record<string, string>;

type Options = Partial<Omit<ReachableFilesCheckOptions, "root">>;

function tree(files: Files): string {
  const root = gateFixtureRoot(files, "forge-reach-");
  roots.push(root);
  return root;
}

function check(files: Files, options: Options = {}): Promise<CheckResult> {
  return checkReachableFiles({ root: tree(files), sources: ["src"], ...options });
}

async function unreached(files: Files, options: Options = {}): Promise<string[]> {
  return (await check(files, options)).findings.map(({ file, message }) => `${file ?? ""}: ${message}`);
}

const reportOf = (file: string): string => `${file}: \`${file}\` is reached from no entry point`;

async function expectSoleRoute(declared: Files, undeclared: Files, file: string, options: Options = {}): Promise<void> {
  expect(await unreached(declared, options)).toEqual([]);
  expect(await unreached(undeclared, options)).toEqual([reportOf(file)]);
}

const A = { "src/a.ts": "export const a = 1;\n" };

describe("checkReachableFiles() — each kind of entry point, declared and not", () => {
  it("reaches a root `exports` target through its `node` condition", async () => {
    await expectSoleRoute(
      { ...A, "package.json": JSON.stringify({ name: "@s/p", exports: { ".": { node: "./src/a.ts" } } }) },
      { ...A, "package.json": JSON.stringify({ name: "@s/p" }) },
      "src/a.ts",
    );
  });

  it("reaches an `imports` target", async () => {
    await expectSoleRoute(
      { ...A, "package.json": JSON.stringify({ imports: { "#x": "./src/a.ts" } }) },
      { ...A, "package.json": "{}" },
      "src/a.ts",
    );
  });

  it("reaches a `bin` and a `main`", async () => {
    await expectSoleRoute({ ...A, "package.json": JSON.stringify({ bin: { t: "./src/a.ts" } }) }, { ...A, "package.json": "{}" }, "src/a.ts");
    await expectSoleRoute({ ...A, "package.json": JSON.stringify({ main: "src/a.ts" }) }, { ...A, "package.json": "{}" }, "src/a.ts");
  });

  it("reaches a module a script runs", async () => {
    await expectSoleRoute(
      { ...A, "package.json": JSON.stringify({ scripts: { go: "bun run src/a.ts --flag" } }) },
      { ...A, "package.json": JSON.stringify({ scripts: { go: "bun test" } }) },
      "src/a.ts",
    );
  });

  it("reaches a wrangler `main`, and an `env` scope's `main`", async () => {
    await expectSoleRoute({ ...A, "wrangler.jsonc": '{ "main": "src/a.ts" }' }, { ...A, "wrangler.jsonc": "{}" }, "src/a.ts");
    const B = { ...A, "src/b.ts": "export const b = 1;\n" };
    await expectSoleRoute(
      { ...B, "wrangler.jsonc": '{ "main": "src/b.ts", "env": { "staging": { "main": "src/a.ts" } } }' },
      { ...B, "wrangler.jsonc": '{ "main": "src/b.ts", "env": { "staging": {} } }' },
      "src/a.ts",
    );
  });

  it("reaches a relative `.oxlintrc.json` `jsPlugins` module", async () => {
    await expectSoleRoute({ ...A, ".oxlintrc.json": '{ "jsPlugins": ["./src/a.ts"] }' }, { ...A, ".oxlintrc.json": "{}" }, "src/a.ts");
  });

  it("reads a `jsPlugins` self-import as a lint-plugin entry", async () => {
    const root = tree({
      "src/lint.ts": "export const plugin = {};\n",
      "package.json": JSON.stringify({ name: "@s/p", exports: { "./lint": "./src/lint.ts" } }),
      ".oxlintrc.json": '{ "jsPlugins": ["@s/p/lint"] }',
    });
    const resolution = resolveModuleResolution(root, { packageName: "@s/p", exports: { "./lint": "./src/lint.ts" } }, "x");
    if (!resolution.ok) throw new Error(resolution.error.message);

    const { entries } = await resolveEntryPoints({ root, sources: ["src"] }, resolution.data, new Set(["src/lint.ts"]));

    expect(entries).toContainEqual({ file: "src/lint.ts", kind: "lint-plugin", declaredIn: ".oxlintrc.json" });
  });

  it("reaches an `appModules` path at the root", async () => {
    expect(await unreached(A, { appModules: ["src/a.ts"] })).toEqual([]);
    expect(await unreached(A, { appModules: [] })).toEqual([reportOf("src/a.ts")]);
  });

  it("reaches an `appModules` path under a directory holding only a `package.json`, or only a `wrangler.jsonc`", async () => {
    const module = { "app/src/a.ts": "export const a = 1;\n" };
    const options = { sources: ["app"], appModules: ["src/a.ts"] };
    await expectSoleRoute({ ...module, "app/package.json": "{}" }, module, "app/src/a.ts", options);
    await expectSoleRoute({ ...module, "app/wrangler.jsonc": "{}" }, module, "app/src/a.ts", options);
  });

  it("reaches every non-test module under a `loadedDirectories` entry, and a test there only as a test", async () => {
    const files = { "src/rules/a.ts": "export const a = 1;\n", "src/rules/a.test.ts": 'import { a } from "./a";\n' };
    const root = tree(files);
    const resolution = resolveModuleResolution(root, {}, "x");
    if (!resolution.ok) throw new Error(resolution.error.message);
    const judged = new Set(Object.keys(files));

    const { entries } = await resolveEntryPoints({ root, sources: ["src"], loadedDirectories: ["src/rules"] }, resolution.data, judged);

    expect(entries.map(({ file, kind }: EntryPoint) => `${kind} ${file}`).sort()).toEqual([
      "loaded-directory src/rules/a.ts",
      "test-source src/rules/a.test.ts",
    ]);
    const rule = { "src/rules/a.ts": "export const a = 1;\n" };
    expect(await unreached(rule, { loadedDirectories: ["src/rules"] })).toEqual([]);
    expect(await unreached(rule, { loadedDirectories: [] })).toEqual([reportOf("src/rules/a.ts")]);
  });

  it("reaches a path `listEntries` returns", async () => {
    expect(await unreached(A, { listEntries: () => ["src/a.ts", "src/elsewhere.ts"] })).toEqual([]);
    expect(await unreached(A, { listEntries: () => [] })).toEqual([reportOf("src/a.ts")]);
  });

  it("reaches what a test source imports", async () => {
    await expectSoleRoute({ ...A, "src/a.test.ts": 'import { a } from "./a";\n' }, { ...A, "src/a.test.ts": "" }, "src/a.ts");
  });

  it("reaches a Playwright project's spec and its `globalSetup`, from a config exporting a plain default", async () => {
    const files = { "src/x.workerd.ts": "export {};\n", "src/setup.ts": "export {};\n" };
    const config = 'export default { testDir: ".", globalSetup: "./src/setup.ts", projects: [{ testMatch: "src/**/*.workerd.ts" }] };\n';

    expect(await unreached({ ...files, "playwright.config.ts": config })).toEqual([]);
    expect(await unreached(files)).toEqual([reportOf("src/setup.ts"), reportOf("src/x.workerd.ts")]);
  });

  it("reaches what a `${configDir}` pattern names, directly and from a base in another directory", async () => {
    const env = { "src/env.d.ts": "declare const E: string;\n" };
    await expectSoleRoute({ ...env, "tsconfig.json": '{ "include": ["${configDir}/src/**/*.ts"] }' }, env, "src/env.d.ts");
    const base = { "bases/shared.json": '{ "include": ["${configDir}/src/**/*.ts"], "files": ["${configDir}/src/a.ts"] }' };
    await expectSoleRoute({ ...env, ...base, "tsconfig.json": '{ "extends": "./bases/shared.json" }' }, { ...env, ...base }, "src/env.d.ts");
    await expectSoleRoute({ ...A, ...base, "tsconfig.json": '{ "extends": "./bases/shared.json" }' }, { ...A, ...base }, "src/a.ts");
  });

  it("reaches a file a tsconfig `include` names, and a `.d.ts` a glob includes", async () => {
    await expectSoleRoute({ ...A, "tsconfig.json": '{ "include": ["src/a.ts"] }' }, A, "src/a.ts");
    const env = { "src/env.d.ts": "declare const X: string;\n" };
    await expectSoleRoute({ ...env, "tsconfig.json": '{ "include": ["src/**/*.ts"] }' }, env, "src/env.d.ts");
  });

  it("reaches the file a `new URL(…, import.meta.url)` names", async () => {
    const w = { "src/w.ts": "export {};\n" };
    await expectSoleRoute(
      { ...w, "src/a.test.ts": 'const url = new URL("./w.ts", import.meta.url);\nconsole.log(url);\n' },
      { ...w, "src/a.test.ts": "" },
      "src/w.ts",
    );
  });

  it("reaches every file under a template-literal dynamic import's prefix", async () => {
    const parts = { "src/parts/one.ts": "export {};\n", "src/parts/two.ts": "export {};\n" };

    expect(await unreached({ ...parts, "src/a.test.ts": "export const load = (n: string) => import(`./parts/${n}.ts`);\n" })).toEqual([]);
    expect(await unreached({ ...parts, "src/a.test.ts": "" })).toEqual([reportOf("src/parts/one.ts"), reportOf("src/parts/two.ts")]);
  });

  it("follows a self-import of a published subpath into a module outside `sources`", async () => {
    const files = {
      "package.json": JSON.stringify({ name: "@s/p", exports: { "./x": "./lib/x.ts" } }),
      "lib/x.ts": 'export { y } from "../src/y";\n',
      "src/y.ts": "export const y = 1;\n",
    };
    await expectSoleRoute({ ...files, "src/y.test.ts": 'import { y } from "@s/p/x";\n' }, { ...files, "src/y.test.ts": "" }, "src/y.ts");
  });
});

describe("checkReachableFiles() — the import that is the only path to a module", () => {
  it("passes while `a` imports `b`, and names `b` once that import is gone", async () => {
    const files = { "src/entry.test.ts": 'import { a } from "./a";\n', "src/b.ts": "export const b = 1;\n" };
    const passing = await check({ ...files, "src/a.ts": 'import { b } from "./b";\nexport const a = b;\n' });
    const failing = await check({ ...files, "src/a.ts": "export const a = 1;\n" });

    expect(passing.ok).toBe(true);
    expect(failing.findings.map(({ file, message }) => ({ file, message }))).toEqual([
      { file: "src/b.ts", message: "`src/b.ts` is reached from no entry point" },
    ]);
  });

  it("reports both files of an unreached chain, naming the importer in the second's detail", async () => {
    const result = await check({ "src/c.ts": 'import { d } from "./d";\nexport const c = d;\n', "src/d.ts": "export const d = 1;\n" });

    expect(result.findings.map(({ file }) => file)).toEqual(["src/c.ts", "src/d.ts"]);
    expect(result.findings[1]?.detail?.[0]).toBe("imported only by `src/c.ts`, which no entry point reaches either");
  });
});

describe("checkReachableFiles() — the `dead-code-allow: unreachable-file` marker", () => {
  const MARKER = "/* dead-code-allow: unreachable-file — a test copies this file out by path */\n";

  it("passes a marked file nothing reaches, and the files it imports", async () => {
    expect(
      await unreached({ "src/m.ts": `${MARKER}import { n } from "./n";\nexport const m = n;\n`, "src/n.ts": "export const n = 1;\n" }),
    ).toEqual([]);
  });

  it("fails a marker on a file an entry reaches, at line 1", async () => {
    const result = await check({ "src/a.ts": `${MARKER}export const a = 1;\n`, "src/a.test.ts": 'import { a } from "./a";\n' });

    expect(result.findings.map(({ file, line, message }) => ({ file, line, message }))).toEqual([
      {
        file: "src/a.ts",
        line: 1,
        message: "`src/a.ts` carries a `dead-code-allow: unreachable-file` marker, but an entry point reaches it — delete the marker",
      },
    ]);
  });

  it.each([
    ["with no reason", "/* dead-code-allow: unreachable-file */\nexport const a = 1;\n"],
    ["on line 2", `export const a = 1;\n${MARKER}`],
    ["naming another rule", "/* dead-code-allow: unused-export — read by path */\nexport const a = 1;\n"],
  ])("does not honor a marker %s", async (_label, source) => {
    expect(await unreached({ "src/a.ts": source })).toEqual([reportOf("src/a.ts")]);
  });
});

describe("checkReachableFiles() — a declaration it cannot read", () => {
  const TEST = { "src/a.test.ts": "export {};\n" };

  const sole = async (files: Files, options: Options = {}): Promise<{ file: string | undefined; message: string }[]> =>
    (await check({ ...TEST, ...files }, options)).findings.map(({ file, message }) => ({ file, message }));

  it("reports a malformed nested `package.json` at its path", async () => {
    const findings = await sole({ "app/package.json": "{", "app/x.test.ts": "" }, { sources: ["src", "app"] });

    expect(findings.length).toBe(1);
    expect(findings[0]?.file).toBe("app/package.json");
    expect(findings[0]?.message).toStartWith("`app/package.json` could not be read for its entry points — ");
  });

  it("reports a malformed `wrangler.jsonc`, and a `wrangler.toml` forge does not read", async () => {
    const malformed = await sole({ "wrangler.jsonc": "{ main: " });
    const toml = await sole({ "wrangler.toml": 'main = "src/a.ts"\n' });

    expect([malformed.length, malformed[0]?.file, toml]).toEqual([
      1,
      "wrangler.jsonc",
      [{ file: "wrangler.toml", message: "`wrangler.toml` could not be read for its entry points — a TOML config, which forge does not read" }],
    ]);
  });

  it("reports a malformed `.oxlintrc.json`", async () => {
    expect((await sole({ ".oxlintrc.json": "{ jsPlugins: [" })).map(({ file }) => file)).toEqual([".oxlintrc.json"]);
  });

  it("reports a Playwright config that throws on import", async () => {
    const findings = await sole({ "playwright.config.ts": 'throw new Error("config boom");\n' });

    expect(findings).toEqual([
      { file: "playwright.config.ts", message: "`playwright.config.ts` could not be read for its entry points — config boom" },
    ]);
  });

  it("reports a Playwright config whose load crashes the probe, with its stderr", async () => {
    const findings = await sole({ "playwright.config.ts": 'process.stderr.write("config crashed\\n");\nprocess.exit(2);\n' });

    expect(findings).toEqual([
      { file: "playwright.config.ts", message: "`playwright.config.ts` could not be read for its entry points — config crashed" },
    ]);
  });

  it("reports `listEntries` throwing, with what it threw", async () => {
    const findings = await sole(
      {},
      {
        listEntries: () => {
          throw new Error("no evals");
        },
      },
    );

    expect(findings).toEqual([
      { file: undefined, message: "`listEntries` failed — no evals; the files it declares would be reported as unreachable" },
    ]);
  });

  it("stops at a malformed root `tsconfig.json`, reporting it alone", async () => {
    const findings = await sole({ "tsconfig.json": "{", "src/orphan.ts": "export {};\n" });

    expect(findings.map(({ file }) => file)).toEqual(["tsconfig.json"]);
  });
});

describe("checkReachableFiles() — a Playwright config loaded without the Playwright servers' variables", () => {
  const PLAYWRIGHT_VARS = [
    "PW_TEST_CONNECT_WS_ENDPOINT",
    "PLAYWRIGHT_SERVER_MAX_CLIENTS",
    "PLAYWRIGHT_COMPAT_WS_ENDPOINT",
    "PW_TEST_CONNECT_EXPOSE_NETWORK",
    "PW_TEST_CONNECT_HEADERS",
  ];
  const saved = new Map<string, string | undefined>();

  beforeAll(() => {
    for (const name of PLAYWRIGHT_VARS) {
      saved.set(name, process.env[name]);
      delete process.env[name];
    }
  });

  afterAll(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const helper = (file: string): string => JSON.stringify(fileURLToPath(new URL(`../../playwright/${file}`, import.meta.url)));

  it("reaches the spec of a config built from forge's helpers", async () => {
    const config = [
      `import { readPlaywrightServers } from ${helper("servers.ts")};`,
      `import { enableLocalOrigins } from ${helper("local-origins.ts")};`,
      "readPlaywrightServers(process.env);",
      'enableLocalOrigins(process.env, [{ origin: "https://app.localhost:8790", command: "serve" }], { registry: true });',
      "export default { projects: [{ testMatch: /\\.workerd\\.ts$/ }] };",
      "",
    ].join("\n");

    expect(await unreached({ "src/x.workerd.ts": "export {};\n", "playwright.config.ts": config })).toEqual([]);
  });

  it("reaches the spec of a config that requires its own variable unless `isPlaywrightProbe` reads the flag", async () => {
    const config = [
      `import { isPlaywrightProbe } from ${helper("config.ts")};`,
      'if (!isPlaywrightProbe(process.env) && process.env.FORGE_REACH_APP_TOKEN === undefined) throw new Error("FORGE_REACH_APP_TOKEN is required");',
      "export default { projects: [{ testMatch: /\\.workerd\\.ts$/ }] };",
      "",
    ].join("\n");

    expect(await unreached({ "src/x.workerd.ts": "export {};\n", "playwright.config.ts": config })).toEqual([]);
  });

  it("leaves the gate process untouched by what the config sets while loading", async () => {
    const config = 'process.env.FORGE_REACH_PROBE_LEAK = "1";\nexport default { projects: [{ testMatch: /\\.workerd\\.ts$/ }] };\n';

    const findings = await unreached({ "src/x.workerd.ts": "export {};\n", "playwright.config.ts": config });

    expect([findings, process.env["FORGE_REACH_PROBE_LEAK"]]).toEqual([[], undefined]);
  });
});

describe("checkReachableFiles() — what it judges", () => {
  it("does not judge a `!` exclusion", async () => {
    expect(await unreached({ "src/gen/x.ts": "export {};\n" }, { sources: ["src", "!src/gen"] })).toHaveLength(1);
    expect(await unreached({ ...A, "src/gen/x.ts": "export {};\n", "src/a.test.ts": 'import "./a";\n' }, { sources: ["src", "!src/gen"] })).toEqual(
      [],
    );
  });

  it("does not judge a gitignored file", async () => {
    const root = worktreeFixture({ ".gitignore": "src/ignored.ts\n", "src/ignored.ts": "export {};\n", "src/a.test.ts": "export {};\n" });
    roots.push(root);

    expect((await checkReachableFiles({ root, sources: ["src"] })).findings).toEqual([]);
  });

  it("refuses a scan that matched no module", async () => {
    const result = await check({ "src/readme.md": "" });

    expect(result.findings.map(({ message }) => message)).toEqual([
      "`sources` matched no module — refusing to report a green reachable-files gate that scanned nothing",
    ]);
  });

  it("visits a JSON import and a `.css` exports target without reading either", async () => {
    const files = {
      "package.json": JSON.stringify({ name: "@s/p", exports: { "./s.css": "./src/s.css" } }),
      "src/s.css": "a {}\n",
      "src/data.json": "{}\n",
      "src/a.test.ts": 'import data from "./data.json" with { type: "json" };\nconsole.log(data);\n',
    };

    expect((await check(files)).ok).toBe(true);
  });

  it("summarizes the files reached and the distinct entry points", async () => {
    const result = await check({ ...A, "src/a.test.ts": 'import { a } from "./a";\n', "src/b.test.ts": 'import { a } from "./a";\n' });

    expect([result.ok, result.summary]).toEqual([true, "3 of 3 source files reached from 2 entry points"]);
  });
});
