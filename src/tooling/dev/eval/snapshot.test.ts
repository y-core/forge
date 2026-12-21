import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import type { SpawnSync } from "../../cli/types";
import { isIgnored, parseIgnore, pruneCache, takeSnapshot, touchCacheEntry } from "./snapshot";
import { removeAll } from "./task.fixture";
import type { EvalEnv } from "./types";
import { callsTo, createFakeWorld } from "./world.fixture";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function source(files: Record<string, string>): string {
  const dir = tempDir("forge-eval-source-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, "utf-8");
  }
  return dir;
}

const realSpawn: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

function env(): EvalEnv {
  const w = createFakeWorld();
  roots.push(w.root);
  return { ...w.env, spawn: realSpawn };
}

function listed(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

const FILES = { "package.json": "{}\n", "src/mod.ts": "export {};\n" };

describe("takeSnapshot()", () => {
  it("gives the same content in two directories the same id", () => {
    const e = env();
    expect(takeSnapshot(e, source(FILES)).id).toBe(takeSnapshot(e, source(FILES)).id);
  });

  it("changes the id on a one-byte edit", () => {
    const e = env();
    expect(takeSnapshot(e, source(FILES)).id).not.toBe(takeSnapshot(e, source({ ...FILES, "src/mod.ts": "export {}; \n" })).id);
  });

  it("changes the id when a file moves, though its bytes do not", () => {
    const e = env();
    expect(takeSnapshot(e, source(FILES)).id).not.toBe(takeSnapshot(e, source({ "package.json": "{}\n", "src/moved.ts": "export {};\n" })).id);
  });

  it("copies the measured files into <cacheDir>/snapshots/<id>", () => {
    const e = env();
    const snapshot = takeSnapshot(e, source(FILES));
    expect(snapshot.dir).toBe(join(e.cacheDir, "snapshots", snapshot.id));
    expect(listed(snapshot.dir)).toEqual(["package.json", "src/mod.ts"]);
    expect(readFileSync(join(snapshot.dir, "src", "mod.ts"), "utf-8")).toBe("export {};\n");
  });

  it("neither copies nor hashes .git, node_modules, tests/evals/results or an ignored path", () => {
    const e = env();
    const extra = source({
      ...FILES,
      ".gitignore": "tmp/\n*.out\n/coverage/\n",
      ".git/HEAD": "ref: refs/heads/main\n",
      "node_modules/dep/index.js": "",
      "src/node_modules/dep/index.js": "",
      "tests/evals/results/r1.json": "{}",
      "tmp/scratch.ts": "",
      "src/tmp/scratch.ts": "",
      "run.out": "",
      "coverage/lcov.info": "",
    });
    const snapshot = takeSnapshot(e, extra);
    expect(listed(snapshot.dir)).toEqual([".gitignore", "package.json", "src/mod.ts"]);
    expect(snapshot.id).toBe(takeSnapshot(e, source({ ...FILES, ".gitignore": "tmp/\n*.out\n/coverage/\n" })).id);
  });

  it("keeps a file a `!` rule re-includes from a directory whose contents a `dir/*` rule ignores", () => {
    const e = env();
    const snapshot = takeSnapshot(
      e,
      source({
        ...FILES,
        ".gitignore": ".codex/*\n!.codex/config.toml.example\n",
        ".codex/config.toml": "secret",
        ".codex/config.toml.example": "x",
      }),
    );
    expect(listed(snapshot.dir)).toEqual([".codex/config.toml.example", ".gitignore", "package.json", "src/mod.ts"]);
  });

  it("honors a nested .gitignore for the paths below it", () => {
    const e = env();
    const snapshot = takeSnapshot(
      e,
      source({ ...FILES, "app/.gitignore": ".types/gen.d.ts\n", "app/.types/gen.d.ts": "", "app/.types/kept.d.ts": "" }),
    );
    expect(listed(snapshot.dir)).toEqual(["app/.gitignore", "app/.types/kept.d.ts", "package.json", "src/mod.ts"]);
  });

  it("measures a source with no .gitignore and no .git, recording no base commit", () => {
    const e = env();
    const snapshot = takeSnapshot(e, source(FILES));
    expect(listed(snapshot.dir)).toEqual(["package.json", "src/mod.ts"]);
    expect(snapshot.base).toBeNull();
  });

  it("records HEAD as the base of a git work tree, uncommitted changes and all", () => {
    const e = env();
    const dir = source(FILES);
    spawnSync("git", ["init", "-q"], { cwd: dir });
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "add", "-A"], { cwd: dir });
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "c"], { cwd: dir });
    writeFileSync(join(dir, "src", "mod.ts"), "export const dirty = 1;\n", "utf-8");
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf-8" }).stdout.trim();
    const snapshot = takeSnapshot(e, dir);
    expect(snapshot.base).toBe(head);
    expect(readFileSync(join(snapshot.dir, "src", "mod.ts"), "utf-8")).toBe("export const dirty = 1;\n");
  });

  it("records no base for a directory inside another repository's work tree", () => {
    const e = env();
    const outer = source({});
    spawnSync("git", ["init", "-q"], { cwd: outer });
    const inner = join(outer, "extracted");
    mkdirSync(inner);
    writeFileSync(join(inner, "package.json"), "{}\n", "utf-8");
    expect(takeSnapshot(e, inner).base).toBeNull();
  });

  it("keeps the executable bit, and counts it in the id", () => {
    const e = env();
    const dir = source({ "bin.sh": "#!/bin/sh\n" });
    const plain = takeSnapshot(e, dir).id;
    spawnSync("chmod", ["+x", join(dir, "bin.sh")]);
    const exec = takeSnapshot(e, dir);
    expect(exec.id).not.toBe(plain);
    expect(statSync(join(exec.dir, "bin.sh")).mode & 0o111).not.toBe(0);
  });

  it("reuses an existing snapshot of the same content, leaving no partial copy behind", () => {
    const e = env();
    const first = takeSnapshot(e, source(FILES));
    writeFileSync(join(first.dir, "marker"), "", "utf-8");
    const second = takeSnapshot(e, source(FILES));
    expect(second.dir).toBe(first.dir);
    expect(existsSync(join(second.dir, "marker"))).toBe(true);
    expect(readdirSync(join(e.cacheDir, "snapshots"))).toEqual([first.id]);
  });

  it("keeps at most 8 snapshots, the one just taken among them, however many distinct contents were measured", () => {
    const e = env();
    const taken = Array.from({ length: 10 }, (_, index) => takeSnapshot(e, source({ "src/mod.ts": `export const n = ${index};\n` })));
    const kept = readdirSync(join(e.cacheDir, "snapshots"));
    expect(kept).toHaveLength(8);
    expect(kept).toContain(taken.at(-1)?.id);
  });

  it("refuses a source that does not exist", () => {
    expect(() => takeSnapshot(env(), "/nonexistent/forge-source")).toThrow(/no source directory/);
  });

  it("reads the base through the env's spawner", () => {
    const w = createFakeWorld();
    roots.push(w.root);
    takeSnapshot(w.env, w.env.checkout);
    expect(callsTo(w.spawn, "git")).toEqual([
      ["rev-parse", "--show-toplevel"],
      ["rev-parse", "HEAD"],
    ]);
  });
});

describe("pruneCache()", () => {
  function cacheWith(names: readonly string[]): string {
    const dir = tempDir("forge-eval-cache-");
    names.forEach((name, index) => {
      mkdirSync(join(dir, name));
      utimesSync(join(dir, name), 1_000 + index, 1_000 + index);
    });
    return dir;
  }

  it("removes all but the most recently used entries it owns, each with its companions, and leaves other names alone", () => {
    const dir = cacheWith(["old", "mid", "new", "other"]);
    writeFileSync(join(dir, "old.tgz"), "", "utf-8");
    pruneCache(
      dir,
      (name) => name !== "other" && !name.endsWith(".tgz"),
      2,
      (name) => [`${name}.tgz`],
    );
    expect(readdirSync(dir).sort()).toEqual(["mid", "new", "other"]);
  });

  it("keeps an entry a later use touched, though it was made first", () => {
    const dir = cacheWith(["first", "second", "third"]);
    touchCacheEntry(join(dir, "first"));
    pruneCache(dir, () => true, 2);
    expect(readdirSync(dir).sort()).toEqual(["first", "third"]);
  });
});

describe("parseIgnore() and isIgnored()", () => {
  const rules = parseIgnore("# comment\n\nbin/\n/coverage/\n.env*\n*.test\n.claude/settings.local.json\n!keep.test\n");

  it.each([
    ["bin", true, true],
    ["src/bin", true, true],
    ["bin", false, false],
    ["coverage", true, true],
    ["src/coverage", true, false],
    [".env.local", false, true],
    ["src/a.test", false, true],
    ["src/a.test.ts", false, false],
    ["src/keep.test", false, false],
    [".claude/settings.local.json", false, true],
    ["src/.claude/settings.local.json", false, false],
  ] as const)("%s (directory: %s) is ignored: %s", (path, isDir, expected) => {
    expect(isIgnored(rules, path, isDir)).toBe(expected);
  });

  it("scopes a nested file's rules to the paths below its directory", () => {
    const nested = parseIgnore("gen.ts\n", "app");
    expect(isIgnored(nested, "app/src/gen.ts", false)).toBe(true);
    expect(isIgnored(nested, "lib/gen.ts", false)).toBe(false);
  });

  it("matches `**/` across any number of directories", () => {
    const deep = parseIgnore("docs/**/draft.md\n");
    expect(isIgnored(deep, "docs/draft.md", false)).toBe(true);
    expect(isIgnored(deep, "docs/a/b/draft.md", false)).toBe(true);
    expect(isIgnored(deep, "src/docs/draft.md", false)).toBe(false);
  });
});
