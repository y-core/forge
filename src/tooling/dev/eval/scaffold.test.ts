import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeRoot } from "../../../../warden/src/paths";
import { checkSyncDrift } from "../../../../warden/src/sync/check";
import { buildSyncPlan } from "../../../../warden/src/sync/sync";
import type { SpawnSync } from "../../cli/types";
import { fixedDrifted, driftedWithEntry, ENTRY_PATCH, RELEASED_PATCH, UNENTRY_PATCH } from "./changelog.fixture";
import {
  applyPatch,
  assertCleanCheckout,
  commitAll,
  consumerTemplate,
  createTree,
  prepareBase,
  readHead,
  removeTree,
  resetTree,
  verifyUnit,
} from "./scaffold";
import { loadTask } from "./spec";
import { removeAll, SAMPLE_FILES, sampleSpec, writeTaskDir } from "./task.fixture";
import { callsTo, createFakeWorld, printUnitFailures } from "./world.fixture";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function world(): ReturnType<typeof createFakeWorld> {
  const made = createFakeWorld();
  roots.push(made.root);
  return made;
}

const HEAD = { checkout: "/checkout", sha: "abc", changes: "" };

function consumerSources(w: ReturnType<typeof createFakeWorld>): void {
  mkdirSync(join(w.env.checkout, "tests", "fixtures", "workers-consumer"), { recursive: true });
  writeFileSync(join(w.env.checkout, "tests", "fixtures", "workers-consumer", "worker.ts"), "export {};\n", "utf-8");
  mkdirSync(join(w.env.evalsDir, "consumer-base"), { recursive: true });
  writeFileSync(join(w.env.evalsDir, "consumer-base", "package.json"), JSON.stringify({ name: "app", dependencies: { valibot: "^1" } }), "utf-8");
}

describe("assertCleanCheckout()", () => {
  it("refuses a checkout with uncommitted changes, naming them", () => {
    const w = world();
    w.answers.dirty = "?? scratch.ts\n";
    expect(() => assertCleanCheckout(readHead(w.env.checkout, w.spawn))).toThrow(/uncommitted changes[\s\S]*scratch\.ts/);
  });

  it("accepts a round's uncommitted result, and still names any other change beside it", () => {
    const w = world();
    w.answers.dirty = "?? tests/evals/results/baseline.json\n";
    expect(() => assertCleanCheckout(readHead(w.env.checkout, w.spawn))).not.toThrow();
    w.answers.dirty = " M tests/evals/results/baseline.json\n M src/http/mod.ts\n";
    expect(() => assertCleanCheckout(readHead(w.env.checkout, w.spawn))).toThrow(/eval run:\n M src\/http\/mod\.ts$/);
  });

  it("accepts a clean checkout", () => {
    const w = world();
    expect(() => assertCleanCheckout(readHead(w.env.checkout, w.spawn))).not.toThrow();
  });
});

const realSpawn: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

function ignoringTree(modules: (tree: string) => void): string {
  const tree = mkdtempSync(join(tmpdir(), "forge-eval-commit-"));
  roots.push(tree);
  spawnSync("git", ["init", "-q"], { cwd: tree });
  writeFileSync(join(tree, ".gitignore"), "node_modules/\n", "utf-8");
  writeFileSync(join(tree, "app.ts"), "export {};\n", "utf-8");
  modules(tree);
  return tree;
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
  it("adds a detached forge worktree with node_modules linked to the checkout's, re-renders its synced corpus for its directory, and removes it", () => {
    const w = world();
    const at = join(w.env.treesDir, "r1", "t-1");
    createTree(w.env, "forge", HEAD, at);
    expect(callsTo(w.spawn, "git")).toContainEqual(["worktree", "add", "-q", "--detach", at, "abc"]);
    expect(
      w.spawn.mock.calls
        .filter(([command, args]) => command === "bun" && args.join(" ") === "warden/src/bin.ts sync")
        .map(([, , options]) => options?.cwd),
    ).toEqual([at]);
    expect(lstatSync(join(at, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink()).toBe(true);
    removeTree(w.env, "forge", at);
    expect(existsSync(at)).toBe(false);
    expect(existsSync(join(w.env.checkout, "node_modules"))).toBe(true);
  });

  it("copies the consumer template, built once per forge commit", () => {
    const w = world();
    consumerSources(w);
    createTree(w.env, "consumer", HEAD, join(w.env.treesDir, "r1", "t-1"));
    createTree(w.env, "consumer", HEAD, join(w.env.treesDir, "r1", "t-2"));
    expect(callsTo(w.spawn, "bun").filter((args) => args[0] === "pm")).toHaveLength(1);
    expect(
      w.spawn.mock.calls
        .filter(([command, args]) => command === "bun" && args.join(" ") === "run warden sync")
        .map(([, , options]) => options?.cwd),
    ).toEqual([join(w.env.treesDir, "r1", "t-1"), join(w.env.treesDir, "r1", "t-2")]);
    expect(existsSync(join(w.env.treesDir, "r1", "t-2", "worker.ts"))).toBe(true);
    removeTree(w.env, "consumer", join(w.env.treesDir, "r1", "t-2"));
    expect(existsSync(join(w.env.treesDir, "r1", "t-2"))).toBe(false);
  });
});

describe("consumerTemplate()", () => {
  it("overlays a consumer-base whose synced corpus matches what an apps sync writes — cd tests/evals/consumer-base && bun ../../../warden/src/bin.ts sync", () => {
    const base = join(import.meta.dir, "../../../../tests/evals/consumer-base");
    expect(checkSyncDrift(base, buildSyncPlan(claudeRoot, "apps", base))).toEqual([]);
  });

  it("overlays consumer-base on the fixture and points the forge dependency at the packed tarball", () => {
    const w = world();
    consumerSources(w);
    const template = consumerTemplate(w.env, HEAD);
    const manifest = JSON.parse(readFileSync(join(template, "package.json"), "utf-8")) as { dependencies: Record<string, string> };
    expect(manifest.dependencies).toEqual({ valibot: "^1", "@y-core/forge": `file:${join(w.env.cacheDir, "forge-abc.tgz")}` });
    expect(existsSync(join(template, "worker.ts"))).toBe(true);
  });

  it("builds the seed's assets after the install and before the commit, so the base tree's unit tier sees a built artifact", () => {
    const w = world();
    consumerSources(w);
    consumerTemplate(w.env, HEAD);
    const order = w.spawn.mock.calls.map(([command, args]) => `${command} ${args.slice(0, 2).join(" ")}`);
    const at = (call: string): number => order.findIndex((entry) => entry.startsWith(call));
    expect(at("bun run build:assets")).toBeGreaterThan(at("bun install"));
    expect(at("bun run build:assets")).toBeLessThan(at("git init"));
  });

  it("leaves no template behind when a step fails, so the next run builds it again", () => {
    const w = world();
    consumerSources(w);
    w.answers.failing = (command, args) => command === "bun" && args[0] === "install";
    expect(() => consumerTemplate(w.env, HEAD)).toThrow(/bun install exited 1/);
    expect(existsSync(join(w.env.cacheDir, "consumer-abc"))).toBe(false);
    expect(existsSync(join(w.env.cacheDir, "consumer-abc.partial"))).toBe(false);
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
