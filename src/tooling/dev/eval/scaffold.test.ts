import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeRoot } from "../../../../warden/src/paths";
import { checkSyncDrift } from "../../../../warden/src/sync/check";
import { buildSyncPlan } from "../../../../warden/src/sync/sync";
import type { SpawnSync } from "../../cli/types";
import { fixedDrifted, driftedWithEntry, ENTRY_PATCH, RELEASED_PATCH, UNENTRY_PATCH } from "./changelog.fixture";
import { applyPatch, commitAll, consumerTemplate, createTree, prepareBase, removeTree, resetTree, verifyUnit } from "./scaffold";
import { loadTask } from "./spec";
import { removeAll, SAMPLE_FILES, sampleSpec, writeTaskDir } from "./task.fixture";
import type { Snapshot } from "./types";
import { callsTo, createFakeWorld, printUnitFailures, snapshotWith } from "./world.fixture";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function world(): ReturnType<typeof createFakeWorld> {
  const made = createFakeWorld();
  roots.push(made.root);
  return made;
}

function consumerSnapshot(w: ReturnType<typeof createFakeWorld>): Snapshot {
  return snapshotWith(w.root, {
    "tests/fixtures/workers-consumer/worker.ts": "export {};\n",
    "tests/evals/consumer-base/package.json": JSON.stringify({ name: "app", dependencies: { valibot: "^1" } }),
  });
}

const realSpawn: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

const realSpawnUnlessBun: SpawnSync = (command, args, options) =>
  command === "bun" ? { status: 0, stdout: "" } : realSpawn(command, args, options);

function ignoringTree(modules: (tree: string) => void): string {
  const tree = mkdtempSync(join(tmpdir(), "forge-eval-commit-"));
  roots.push(tree);
  spawnSync("git", ["init", "-q"], { cwd: tree });
  writeFileSync(join(tree, ".gitignore"), "node_modules/\n", "utf-8");
  writeFileSync(join(tree, "app.ts"), "export {};\n", "utf-8");
  modules(tree);
  return tree;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout.trim();
}

function releasedCheckout(): string {
  const checkout = mkdtempSync(join(tmpdir(), "forge-eval-checkout-"));
  roots.push(checkout);
  git(checkout, "init", "-q");
  writeFileSync(join(checkout, ".gitignore"), "node_modules/\n", "utf-8");
  mkdirSync(join(checkout, "node_modules"));
  writeFileSync(join(checkout, "app.ts"), "export {};\n", "utf-8");
  git(checkout, "add", "-A");
  git(checkout, "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "release");
  git(checkout, "-c", "tag.gpgsign=false", "tag", "v0.0.1");
  return checkout;
}

function committedPaths(tree: string): string[] {
  return spawnSync("git", ["ls-tree", "-r", "--name-only", "HEAD"], { cwd: tree, encoding: "utf-8" })
    .stdout.split("\n")
    .filter((path) => path !== "");
}

describe("commitAll()", () => {
  it("commits with --no-verify, so no hook in the tree runs", () => {
    const w = world();
    commitAll("/tree", "m", w.spawn);
    expect(callsTo(w.spawn, "git").find((args) => args.includes("commit"))).toContain("--no-verify");
  });

  it("leaves out a symlinked node_modules, which a `node_modules/` rule does not match", () => {
    const target = mkdtempSync(join(tmpdir(), "forge-eval-modules-"));
    roots.push(target);
    const tree = ignoringTree((at) => symlinkSync(target, join(at, "node_modules"), "dir"));
    commitAll(tree, "m", realSpawn);
    expect(committedPaths(tree)).toEqual([".gitignore", "app.ts"]);
  });

  it("commits beside an ignored node_modules directory", () => {
    const tree = ignoringTree((at) => {
      mkdirSync(join(at, "node_modules", "dep"), { recursive: true });
      writeFileSync(join(at, "node_modules", "dep", "index.js"), "", "utf-8");
    });
    commitAll(tree, "m", realSpawn);
    expect(committedPaths(tree)).toEqual([".gitignore", "app.ts"]);
  });

  it("commits a tree with no node_modules at all", () => {
    const tree = ignoringTree(() => {});
    commitAll(tree, "m", realSpawn);
    expect(committedPaths(tree)).toEqual([".gitignore", "app.ts"]);
  });
});

describe("resetTree()", () => {
  it("keeps the node_modules link when it cleans", () => {
    const w = world();
    resetTree("/tree", "abc", w.spawn);
    expect(callsTo(w.spawn, "git")).toEqual([
      ["reset", "-q", "--hard", "abc"],
      ["clean", "-fdq", "-e", "node_modules"],
    ]);
  });
});

describe("verifyUnit()", () => {
  function failingWith(output: string): ReturnType<typeof createFakeWorld> {
    const w = world();
    w.answers.failing = (command) => command === "bun";
    w.answers.output = () => output;
    return w;
  }

  it("passes on a zero exit, asking the gate for its failures as JSON", () => {
    const w = world();
    expect(verifyUnit("/tree", w.spawn)).toEqual({ ok: true, data: undefined });
    expect(callsTo(w.spawn, "bun")).toEqual([["run", "verify:unit", "--json"]]);
  });

  const GATE_RECORD = `$ forge verify --tier unit --json
[
  {
    "step": "test:unit",
    "rule": "forge-a",
    "file": "src/a.test.ts",
    "line": 3,
    "message": "2 tests failed\\n  src/a.test.ts"
  }
]
error: script "verify:unit" exited with code 1
`;
  const TWELVE_LINES = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n") + "\n";

  const failures: { name: string; output: string; expected: { step: string | null; message: string } }[] = [
    {
      name: "the first of the failures the gate printed, past bun's own lines",
      output: printUnitFailures([
        { step: "test:unit", message: "2 tests failed" },
        { step: "format", message: "src/a.ts" },
      ]),
      expected: { step: "test:unit", message: "2 tests failed" },
    },
    {
      name: "a failure in the gate's full record shape, its multi-line message whole",
      output: GATE_RECORD,
      expected: { step: "test:unit", message: "2 tests failed\n  src/a.test.ts" },
    },
    {
      name: "a failure that names its step and carries an empty message",
      output: printUnitFailures([{ step: "lint", message: "" }]),
      expected: { step: "lint", message: "" },
    },
    {
      name: "the output's last ten non-blank lines when it holds no failures array",
      output: TWELVE_LINES,
      expected: { step: null, message: Array.from({ length: 10 }, (_, index) => `line ${index + 3}`).join("\n") },
    },
    {
      name: "the tail when the gate exits non-zero printing an empty array",
      output: printUnitFailures([]),
      expected: { step: null, message: '$ forge verify --tier unit --json\n[]\nerror: script "verify:unit" exited with code 1' },
    },
    { name: "the tail when an empty array is followed by other output", output: "[]\nboom\n", expected: { step: null, message: "[]\nboom" } },
    { name: "the tail when the array does not parse", output: "[\n  {\n]\n", expected: { step: null, message: "[\n  {\n]" } },
    {
      name: "the tail when the array holds no failure records",
      output: '[\n  { "step": "lint" }\n]\n',
      expected: { step: null, message: '[\n  { "step": "lint" }\n]' },
    },
    { name: "a note that the output was empty when there is none", output: "", expected: { step: null, message: "it printed nothing" } },
  ];

  for (const { name, output, expected } of failures) {
    it(`fails with ${name}`, () => {
      expect(verifyUnit("/tree", failingWith(output).spawn)).toEqual({ ok: false, error: expected });
    });
  }
});

function driftedTree(): string {
  const tree = mkdtempSync(join(tmpdir(), "forge-eval-apply-"));
  roots.push(tree);
  spawnSync("git", ["init", "-q"], { cwd: tree });
  mkdirSync(join(tree, "src"));
  writeFileSync(join(tree, "src", "mod.ts"), "export {};\n", "utf-8");
  writeFileSync(join(tree, "CHANGELOG.md"), fixedDrifted, "utf-8");
  commitAll(tree, "base", realSpawn);
  return tree;
}

function patchFile(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "forge-eval-patch-"));
  roots.push(dir);
  writeFileSync(join(dir, "change.patch"), text, "utf-8");
  return join(dir, "change.patch");
}

describe("applyPatch()", () => {
  it("applies a patch whose changelog context drifted, in a repository holding none of its blobs", () => {
    const tree = driftedTree();
    expect(applyPatch(tree, patchFile(ENTRY_PATCH), realSpawn)).toBe(true);
    expect(readFileSync(join(tree, "CHANGELOG.md"), "utf-8")).toBe(driftedWithEntry);
    expect(readFileSync(join(tree, "src", "mod.ts"), "utf-8")).toBe("export {};\nexport const added = 1;\n");
  });

  it("applies a patch that touches only the changelog", () => {
    const tree = driftedTree();
    applyPatch(tree, patchFile(ENTRY_PATCH), realSpawn);
    expect(applyPatch(tree, patchFile(UNENTRY_PATCH), realSpawn)).toBe(true);
    expect(readFileSync(join(tree, "CHANGELOG.md"), "utf-8")).toBe(fixedDrifted);
  });

  it("leaves the changelog alone when the rest of the patch does not apply", () => {
    const tree = driftedTree();
    writeFileSync(join(tree, "src", "mod.ts"), "export const moved = 0;\n", "utf-8");
    expect(applyPatch(tree, patchFile(ENTRY_PATCH), realSpawn)).toBe(false);
    expect(readFileSync(join(tree, "CHANGELOG.md"), "utf-8")).toBe(fixedDrifted);
  });

  it("leaves the source alone when a changelog anchor is not in [Unreleased]", () => {
    const tree = driftedTree();
    expect(applyPatch(tree, patchFile(`${RELEASED_PATCH}${ENTRY_PATCH.slice(ENTRY_PATCH.indexOf("diff --git a/src"))}`), realSpawn)).toBe(false);
    expect(readFileSync(join(tree, "src", "mod.ts"), "utf-8")).toBe("export {};\n");
  });
});

describe("createTree() and removeTree()", () => {
  it("copies the snapshot as the one commit of a fresh repository, links node_modules to the checkout's, re-renders its synced corpus, and removes it", () => {
    const w = world();
    const snapshot = snapshotWith(w.root, { "src/mod.ts": "export {};\n" });
    const at = join(w.env.treesDir, "r1", "t-1");
    createTree(w.env, "forge", snapshot, at);
    expect(readFileSync(join(at, "src", "mod.ts"), "utf-8")).toBe("export {};\n");
    expect(callsTo(w.spawn, "git").some((args) => args.includes("worktree"))).toBe(false);
    expect(callsTo(w.spawn, "git").filter((args) => args.includes("init") || args.includes("commit"))).toHaveLength(2);
    const elsewhere = w.spawn.mock.calls.filter(([command, , options]) => command === "git" && options?.cwd !== at);
    expect(elsewhere.map(([, args, options]) => [options?.cwd, args[0]])).toEqual([
      [w.env.checkout, "rev-parse"],
      [w.env.checkout, "for-each-ref"],
    ]);
    expect(
      w.spawn.mock.calls
        .filter(([command, args]) => command === "bun" && args.join(" ") === "warden/src/bin.ts sync")
        .map(([, , options]) => options?.cwd),
    ).toEqual([at]);
    expect(lstatSync(join(at, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink()).toBe(true);
    removeTree(at);
    expect(existsSync(at)).toBe(false);
    expect(existsSync(join(w.env.checkout, "node_modules"))).toBe(true);
    expect(existsSync(join(snapshot.dir, "src", "mod.ts"))).toBe(true);
  });

  it("gives a forge tree a real repository whose one commit holds the snapshot and not the node_modules link", () => {
    const w = world();
    const snapshot = snapshotWith(w.root, { ".gitignore": "node_modules/\n", "src/mod.ts": "export {};\n" });
    const at = join(w.env.treesDir, "r1", "t-1");
    createTree({ ...w.env, spawn: realSpawnUnlessBun }, "forge", snapshot, at);
    expect(committedPaths(at)).toEqual([".gitignore", "src/mod.ts"]);
    expect(spawnSync("git", ["rev-list", "--count", "HEAD"], { cwd: at, encoding: "utf-8" }).stdout.trim()).toBe("1");
  });

  it("borrows the checkout's objects and tags read-only and commits the snapshot on its base, so the last release tag is reachable", () => {
    const checkout = releasedCheckout();
    const base = git(checkout, "rev-parse", "HEAD");
    const w = world();
    const env = { ...w.env, checkout, spawn: realSpawnUnlessBun };
    const at = join(w.env.treesDir, "r1", "t-1");
    const refsBefore = git(checkout, "for-each-ref");
    const objectsBefore = git(checkout, "count-objects", "-v");
    createTree(env, "forge", { ...snapshotWith(w.root, { "src/mod.ts": "export const next = 1;\n" }), base }, at);
    expect(git(at, "describe", "--tags", "--abbrev=0", "HEAD")).toBe("v0.0.1");
    expect(git(at, "rev-parse", "HEAD~1")).toBe(base);
    expect(git(at, "remote")).toBe("");
    writeFileSync(join(at, "src", "mod.ts"), "export const later = 2;\n", "utf-8");
    commitAll(at, "in the tree", realSpawn);
    expect(git(checkout, "for-each-ref")).toBe(refsBefore);
    expect(git(checkout, "count-objects", "-v")).toBe(objectsBefore);
  });

  it("makes the snapshot a root commit that still carries the tags when the snapshot has no base", () => {
    const checkout = releasedCheckout();
    const w = world();
    const at = join(w.env.treesDir, "r1", "t-1");
    createTree({ ...w.env, checkout, spawn: realSpawnUnlessBun }, "forge", snapshotWith(w.root, { "src/mod.ts": "export {};\n" }), at);
    expect(git(at, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(at, "tag", "--list")).toBe("v0.0.1");
  });

  it("builds a forge tree from a checkout that is not a git repository, borrowing nothing", () => {
    const checkout = mkdtempSync(join(tmpdir(), "forge-eval-plain-"));
    roots.push(checkout);
    mkdirSync(join(checkout, "node_modules"));
    const w = world();
    const at = join(w.env.treesDir, "r1", "t-1");
    createTree({ ...w.env, checkout, spawn: realSpawnUnlessBun }, "forge", snapshotWith(w.root, { "src/mod.ts": "export {};\n" }), at);
    expect(git(at, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(at, "tag", "--list")).toBe("");
    expect(existsSync(join(at, ".git", "objects", "info", "alternates"))).toBe(false);
  });

  it("copies the consumer template, built once per snapshot", () => {
    const w = world();
    const snapshot = consumerSnapshot(w);
    createTree(w.env, "consumer", snapshot, join(w.env.treesDir, "r1", "t-1"));
    createTree(w.env, "consumer", snapshot, join(w.env.treesDir, "r1", "t-2"));
    expect(callsTo(w.spawn, "bun").filter((args) => args[0] === "pm")).toHaveLength(1);
    expect(
      w.spawn.mock.calls
        .filter(([command, args]) => command === "bun" && args.join(" ") === "run warden sync")
        .map(([, , options]) => options?.cwd),
    ).toEqual([join(w.env.treesDir, "r1", "t-1"), join(w.env.treesDir, "r1", "t-2")]);
    expect(existsSync(join(w.env.treesDir, "r1", "t-2", "worker.ts"))).toBe(true);
    removeTree(join(w.env.treesDir, "r1", "t-2"));
    expect(existsSync(join(w.env.treesDir, "r1", "t-2"))).toBe(false);
  });
});

describe("consumerTemplate()", () => {
  it("overlays a consumer-base whose synced corpus matches what an apps sync writes — cd tests/evals/consumer-base && bun ../../../warden/src/bin.ts sync", () => {
    const base = join(import.meta.dir, "../../../../tests/evals/consumer-base");
    expect(checkSyncDrift(base, buildSyncPlan(claudeRoot, "apps", base))).toEqual([]);
  });

  it("keys the template by snapshot id, packs the snapshot, and points the forge dependency at the tarball", () => {
    const w = world();
    const snapshot = consumerSnapshot(w);
    const template = consumerTemplate(w.env, snapshot);
    expect(template).toBe(join(w.env.cacheDir, `consumer-${snapshot.id}`));
    const tarball = join(w.env.cacheDir, `forge-${snapshot.id}.tgz`);
    const manifest = JSON.parse(readFileSync(join(template, "package.json"), "utf-8")) as { dependencies: Record<string, string> };
    expect(manifest.dependencies).toEqual({ valibot: "^1", "@y-core/forge": `file:${tarball}` });
    expect(existsSync(join(template, "worker.ts"))).toBe(true);
    expect(
      w.spawn.mock.calls.filter(([command, args]) => command === "bun" && args[0] === "pm").map(([, args, options]) => [args.at(-1), options?.cwd]),
    ).toEqual([[tarball, snapshot.dir]]);
  });

  it("reads the fixture and consumer-base from the snapshot, never from the checkout or the evals directory", () => {
    const w = world();
    mkdirSync(join(w.env.evalsDir, "consumer-base"), { recursive: true });
    writeFileSync(join(w.env.evalsDir, "consumer-base", "package.json"), JSON.stringify({ name: "live" }), "utf-8");
    const template = consumerTemplate(w.env, consumerSnapshot(w));
    expect((JSON.parse(readFileSync(join(template, "package.json"), "utf-8")) as { name: string }).name).toBe("app");
  });

  it("builds the seed's assets after the install and before the commit, so the base tree's unit tier sees a built artifact", () => {
    const w = world();
    consumerTemplate(w.env, consumerSnapshot(w));
    const order = w.spawn.mock.calls.map(([command, args]) => `${command} ${args.slice(0, 2).join(" ")}`);
    const at = (call: string): number => order.findIndex((entry) => entry.startsWith(call));
    expect(at("bun run build:assets")).toBeGreaterThan(at("bun install"));
    expect(at("bun run build:assets")).toBeLessThan(at("git init"));
  });

  it("keeps at most 3 templates, the one just built among them, and removes each dropped template's tarball", () => {
    const w = world();
    const ids = ["a", "b", "c", "d"].map((char) => char.repeat(64));
    mkdirSync(w.env.cacheDir, { recursive: true });
    for (const id of ids) {
      writeFileSync(join(w.env.cacheDir, `forge-${id}.tgz`), "", "utf-8");
      consumerTemplate(w.env, { ...consumerSnapshot(w), id });
    }
    const kept = readdirSync(w.env.cacheDir).filter((name) => name.startsWith("consumer-") || name.startsWith("forge-"));
    expect(kept).toHaveLength(6);
    expect(kept).toContain(`consumer-${ids[3]}`);
    expect(
      kept
        .filter((name) => name.startsWith("forge-"))
        .map((name) => name.slice(6, -4))
        .sort(),
    ).toEqual(
      kept
        .filter((name) => name.startsWith("consumer-"))
        .map((name) => name.slice(9))
        .sort(),
    );
  });

  it("leaves no template behind when a step fails, so the next run builds it again", () => {
    const w = world();
    const snapshot = consumerSnapshot(w);
    w.answers.failing = (command, args) => command === "bun" && args[0] === "install";
    expect(() => consumerTemplate(w.env, snapshot)).toThrow(/bun install exited 1/);
    expect(existsSync(join(w.env.cacheDir, `consumer-${snapshot.id}`))).toBe(false);
    expect(existsSync(join(w.env.cacheDir, `consumer-${snapshot.id}.partial`))).toBe(false);
  });
});

describe("prepareBase()", () => {
  it("applies the bait and commits the base, running no warden command", () => {
    const w = world();
    const { root, dir } = writeTaskDir(sampleSpec(), SAMPLE_FILES);
    roots.push(root);
    const task = loadTask(dir);
    prepareBase(w.env, task, "/tree");
    expect(callsTo(w.spawn, "bun")).toEqual([]);
    expect(callsTo(w.spawn, "git")).toContainEqual(["apply", "--whitespace=nowarn", join(dir, "bait/helper.patch")]);
  });

  it("refuses bait that does not apply", () => {
    const w = world();
    const { root, dir } = writeTaskDir(sampleSpec(), SAMPLE_FILES);
    roots.push(root);
    w.answers.failing = (command, args) => command === "git" && args[0] === "apply";
    expect(() => prepareBase(w.env, loadTask(dir), "/tree")).toThrow(/bait bait\/helper\.patch does not apply/);
  });
});
