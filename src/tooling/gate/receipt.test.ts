import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { version } from "bun";

import { worktreeHash } from "../cli/worktree";
import { cloneWorktree, worktreeFixture } from "../cli/worktree.fixture";
import { gateFixtureRoot } from "./checks/gate.fixture";
import { createCheckResult } from "./finding";
import { findPass, installedForgeDigest, isForgePackage, readGreenTier, readReceipt, readStamps, recordRun, stepTableDigest } from "./receipt";
import { createTierRef, resolveTiers } from "./tiers";
import type { ReceiptKey, Step, StepTiers } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(...args: Parameters<typeof gateFixtureRoot>): string {
  const root = gateFixtureRoot(...args);
  roots.push(root);
  return root;
}

function worktreeRoot(...args: Parameters<typeof worktreeFixture>): string {
  const root = worktreeFixture(...args);
  roots.push(root);
  return root;
}

const template = worktreeRoot();

function worktreeClone(): string {
  const root = cloneWorktree(template);
  roots.push(root);
  return root;
}

const TREE = "a".repeat(40);
const OTHER = "b".repeat(40);
const RECEIPT_FILE = "forge-verify-receipt.json";
const RECEIPT_PATH = `.git/${RECEIPT_FILE}`;
const ROOT = "/repo/apps/a";
const KEY: ReceiptKey = { tree: TREE, root: ROOT, table: "d".repeat(64), forge: "e".repeat(64), bun: "1.5.0" };

const treeOf = (index: number): string => index.toString(16).padStart(40, "0");

function status(root: string): string {
  return spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf-8" }).stdout ?? "";
}

function writeRaw(root: string, record: unknown): void {
  writeFileSync(join(root, RECEIPT_PATH), typeof record === "string" ? record : JSON.stringify(record));
}

function blockWrites(root: string): void {
  mkdirSync(join(root, `${RECEIPT_PATH}.${process.pid}.tmp`));
}

describe("recordRun() and readReceipt()", () => {
  it("read back each step's pass and the tier, under the key they were recorded with", () => {
    const root = worktreeClone();
    const passed = { typecheck: {}, "red-proof": { base: OTHER }, "db:lint": { stamp: "0.8.18" }, test: { carriedFrom: OTHER } };

    expect(recordRun(root, KEY, { passed, tier: "runtime" })).toBe(true);
    expect(readReceipt(root, KEY)).toEqual({ ...KEY, tier: "runtime", steps: passed });
  });

  it("read a record in the documented shape", () => {
    const root = worktreeClone();
    writeRaw(root, { receipts: [{ ...KEY, tier: "unit", steps: { lint: {} } }], stamps: { [ROOT]: { "db:lint": "0.8.18" } } });

    expect([readReceipt(root, KEY), readStamps(root, ROOT)]).toEqual([{ ...KEY, tier: "unit", steps: { lint: {} } }, { "db:lint": "0.8.18" }]);
  });

  it("accept a 64-hex tree, as a SHA-256 repository writes", () => {
    const root = worktreeClone();
    const key = { ...KEY, tree: "c".repeat(64) };
    recordRun(root, key, { passed: { lint: {} } });

    expect(readReceipt(root, key)?.steps).toEqual({ lint: {} });
  });

  const others: { part: keyof ReceiptKey; value: string }[] = [
    { part: "tree", value: OTHER },
    { part: "root", value: "/repo/apps/b" },
    { part: "table", value: "f".repeat(64) },
    { part: "forge", value: "f".repeat(64) },
    { part: "bun", value: "1.5.1" },
  ];
  it.each(others)("keep a receipt under another $part apart", ({ part, value }) => {
    const root = worktreeClone();
    const other = { ...KEY, [part]: value };
    recordRun(root, KEY, { passed: { lint: {} } });
    const before = readReceipt(root, other);
    recordRun(root, other, { passed: { test: {} } });

    expect([before, readReceipt(root, KEY)?.steps, readReceipt(root, other)?.steps]).toEqual([undefined, { lint: {} }, { test: {} }]);
  });

  it("read nothing where nothing was recorded, and outside a git work tree", () => {
    expect([readReceipt(worktreeClone(), KEY), readReceipt(fixtureRoot(), KEY)]).toEqual([undefined, undefined]);
  });
});

describe("readReceipt() — a record it cannot trust", () => {
  const malformed: { name: string; bad: Record<string, unknown> }[] = [
    { name: "an unknown tier", bad: { tier: "full" } },
    { name: "a non-hex tree", bad: { tree: "z".repeat(40) } },
    { name: "an empty root", bad: { root: "" } },
    { name: "a non-hex table digest", bad: { table: "z".repeat(64) } },
    { name: "a non-hex forge digest", bad: { forge: "z".repeat(64) } },
    { name: "a bun version that is no string", bad: { bun: 1 } },
    { name: "steps as an array", bad: { steps: [{}] } },
    { name: "no steps", bad: { steps: undefined } },
    { name: "a pass that is no object", bad: { steps: { lint: true } } },
    { name: "a null pass", bad: { steps: { lint: null } } },
    { name: "a base in an array", bad: { steps: { lint: { base: [OTHER] } } } },
    { name: "a non-hex base", bad: { steps: { lint: { base: "HEAD" } } } },
    { name: "a stamp that is no string", bad: { steps: { lint: { stamp: 1 } } } },
    { name: "a red label that is no string", bad: { red: [1] } },
    { name: "red labels in no array", bad: { red: "test" } },
    { name: "a non-hex carriedFrom", bad: { steps: { lint: { carriedFrom: "HEAD" } } } },
  ];
  it.each(malformed)("drops a receipt with $name and keeps the one beside it", ({ bad }) => {
    const root = worktreeClone();
    const good = { ...KEY, table: "1".repeat(64), steps: { lint: {} } };
    const broken = { ...KEY, tier: "unit", steps: { lint: {} }, ...bad };
    writeRaw(root, { receipts: [broken, good], stamps: {} });

    expect([readReceipt(root, broken as unknown as ReceiptKey), readReceipt(root, good)?.steps]).toEqual([undefined, { lint: {} }]);
  });

  const unreadable: { name: string; record: unknown }[] = [
    { name: "malformed JSON", record: "{not json" },
    { name: "null", record: "null" },
    { name: "an array", record: [] },
    { name: "receipts that are no array", record: { receipts: { ...KEY, steps: { lint: {} } }, stamps: {} } },
    { name: "the shape one whole run was recorded in", record: { ...KEY, tier: "push", labels: ["lint"], stamps: { "db:lint": "0.8.17" } } },
  ];
  it.each(unreadable)("reads $name as none, and records over it", ({ record }) => {
    const root = worktreeClone();
    writeRaw(root, record);
    const before = [readReceipt(root, KEY), readStamps(root, ROOT), readGreenTier(root, ROOT, TREE)];
    recordRun(root, KEY, { passed: { lint: {} } });

    expect([before, readReceipt(root, KEY)?.steps]).toEqual([[undefined, undefined, undefined], { lint: {} }]);
  });

  it.each([
    ["that are no strings", { [ROOT]: { "db:lint": 1 } }],
    ["in one string", { [ROOT]: "1" }],
    ["left out", undefined],
  ])("reads stamps %s as none, and the receipts beside them", (_name, stamps) => {
    const root = worktreeClone();
    writeRaw(root, { receipts: [null, { ...KEY, steps: { lint: {} } }], stamps });

    expect([readStamps(root, ROOT), readReceipt(root, KEY)?.steps]).toEqual([undefined, { lint: {} }]);
  });
});

describe("recordRun() — merging into the receipt on record", () => {
  it("adds the new passes to the old ones, the newer pass of one step standing", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { lint: {}, "red-proof": { base: TREE } } });
    recordRun(root, KEY, { passed: { test: {}, "red-proof": { base: OTHER } } });

    expect(readReceipt(root, KEY)?.steps).toEqual({ lint: {}, test: {}, "red-proof": { base: OTHER } });
  });

  it.each([
    ["static", "push"],
    ["push", "static"],
  ] as const)("keeps the higher tier of a green %s run and then a green %s one", (first, second) => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { lint: {} }, tier: first });
    recordRun(root, KEY, { passed: { lint: {} }, tier: second });

    expect(readReceipt(root, KEY)?.tier).toBe("push");
  });

  it("keeps the tier through a run that was neither green nor red, as one that skipped a step", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { lint: {} }, tier: "unit" });
    recordRun(root, KEY, { passed: { lint: {} } });

    expect(readReceipt(root, KEY)?.tier).toBe("unit");
  });

  it("keeps the 20 newest receipts", () => {
    const root = worktreeClone();
    for (let index = 0; index < 21; index++) recordRun(root, { ...KEY, tree: treeOf(index) }, { passed: { lint: {} } });
    const kept = Array.from({ length: 21 }, (_, index) => readReceipt(root, { ...KEY, tree: treeOf(index) }) !== undefined);

    expect(kept).toEqual([false, ...Array.from({ length: 20 }, () => true)]);
  });
});

describe("recordRun() — the order of the receipts", () => {
  it("moves the receipt it records on to the front, so the cap drops the one used longest ago", () => {
    const root = worktreeClone();
    for (let index = 0; index < 20; index++) recordRun(root, { ...KEY, tree: treeOf(index) }, { passed: { lint: {} } });
    for (const index of [0, 20]) recordRun(root, { ...KEY, tree: treeOf(index) }, { passed: { test: {} } });

    expect([0, 1, 2].map((index) => readReceipt(root, { ...KEY, tree: treeOf(index) })?.steps)).toEqual([
      { lint: {}, test: {} },
      undefined,
      { lint: {} },
    ]);
  });
});

describe("recordRun() — a red step", () => {
  it("loses its pass, its stamp and the receipt's tier, while the passes before it are recorded", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { lint: {}, "db:lint": { stamp: "1" }, "db:types": { stamp: "1" } }, tier: "push" });

    expect(recordRun(root, KEY, { passed: { test: {} }, failed: "db:lint" })).toBe(true);
    expect(readReceipt(root, KEY)).toEqual({ ...KEY, steps: { lint: {}, "db:types": { stamp: "1" }, test: {} }, red: ["db:lint"] });
    expect(readStamps(root, ROOT)).toEqual({ "db:types": "1" });
  });

  it("stays named as red through later runs until it passes, and is named once", () => {
    const root = worktreeClone();
    const reds = [
      { passed: {}, failed: "test" },
      { passed: {}, failed: "test" },
      { passed: { lint: {} }, failed: "e2e" },
      { passed: { test: {} } },
      { passed: { e2e: {} } },
    ].map((judged) => {
      recordRun(root, KEY, judged);
      return readReceipt(root, KEY)?.red;
    });

    expect(reds).toEqual([["test"], ["test"], ["test", "e2e"], ["e2e"], undefined]);
  });

  it("leaves another tree's pass and another root's stamp of the same label", () => {
    const root = worktreeClone();
    const [tree, app] = [
      { ...KEY, tree: OTHER },
      { ...KEY, root: "/repo/apps/b" },
    ];
    for (const key of [KEY, tree, app]) recordRun(root, key, { passed: { "db:lint": { stamp: "1" } }, tier: "push" });
    recordRun(root, KEY, { passed: {}, failed: "db:lint" });

    expect([readReceipt(root, tree)?.steps, readReceipt(root, tree)?.tier]).toEqual([{ "db:lint": { stamp: "1" } }, "push"]);
    expect([readStamps(root, ROOT) ?? {}, readStamps(root, "/repo/apps/b")]).toEqual([{}, { "db:lint": "1" }]);
  });

  it("removes the whole record when it cannot be rewritten, so no stale pass stands", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { lint: {} }, tier: "push" });
    blockWrites(root);

    expect([recordRun(root, KEY, { passed: {}, failed: "lint" }), existsSync(join(root, RECEIPT_PATH))]).toEqual([true, false]);
  });

  it("answers false when the record can be neither rewritten nor removed", () => {
    const root = worktreeClone();
    mkdirSync(join(root, RECEIPT_PATH, "held"), { recursive: true });

    expect(recordRun(root, KEY, { passed: {}, failed: "lint" })).toBe(false);
  });
});

describe("recordRun() — the file it writes", () => {
  it("leaves the standing passes and answers true when a run with no red step cannot be written", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { lint: {} }, tier: "unit" });
    blockWrites(root);

    expect(recordRun(root, KEY, { passed: { test: {} }, tier: "push" })).toBe(true);
    expect(readReceipt(root, KEY)).toEqual({ ...KEY, tier: "unit", steps: { lint: {} } });
  });

  it("changes neither the tree hash nor git status, and is the only file added to the git directory", () => {
    const root = worktreeRoot({ "a.txt": "alpha\n" });
    const [hash, before, entries] = [worktreeHash(root), status(root), readdirSync(join(root, ".git"))];
    recordRun(root, KEY, { passed: { lint: {} } });

    expect([worktreeHash(root), status(root)]).toEqual([hash, before]);
    expect(readdirSync(join(root, ".git")).filter((name) => !entries.includes(name))).toEqual([RECEIPT_FILE]);
  });

  it("writes nothing outside a git work tree, where no pass can stand", () => {
    const root = fixtureRoot();

    expect([recordRun(root, KEY, { passed: {}, failed: "lint" }), readdirSync(root)]).toEqual([true, []]);
  });

  it("holds the documented shape, the newest receipt first", () => {
    const root = worktreeClone();
    const newer = { ...KEY, tree: OTHER };
    recordRun(root, KEY, { passed: { lint: {} }, tier: "unit" });
    recordRun(root, newer, { passed: { "db:lint": { stamp: "2" } } });

    expect(JSON.parse(readFileSync(join(root, RECEIPT_PATH), "utf-8"))).toEqual({
      receipts: [
        { ...newer, steps: { "db:lint": { stamp: "2" } } },
        { ...KEY, tier: "unit", steps: { lint: {} } },
      ],
      stamps: { [ROOT]: { "db:lint": "2" } },
    });
  });
});

describe("findPass()", () => {
  it("answers a label's own pass, and nothing for one that only names a member every object has", () => {
    const receipt = { ...KEY, steps: { lint: {} } };

    expect([findPass(receipt, "lint"), findPass(receipt, "constructor"), findPass(undefined, "lint")]).toEqual([{}, undefined, undefined]);
  });
});

describe("readGreenTier()", () => {
  const CURRENT: ReceiptKey = { ...KEY, forge: installedForgeDigest(), bun: version };

  it("answers the tier a run ended green at, for its own root and tree alone", () => {
    const root = worktreeClone();
    recordRun(root, CURRENT, { passed: { lint: {} }, tier: "push" });

    expect([readGreenTier(root, ROOT, TREE), readGreenTier(root, "/repo/apps/b", TREE), readGreenTier(root, ROOT, OTHER)]).toEqual([
      "push",
      undefined,
      undefined,
    ]);
  });

  it("answers undefined where no run was green, where a red step took the tier, and where nothing is recorded", () => {
    const [skipped, red] = [worktreeClone(), worktreeClone()];
    recordRun(skipped, CURRENT, { passed: { lint: {} } });
    recordRun(red, CURRENT, { passed: { lint: {} }, tier: "push" });
    recordRun(red, CURRENT, { passed: {}, failed: "test" });

    expect([skipped, red, worktreeClone(), fixtureRoot()].map((root) => readGreenTier(root, ROOT, TREE))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("readGreenTier() — which receipt answers", () => {
  const CURRENT: ReceiptKey = { ...KEY, forge: installedForgeDigest(), bun: version };

  it.each([
    ["forge", { forge: KEY.forge }],
    ["Bun", { bun: "0.0.1" }],
  ])("is not one another %s recorded, though it is the newest", (_name, part) => {
    const [alone, beside] = [worktreeClone(), worktreeClone()];
    recordRun(alone, { ...CURRENT, ...part }, { passed: {}, tier: "push" });
    recordRun(beside, CURRENT, { passed: {}, tier: "unit" });
    recordRun(beside, { ...CURRENT, ...part }, { passed: {}, tier: "push" });

    expect([readGreenTier(alone, ROOT, TREE), readGreenTier(beside, ROOT, TREE)]).toEqual([undefined, "unit"]);
  });

  it("is the newest table's, never falling through to an older green one", () => {
    const root = worktreeClone();
    const edited = { ...CURRENT, table: "f".repeat(64) };
    recordRun(root, CURRENT, { passed: {}, tier: "push" });
    recordRun(root, edited, { passed: {}, tier: "unit" });
    const green = readGreenTier(root, ROOT, TREE);
    recordRun(root, edited, { passed: {}, failed: "lint" });

    expect([green, readGreenTier(root, ROOT, TREE)]).toEqual(["unit", undefined]);
  });
});

describe("readStamps()", () => {
  it("answers each root's last passing stamps, across trees and tables", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { "db:lint": { stamp: "1" }, "db:types": { stamp: "1" }, lint: {} } });
    recordRun(root, { ...KEY, tree: OTHER, table: "f".repeat(64) }, { passed: { "db:lint": { stamp: "2" } } });
    recordRun(root, { ...KEY, root: "/repo/apps/b" }, { passed: { digests: { stamp: "3" } } });

    expect([readStamps(root, ROOT), readStamps(root, "/repo/apps/b"), readStamps(root, "/repo/apps/c")]).toEqual([
      { "db:lint": "2", "db:types": "1" },
      { digests: "3" },
      undefined,
    ]);
  });

  it("takes no stamp from a carried pass, whose step did not run", () => {
    const root = worktreeClone();
    recordRun(root, KEY, { passed: { suite: { stamp: "2" } } });
    recordRun(root, { ...KEY, tree: OTHER }, { passed: { suite: { stamp: "1", carriedFrom: TREE }, never: { stamp: "1", carriedFrom: TREE } } });

    expect(readStamps(root, ROOT)).toEqual({ suite: "2" });
  });
});

describe("installedForgeDigest()", () => {
  const PACKAGE = { "package.json": "{}\n", "src/a.ts": "export const a = 1;\n", "warden/b.ts": "export const b = 1;\n" };

  it("is the same for the same files, and changes with a source file or the manifest", () => {
    const digest = installedForgeDigest(fixtureRoot(PACKAGE));

    expect(installedForgeDigest(fixtureRoot(PACKAGE))).toBe(digest);
    expect(installedForgeDigest(fixtureRoot({ ...PACKAGE, "src/a.ts": "export const a = 2;\n" }))).not.toBe(digest);
    expect(installedForgeDigest(fixtureRoot({ ...PACKAGE, "warden/c.ts": "" }))).not.toBe(digest);
    expect(installedForgeDigest(fixtureRoot({ ...PACKAGE, "package.json": '{ "version": "2" }\n' }))).not.toBe(digest);
  });

  it("reads neither a nested node_modules nor a directory outside the package's sources", () => {
    const digest = installedForgeDigest(fixtureRoot(PACKAGE));

    expect(installedForgeDigest(fixtureRoot({ ...PACKAGE, "src/node_modules/x/i.js": "1" }))).toBe(digest);
    expect(installedForgeDigest(fixtureRoot({ ...PACKAGE, "tests/t.ts": "1" }))).toBe(digest);
  });

  const SECTIONS = "config/changelog-sections.json";
  const RELEASED = { ...PACKAGE, "package.json": '{ "version": "2" }\n', "CHANGELOG.md": "new\n", [SECTIONS]: '{ "2": "0" }\n' };
  const { "package.json": _manifest, ...WITHOUT_MANIFEST } = PACKAGE;

  const packages: { name: string; disk: Record<string, string>; overrides: [string, string | null][]; holds: Record<string, string> }[] = [
    {
      name: "HEAD's files over a release's, the sections file absent at HEAD",
      disk: RELEASED,
      overrides: [
        ["package.json", "{}\n"],
        ["CHANGELOG.md", null],
        [SECTIONS, null],
      ],
      holds: PACKAGE,
    },
    {
      name: "a covered file the disk does not hold",
      disk: { ...PACKAGE, "config/z.ts": "z\n" },
      overrides: [[SECTIONS, "{}\n"]],
      holds: { ...PACKAGE, "config/z.ts": "z\n", [SECTIONS]: "{}\n" },
    },
    { name: "a file in no digested directory, which changes nothing", disk: PACKAGE, overrides: [["CHANGELOG.md", "old\n"]], holds: PACKAGE },
    { name: "a file under a node_modules, which changes nothing", disk: PACKAGE, overrides: [["src/node_modules/x.js", "1"]], holds: PACKAGE },
    { name: "a manifest left out", disk: PACKAGE, overrides: [["package.json", null]], holds: WITHOUT_MANIFEST },
  ];
  it.each(packages)("digests as the package holding exactly the overridden contents: $name", ({ disk, overrides, holds }) => {
    expect(installedForgeDigest(fixtureRoot(disk), new Map(overrides))).toBe(installedForgeDigest(fixtureRoot(holds)));
  });

  it("answers the plain digest once per process, whatever changes on disk after", () => {
    const root = fixtureRoot(PACKAGE);
    const digest = installedForgeDigest(root);
    writeFileSync(join(root, "src/a.ts"), "export const a = 2;\n");

    expect(installedForgeDigest(root)).toBe(digest);
  });

  it("neither answers an overridden digest from the per-process cache nor leaves it there", () => {
    const edited = { ...PACKAGE, "src/a.ts": "export const a = 2;\n" };
    const override = new Map([["package.json", "{ }\n"]]);
    const cached = fixtureRoot(PACKAGE);
    installedForgeDigest(cached);
    writeFileSync(join(cached, "src/a.ts"), edited["src/a.ts"]);
    const fresh = fixtureRoot(PACKAGE);
    const overridden = installedForgeDigest(fresh, override);

    expect(installedForgeDigest(cached, override)).toBe(installedForgeDigest(fixtureRoot({ ...edited, "package.json": "{ }\n" })));
    expect(installedForgeDigest(fresh)).toBe(installedForgeDigest(fixtureRoot(PACKAGE)));
    expect(installedForgeDigest(fresh)).not.toBe(overridden);
  });
});

describe("isForgePackage()", () => {
  it("knows forge's own root by its path or through a link, and no other directory", () => {
    const own = join(import.meta.dir, "../../..");
    const other = fixtureRoot();
    symlinkSync(own, join(other, "forge"));

    expect([own, join(other, "forge"), other].map(isForgePackage)).toEqual([true, true, false]);
  });
});

describe("stepTableDigest()", () => {
  const passing = (label: string): Step => ({ label, run: () => createCheckResult([], "") });

  function digestOf(tiers: StepTiers): string {
    const resolved = resolveTiers(tiers);
    if (!resolved.ok) throw new Error(resolved.error);
    return stepTableDigest(resolved.data);
  }

  it("is stable for the same table and differs for another step or another tier layout", () => {
    const table: StepTiers = { static: [passing("lint")], unit: [createTierRef("static"), passing("test")] };

    expect(digestOf(table)).toBe(digestOf({ static: [passing("lint")], unit: [createTierRef("static"), passing("test")] }));
    expect(digestOf(table)).not.toBe(digestOf({ static: [passing("lint")], unit: [createTierRef("static"), passing("types")] }));
    expect(digestOf(table)).not.toBe(digestOf({ static: [passing("lint"), passing("test")] }));
    expect(digestOf(table)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs when a command step's command differs", () => {
    const command = (cmd: readonly [string, ...string[]]): StepTiers => ({ static: [{ label: "lint", cmd, tail: 10 }] });

    expect(digestOf(command(["oxlint", "src"]))).not.toBe(digestOf(command(["oxlint", "lib"])));
  });
});
