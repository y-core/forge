import { describe, expect, it } from "bun:test";

import { err, ok } from "../../../result/result";
import {
  findManifestEntries,
  findModuleUrlFile,
  findPlaywrightEntries,
  findProbeFailureReason,
  findReachableFiles,
  findScriptEntries,
  findTsconfigEntries,
  parsePlaywrightProbeAnswer,
  validateReachableFiles,
} from "./reachable-files-parse";
import type { EntryPoint } from "./types";

const REMEDY =
  "import it from a reached module or delete it; a file loaded by a path the step cannot read carries `/* dead-code-allow: unreachable-file — <what loads it> */` on its first line";

const filesOf = (...paths: string[]): ReadonlySet<string> => new Set(paths);

const entryFiles = (entries: readonly EntryPoint[]): string[] => entries.map(({ file }) => file).sort();

describe("findManifestEntries() — a package.json's declared modules", () => {
  const files = filesOf(
    "src/mod.ts",
    "src/node.ts",
    "src/dev.ts",
    "src/old.ts",
    "src/ui/a.ts",
    "src/ui/b.ts",
    "src/bin.ts",
    "src/w.ts",
    "src/main.ts",
    "app/src/i.ts",
  );

  it("reads a string `exports`", () => {
    expect(findManifestEntries("", { exports: "./src/mod.ts" }, files)).toEqual([
      { file: "src/mod.ts", kind: "package-exports", declaredIn: "package.json" },
    ]);
  });

  it("reads every condition of a nested `exports`, `forge-dev` and `node` included", () => {
    const manifest = { exports: { ".": { types: "./src/mod.ts", node: { "forge-dev": "./src/dev.ts", default: "./src/node.ts" } } } };

    expect(entryFiles(findManifestEntries("", manifest, files))).toEqual(["src/dev.ts", "src/mod.ts", "src/node.ts"]);
  });

  it("reads every target of an array fallback", () => {
    expect(entryFiles(findManifestEntries("", { exports: { "./x": ["./src/node.ts", "./src/old.ts"] } }, files))).toEqual([
      "src/node.ts",
      "src/old.ts",
    ]);
  });

  it("expands a `*` target against the listed files", () => {
    expect(entryFiles(findManifestEntries("", { exports: { "./ui/*": "./src/ui/*.ts" } }, files))).toEqual(["src/ui/a.ts", "src/ui/b.ts"]);
  });

  it("reads `imports`, skipping a `null` target", () => {
    expect(findManifestEntries("", { imports: { "#w": { "forge-dev": null, default: "./src/w.ts" } } }, files)).toEqual([
      { file: "src/w.ts", kind: "package-imports", declaredIn: "package.json" },
    ]);
  });

  it("reads `bin` as a string and as an object, and `main`", () => {
    expect(findManifestEntries("", { bin: "./src/bin.ts", main: "src/main.ts" }, files)).toEqual([
      { file: "src/bin.ts", kind: "package-bin", declaredIn: "package.json" },
      { file: "src/main.ts", kind: "package-main", declaredIn: "package.json" },
    ]);
    expect(entryFiles(findManifestEntries("", { bin: { a: "./src/bin.ts", b: "src/main.ts" } }, files))).toEqual(["src/bin.ts", "src/main.ts"]);
  });

  it("joins paths under a nested directory, and names its manifest", () => {
    expect(findManifestEntries("app", { main: "./src/i.ts" }, files)).toEqual([
      { file: "app/src/i.ts", kind: "package-main", declaredIn: "app/package.json" },
    ]);
  });

  it("drops a target missing from the listed files", () => {
    expect(findManifestEntries("", { exports: "./src/gone.ts", main: "./src/css.css" }, files)).toEqual([]);
  });

  it("reads nothing from a manifest that is not an object", () => {
    expect([findManifestEntries("", null, files), findManifestEntries("", [], files), findManifestEntries("", "x", files)]).toEqual([[], [], []]);
  });
});

describe("findScriptEntries() — the modules a script runs", () => {
  const files = filesOf("src/a.ts", "src/b.ts", "x/src/c.ts");

  it("reads each argument that names a listed module, through `&&`, `;` and a subshell", () => {
    expect(entryFiles(findScriptEntries("", { build: "bun run src/a.ts && bun run ./src/b.ts" }, files))).toEqual(["src/a.ts", "src/b.ts"]);
    expect(findScriptEntries("x", { sub: "(cd x; bun src/c.ts)" }, files)).toEqual([
      { file: "x/src/c.ts", kind: "package-script", declaredIn: "x/package.json" },
    ]);
  });

  it("ignores a token that names no listed file, and a value that is not a string", () => {
    expect(findScriptEntries("", { a: "bun test --bail src/none.ts", b: 1, c: ["src/a.ts"] }, files)).toEqual([]);
  });
});

describe("findTsconfigEntries() — the modules a tsconfig program holds", () => {
  const files = filesOf(
    "app/src/worker.ts",
    "app/src/env.d.ts",
    "app/types/global.d.ts",
    "app/types/helper.ts",
    "src/a.d.ts",
    "src/a.ts",
    "tests/fixtures/x/worker.ts",
    "tests/fixtures/x/env.d.ts",
  );

  it("reads a `files` entry and an `include` that names a file", () => {
    expect(findTsconfigEntries("app/tsconfig.json", { files: ["src/worker.ts"], include: ["./types/helper.ts"] }, files)).toEqual([
      { file: "app/src/worker.ts", kind: "tsconfig", declaredIn: "app/tsconfig.json" },
      { file: "app/types/helper.ts", kind: "tsconfig", declaredIn: "app/tsconfig.json" },
    ]);
  });

  it("reads only the `.d.ts` files under an `include` that names a directory", () => {
    expect(entryFiles(findTsconfigEntries("app/tsconfig.json", { include: ["types"] }, files))).toEqual(["app/types/global.d.ts"]);
  });

  it("reads a `${configDir}` include and files entry as the config's own directory", () => {
    const tsconfig = { files: ["${configDir}/src/worker.ts"], include: ["${configDir}/types/**/*.d.ts", "${configDir}/types/helper.ts"] };
    expect(entryFiles(findTsconfigEntries("app/tsconfig.json", tsconfig, files))).toEqual([
      "app/src/worker.ts",
      "app/types/global.d.ts",
      "app/types/helper.ts",
    ]);
    expect(entryFiles(findTsconfigEntries("tsconfig.json", { include: ["${configDir}/src/**/*.ts"] }, files))).toEqual(["src/a.d.ts"]);
  });

  it("reads a glob that climbs out of the config's directory", () => {
    expect(entryFiles(findTsconfigEntries("tests/tsconfig.json", { include: ["../src/**/*.d.ts"] }, files))).toEqual(["src/a.d.ts"]);
  });

  it("makes a `.ts` glob reach only the declarations, so a dead fixture is still judged", () => {
    expect(entryFiles(findTsconfigEntries("tests/tsconfig.json", { include: ["fixtures/**/*.ts"] }, files))).toEqual(["tests/fixtures/x/env.d.ts"]);
  });

  it("reads nothing from a tsconfig that is not an object", () => {
    expect(findTsconfigEntries("tsconfig.json", "x", files)).toEqual([]);
  });
});

describe("findPlaywrightEntries() — the files a Playwright config loads", () => {
  const ROOT = "/repo";
  const files = filesOf(
    "playwright.config.ts",
    "tests/workerd/setup.ts",
    "tests/workerd/teardown.ts",
    "tests/workerd/a.workerd.ts",
    "tests/workerd/b.ts",
    "src/ui/x.browser.ts",
    "src/a.spec.ts",
    "src/a.ts",
    "src/skip.spec.ts",
    "e2e/playwright.config.ts",
    "e2e/specs/c.spec.ts",
    "other/d.spec.ts",
  );
  const entries = (config: Parameters<typeof findPlaywrightEntries>[2], configFile = "playwright.config.ts"): string[] =>
    entryFiles(findPlaywrightEntries(ROOT, configFile, config, files));

  it("reads the config itself, a `globalSetup` string and a `globalTeardown` array", () => {
    expect(entries({ testMatch: "nothing", globalSetup: "./tests/workerd/setup.ts", globalTeardown: ["tests/workerd/teardown.ts"] })).toEqual([
      "playwright.config.ts",
      "tests/workerd/setup.ts",
      "tests/workerd/teardown.ts",
    ]);
  });

  it("reads a project's `testMatch` under its `testDir`, and a project that inherits the config's", () => {
    const config = { testDir: ".", testMatch: "src/**/*.browser.ts", projects: [{ testDir: ".", testMatch: "tests/workerd/**/*.workerd.ts" }, {}] };

    expect(entries(config)).toEqual(["playwright.config.ts", "src/ui/x.browser.ts", "tests/workerd/a.workerd.ts"]);
  });

  it("matches a RegExp `testMatch` against the absolute path", () => {
    expect(entries({ testMatch: /\/tests\/workerd\/.*\.workerd\.ts$/g })).toEqual(["playwright.config.ts", "tests/workerd/a.workerd.ts"]);
  });

  it("selects `*.spec.ts` and `*.test.ts` by default, and not a plain module", () => {
    expect(entries({ testDir: "src" })).toEqual(["playwright.config.ts", "src/a.spec.ts", "src/skip.spec.ts"]);
  });

  it("excludes what `testIgnore` matches", () => {
    expect(entries({ testDir: "src", testIgnore: "**/skip.*" })).toEqual(["playwright.config.ts", "src/a.spec.ts"]);
  });

  it("excludes a match outside `testDir`, resolved against a nested config's directory", () => {
    expect(entries({ testDir: "specs" }, "e2e/playwright.config.ts")).toEqual(["e2e/playwright.config.ts", "e2e/specs/c.spec.ts"]);
  });
});

describe("findModuleUrlFile() — the file a module URL names", () => {
  const files = filesOf("src/a/w.ts", "src/b/w.ts");
  const fileOf = (specifier: string): string | null => findModuleUrlFile({ file: "src/a/x.ts", specifier }, files);

  it("resolves a relative path against the module's directory", () => {
    expect([fileOf("./w.ts"), fileOf("w.ts"), fileOf("../b/w.ts")]).toEqual(["src/a/w.ts", "src/a/w.ts", "src/b/w.ts"]);
  });

  it("resolves a scheme, an absolute path, a query or an unlisted file to nothing", () => {
    expect([fileOf("data:text/plain,x"), fileOf("https://x"), fileOf("/abs.ts"), fileOf("./w.ts?raw"), fileOf("./none.ts")]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("findReachableFiles() — the walk", () => {
  const graph: Record<string, string[]> = { a: ["b"], b: ["c", "c"], c: ["a"], d: [], e: ["a"] };
  const edges = (file: string): readonly string[] => graph[file] ?? [];

  it("follows a transitive chain, and ends on a cycle", () => {
    expect([...findReachableFiles(["a"], edges)].sort()).toEqual(["a", "b", "c"]);
  });

  it("keeps an entry with no edges, and visits a duplicate once", () => {
    const visits: string[] = [];
    const reached = findReachableFiles(["d", "a", "a"], (file) => {
      visits.push(file);
      return edges(file);
    });

    expect([[...reached].sort(), visits.sort()]).toEqual([
      ["a", "b", "c", "d"],
      ["a", "b", "c", "d"],
    ]);
  });
});

describe("validateReachableFiles() — the policy", () => {
  const graph: Record<string, string[]> = { "entry.ts": ["a.ts"], "a.ts": ["b.ts"], "c.ts": ["d.ts"], "m.ts": ["n.ts"] };
  const edges = (file: string): readonly string[] => graph[file] ?? [];
  const validate = (judged: string[], marked: string[] = []): unknown[] =>
    validateReachableFiles({ judged, entries: ["entry.ts"], marked, edges }).map(({ file, line, message, detail }) => ({
      file,
      line,
      message,
      detail,
    }));

  it("reports nothing when every judged file is reached", () => {
    expect(validate(["entry.ts", "a.ts", "b.ts"])).toEqual([]);
  });

  it("reports an unreached file with the remedy", () => {
    expect(validate(["entry.ts", "z.ts"])).toEqual([
      { file: "z.ts", line: undefined, message: "`z.ts` is reached from no entry point", detail: [REMEDY] },
    ]);
  });

  it("names the unreached importer of a file in an unreached chain", () => {
    expect(validate(["entry.ts", "d.ts", "c.ts"])).toEqual([
      { file: "c.ts", line: undefined, message: "`c.ts` is reached from no entry point", detail: [REMEDY] },
      {
        file: "d.ts",
        line: undefined,
        message: "`d.ts` is reached from no entry point",
        detail: ["imported only by `c.ts`, which no entry point reaches either", REMEDY],
      },
    ]);
  });

  it("passes a marked file nothing reaches, and reaches what it imports", () => {
    expect(validate(["entry.ts", "m.ts", "n.ts"], ["m.ts"])).toEqual([]);
  });

  it("reports a marker on a file an entry reaches as stale, at line 1, before the unreached files", () => {
    expect(validate(["entry.ts", "a.ts", "b.ts", "z.ts"], ["b.ts", "a.ts"])).toEqual([
      {
        file: "a.ts",
        line: 1,
        message: "`a.ts` carries a `dead-code-allow: unreachable-file` marker, but an entry point reaches it — delete the marker",
        detail: undefined,
      },
      {
        file: "b.ts",
        line: 1,
        message: "`b.ts` carries a `dead-code-allow: unreachable-file` marker, but an entry point reaches it — delete the marker",
        detail: undefined,
      },
      { file: "z.ts", line: undefined, message: "`z.ts` is reached from no entry point", detail: [REMEDY] },
    ]);
  });
});

describe("parsePlaywrightProbeAnswer() — the probe's last stdout line", () => {
  const ENTRY: EntryPoint = { file: "src/x.spec.ts", kind: "playwright", declaredIn: "playwright.config.ts" };

  it("reads an `ok: true` answer after the config's own output", () => {
    const stdout = `loading config\n{"note":1}\n${JSON.stringify(ok([ENTRY]))}\n\n`;
    expect(parsePlaywrightProbeAnswer(stdout)).toEqual(ok(ok([ENTRY])));
  });

  it("reads an `ok: false` answer", () => {
    expect(parsePlaywrightProbeAnswer('{"ok":false,"error":"boom"}\n')).toEqual(ok(err("boom")));
  });

  const NO_ANSWER = err(["the probe printed no answer"]);

  it.each([
    ["an empty stdout", ""],
    ["a last line that is not JSON", '{"ok":false,"error":"boom"}\ndone\n'],
    ["a last line of the wrong shape", JSON.stringify(ok([{ ...ENTRY, kind: "test-source" }]))],
  ])("refuses %s", (_name, stdout) => {
    expect(parsePlaywrightProbeAnswer(stdout)).toEqual(NO_ANSWER);
  });
});

describe("findProbeFailureReason() — why a probe printed no answer", () => {
  it("names the last stderr line of a probe that did not finish", () => {
    expect(findProbeFailureReason("starting\nspawnSync bun ETIMEDOUT\n", 1, false)).toBe("the probe did not finish — spawnSync bun ETIMEDOUT");
  });

  it("names no output for a probe that did not finish and wrote nothing", () => {
    expect(findProbeFailureReason("", 1, false)).toBe("the probe did not finish — no output");
  });

  it("reads the message off a Bun-style crash", () => {
    const stderr = '1 | throw new Error("boom");\n    ^\nerror: boom\n      at /tmp/x/playwright.config.ts:1:7\n\nBun v1.5.0 (Linux x64)\n';
    expect(findProbeFailureReason(stderr, 1, true)).toBe("boom");
  });

  it("reads the message off a typed error line", () => {
    expect(findProbeFailureReason("TypeError: x\n", 1, true)).toBe("x");
  });

  it("answers the first line of plain stderr", () => {
    expect(findProbeFailureReason("  boom  \nmore\n", 2, true)).toBe("boom");
  });

  it("names the exit code when stderr is empty", () => {
    expect(findProbeFailureReason("\n", 3, true)).toBe("the probe exited 3 with no answer");
  });
});
