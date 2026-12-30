import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { importClosure } from "../assets/closure";
import { worktreeHash, worktreeHead } from "../cli/worktree";
import { cloneWorktree, failingGit, gitIn, gitWorkTree, worktreeFixture } from "../cli/worktree.fixture";
import { planCarry, splitManifestVersion } from "./carry";
import { gateFixtureRoot } from "./checks/gate.fixture";
import { createCheckResult } from "./finding";
import { installedForgeDigest, recordRun } from "./receipt";
import type { CarriedPasses, GateRunRecord, ReceiptKey, StampReadings, Step, StepPass } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function keep(root: string): string {
  roots.push(root);
  return root;
}

const SECTIONS = "config/changelog-sections.json";
const TABLE = "d".repeat(64);
const FORGE = "e".repeat(64);
const OTHER = "f".repeat(64);
const BUN = "1.5.0";
const EARLIER = "c".repeat(40);

const manifest = (version: string): string =>
  `{\n  "name": "app",\n  "version": "${version}",\n  "volta": { "version": "1.0.0" },\n  "files": ["src", "docs"]\n}\n`;

const FILES = {
  "package.json": manifest("1.0.0"),
  "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n- a thing\n",
  [SECTIONS]: "{}\n",
  "src/a.ts": "export const a = 1;\n",
};

const template = keep(worktreeFixture(FILES));

function write(root: string, files: Record<string, string>): void {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
}

function writeRelease(root: string): void {
  write(root, {
    "package.json": manifest("1.0.1"),
    "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n## [1.0.1] — 2026-01-01\n\n- a thing\n",
    [SECTIONS]: '{ "1.0.1": "0" }\n',
  });
}

const row = (label: string, options: Partial<Step> = {}): Step => ({ label, run: () => createCheckResult([], ""), ...options }) as Step;

const suiteRow = row("suite", { releaseCarries: true });
const readerRow = row("reader", { watches: ["CHANGELOG.md"] });
const sourceRow = row("source", { watches: ["src/**"] });
const STEPS: readonly Step[] = [suiteRow, readerRow, sourceRow];

type Wanted = Parameters<typeof planCarry>[1];

const readings = (over: Partial<StampReadings> = {}): StampReadings => ({ recorded: {}, stale: new Set(), unreadable: new Set(), ...over });

const keyAt = (root: string): Omit<ReceiptKey, "tree"> => ({ root, table: TABLE, forge: FORGE, bun: BUN });

const wantedAt = (root: string, over: Partial<Wanted> = {}): Wanted => ({
  tier: "push",
  key: keyAt(root),
  base: worktreeHead(root),
  steps: STEPS,
  stamps: readings(),
  ...over,
});

const allPassed = (): Record<string, StepPass> => Object.fromEntries(STEPS.map((step) => [step.label, {}]));

function passedHead(
  run: Partial<GateRunRecord> = {},
  key: Partial<ReceiptKey> = {},
): { root: string; tree: string; wanted: (over?: Partial<Wanted>) => Wanted } {
  const root = keep(cloneWorktree(template));
  const tree = worktreeHash(root) ?? "";
  recordRun(root, { tree, ...keyAt(root), ...key }, { passed: allPassed(), tier: "push", ...run });
  return { root, tree, wanted: (over) => wantedAt(root, over) };
}

const passesOf = (plan: CarriedPasses | undefined): Readonly<Record<string, StepPass>> => plan?.passes ?? {};

const carriedLabels = (plan: CarriedPasses | undefined): string[] => Object.keys(passesOf(plan)).sort();

describe("splitManifestVersion()", () => {
  it("splits around the top-level value, quotes included, and never a nested one", () => {
    const { before, version, after } = splitManifestVersion(manifest("1.0.0")) ?? {};

    expect([`${before}${version}${after}`, version, after]).toEqual([
      manifest("1.0.0"),
      '"1.0.0"',
      ',\n  "volta": { "version": "1.0.0" },\n  "files": ["src", "docs"]\n}\n',
    ]);
  });

  it.each(["{", "[]", "{}", '{ "version": 1 }', '{ "version": "1", "version": "2" }'])("is undefined for %s", (raw) => {
    expect(splitManifestVersion(raw)).toBeUndefined();
  });
});

describe("planCarry() — which steps it carries", () => {
  it("carries each step that reads no release file, naming HEAD's tree, and leaves the reader to run", async () => {
    const { root, tree, wanted } = passedHead();
    writeRelease(root);

    expect(await planCarry(root, wanted())).toEqual({ tree, passes: { suite: { carriedFrom: tree }, source: { carriedFrom: tree } } });
  });

  const STAMPED = { stamp: "1" };
  const released: { name: string; step: Step; pass?: StepPass; stamps?: Partial<StampReadings>; carried: boolean }[] = [
    { name: "no `watches`", step: row("s"), carried: false },
    { name: "`watches` matching package.json", step: row("s", { watches: ["package.json"] }), carried: false },
    { name: "`watches` matching the sections file by glob", step: row("s", { watches: ["config/**"] }), carried: false },
    { name: "`watches` matching no release file", step: row("s", { watches: ["src/**"] }), carried: true },
    { name: "an equal stamp", step: row("s", { watches: ["src/**"] }), pass: STAMPED, stamps: { recorded: { s: "1" } }, carried: true },
    { name: "a different stamp", step: row("s", { watches: ["src/**"] }), pass: STAMPED, stamps: { recorded: { s: "2" } }, carried: false },
    { name: "a stamp that throws", step: row("s", { watches: ["src/**"] }), stamps: { unreadable: new Set(["s"]) }, carried: false },
    { name: "a `widen` that answers a release file", step: row("s", { watches: ["src/**"], widen: () => ["CHANGELOG.md"] }), carried: false },
    { name: "a `widen` that answers none", step: row("s", { watches: ["src/**"], widen: () => ["src/a.ts"] }), carried: true },
    { name: "a `widen` that rejects", step: row("s", { watches: ["src/**"], widen: () => Promise.reject(new Error("no graph")) }), carried: false },
    { name: "`releaseCarries` and no `watches`", step: row("s", { releaseCarries: true }), carried: true },
    {
      name: "`releaseCarries` and a different stamp",
      step: row("s", { releaseCarries: true }),
      pass: STAMPED,
      stamps: { recorded: { s: "2" } },
      carried: false,
    },
    {
      name: "`releaseCarries` and a stamp that throws",
      step: row("s", { releaseCarries: true }),
      stamps: { unreadable: new Set(["s"]) },
      carried: false,
    },
    {
      name: '`releaseCarries: "restamped"` and a different stamp',
      step: row("s", { releaseCarries: "restamped" }),
      pass: STAMPED,
      stamps: { recorded: { s: "2" } },
      carried: true,
    },
    {
      name: "`releaseCarries` and `watches` matching a release file",
      step: row("s", { releaseCarries: true, watches: ["CHANGELOG.md"] }),
      carried: true,
    },
    { name: "`everyRun`", step: row("s", { everyRun: true, watches: ["src/**"] }), carried: false },
    { name: "`everyRun` and `releaseCarries`", step: row("s", { everyRun: true, releaseCarries: true }), carried: false },
    { name: '`everyRun` and `releaseCarries: "restamped"`', step: row("s", { everyRun: true, releaseCarries: "restamped" }), carried: false },
  ];
  it.each(released)("over a release's changes, says $carried to carrying a step with $name", async ({ step, pass = {}, stamps, carried }) => {
    const { root, wanted } = passedHead({ passed: { s: pass, suite: {} } });
    writeRelease(root);

    const plan = await planCarry(root, wanted({ steps: [step, suiteRow], stamps: readings(stamps) }));

    expect(carriedLabels(plan)).toEqual(carried ? ["s", "suite"] : ["suite"]);
  });

  it('over no change at all, carries a step whose stamp differs only under `releaseCarries: "restamped"`', async () => {
    const { root, wanted } = passedHead({ passed: { bare: {}, stamped: { stamp: "1" }, suite: { stamp: "1" }, pushed: { stamp: "1" } } });
    const steps = [row("bare"), row("stamped"), suiteRow, row("pushed", { releaseCarries: "restamped" })];
    const recorded = { stamped: "2", suite: "2", pushed: "2" };

    expect(carriedLabels(await planCarry(root, wanted({ steps, stamps: readings({ recorded }) })))).toEqual(["bare", "pushed"]);
  });

  it("carries over a release that changes the version alone", async () => {
    const { root, wanted } = passedHead();
    write(root, { "package.json": manifest("1.0.1") });

    expect(carriedLabels(await planCarry(root, wanted()))).toEqual(["reader", "source", "suite"]);
  });

  it("leaves a step with no pass on HEAD to run, and carries the ones beside it", async () => {
    const { root, wanted } = passedHead({ passed: { reader: {}, source: {} } });
    writeRelease(root);

    expect(carriedLabels(await planCarry(root, wanted()))).toEqual(["source"]);
  });

  it("carries the passes of a HEAD that no run ended green on at `push`", async () => {
    const root = keep(cloneWorktree(template));
    recordRun(root, { tree: worktreeHash(root) ?? "", ...keyAt(root) }, { passed: allPassed(), tier: "runtime" });
    writeRelease(root);

    expect(carriedLabels(await planCarry(root, wantedAt(root)))).toEqual(["source", "suite"]);
  });

  it("carries no pass for a step it is not asked about", async () => {
    const { root, wanted } = passedHead();
    writeRelease(root);

    expect(carriedLabels(await planCarry(root, wanted({ steps: [sourceRow] })))).toEqual(["source"]);
  });
});

describe("planCarry() — what a carried pass records", () => {
  it("keeps the stamp the step passed under, and the first tree it ran on", async () => {
    const { root, tree, wanted } = passedHead({ passed: { suite: { stamp: "1", carriedFrom: EARLIER }, source: { stamp: "1" } } });
    writeRelease(root);

    const steps = [row("suite", { releaseCarries: "restamped" }), sourceRow];
    expect(passesOf(await planCarry(root, wanted({ steps, stamps: readings({ recorded: { suite: "2", source: "1" } }) })))).toEqual({
      suite: { stamp: "1", carriedFrom: EARLIER },
      source: { stamp: "1", carriedFrom: tree },
    });
  });

  it("names the current HEAD as the base of a step that judges the change", async () => {
    const { root, tree, wanted } = passedHead({ passed: { judging: { base: EARLIER } } });
    writeRelease(root);
    const judging = row("judging", { judgesChange: true, releaseCarries: true });

    expect(passesOf(await planCarry(root, wanted({ steps: [judging] })))).toEqual({
      judging: { base: worktreeHead(root) ?? "", carriedFrom: tree },
    });
  });
});

describe("planCarry() — what runs the whole gate", () => {
  const bumped = manifest("1.0.1");
  const changes: { name: string; files: Record<string, string> }[] = [
    { name: "a source file changed too", files: { "src/a.ts": "export const a = 2;\n" } },
    { name: "an untracked file was added", files: { "new.txt": "new\n" } },
    { name: "package.json changed another field", files: { "package.json": bumped.replace('"docs"', '"lib"') } },
    {
      name: "package.json changed a nested `version`",
      files: { "package.json": bumped.replace('{ "version": "1.0.0" }', '{ "version": "2.0.0" }') },
    },
    { name: "package.json changed its whitespace", files: { "package.json": `${bumped}\n` } },
    { name: "package.json names its version twice", files: { "package.json": bumped.replace("{\n", '{\n  "version": "1.0.1",\n') } },
    { name: "package.json names a version that is no string", files: { "package.json": bumped.replace('"1.0.1"', "1") } },
    { name: "package.json changed a field before its version", files: { "package.json": bumped.replace('"app"', '"other"') } },
    { name: "package.json does not parse", files: { "package.json": "{" } },
    { name: "package.json did not change", files: { "package.json": manifest("1.0.0") } },
  ];
  it.each(changes)("when $name", async ({ files }) => {
    const { root, wanted } = passedHead();
    writeRelease(root);
    write(root, files);

    expect(passesOf(await planCarry(root, wanted()))).toEqual({});
  });

  it("when package.json was deleted", async () => {
    const { root, wanted } = passedHead();
    writeRelease(root);
    rmSync(join(root, "package.json"));

    expect(passesOf(await planCarry(root, wanted()))).toEqual({});
  });

  it("when package.json changed its mode and no byte", async () => {
    const { root, wanted } = passedHead();
    chmodSync(join(root, "package.json"), 0o755);

    expect(passesOf(await planCarry(root, wanted()))).toEqual({});
  });

  it.each([
    ["holds no package.json", undefined],
    ["holds a package.json with no version", '{ "name": "app" }\n'],
  ])("when HEAD %s", async (_name, committed) => {
    const { "package.json": _manifest, ...rest } = FILES;
    const root = keep(worktreeFixture(committed === undefined ? rest : { ...rest, "package.json": committed }));
    recordRun(root, { tree: worktreeHash(root) ?? "", ...keyAt(root) }, { passed: allPassed(), tier: "push" });
    writeRelease(root);

    expect(passesOf(await planCarry(root, wantedAt(root)))).toEqual({});
  });

  it.each(["diff", "cat-file"])("when `git %s` fails", async (command) => {
    const { root, wanted } = passedHead();
    writeRelease(root);
    const path = process.env.PATH;
    process.env.PATH = `${keep(failingGit(command))}:${path}`;
    try {
      expect(passesOf(await planCarry(root, wanted()))).toEqual({});
    } finally {
      process.env.PATH = path;
    }
  });

  const receipts: { name: string; key: Partial<ReceiptKey> }[] = [
    { name: "tree", key: { tree: "a".repeat(40) } },
    { name: "gate root", key: { root: "/elsewhere" } },
    { name: "step table", key: { table: OTHER } },
    { name: "forge", key: { forge: OTHER } },
    { name: "Bun", key: { bun: "1.5.1" } },
  ];
  it.each(receipts)("when the passes on record are another $name's", async ({ key }) => {
    const { root, wanted } = passedHead({}, key);
    writeRelease(root);

    expect(passesOf(await planCarry(root, wanted()))).toEqual({});
  });

  it.each(["static", "unit", "runtime"] as const)("when the run asked for is at `%s`", async (tier) => {
    const { root, wanted } = passedHead();
    writeRelease(root);

    expect(passesOf(await planCarry(root, wanted({ tier })))).toEqual({});
  });

  it("when there is no receipt, no commit or no work tree", async () => {
    const unrecorded = keep(cloneWorktree(template));
    const uncommitted = keep(gateFixtureRoot(FILES));
    gitWorkTree(uncommitted);
    const bare = keep(gateFixtureRoot(FILES));

    expect([
      passesOf(await planCarry(unrecorded, wantedAt(unrecorded))),
      passesOf(await planCarry(uncommitted, wantedAt(uncommitted))),
      passesOf(await planCarry(bare, wantedAt(bare))),
    ]).toEqual([{}, {}, {}]);
  });

  it("when the gate root sits below the top of the work tree", async () => {
    const top = keep(worktreeFixture(Object.fromEntries(Object.entries(FILES).map(([path, text]) => [`apps/a/${path}`, text]))));
    const root = join(top, "apps/a");
    recordRun(root, { tree: worktreeHash(root) ?? "", ...keyAt(root) }, { passed: allPassed(), tier: "push" });
    writeRelease(root);

    expect(passesOf(await planCarry(root, wantedAt(root)))).toEqual({});
  });
});

describe("planCarry() — in forge's own checkout, where the release changes the digest of the forge that judges it", () => {
  const forgeRoot = join(import.meta.dir, "../../..");

  async function forgeCheckout(): Promise<string> {
    const root = keep(gateFixtureRoot({ ...FILES, "config/other.ts": "export {};\n" }, "forge-self-"));
    const sources = await importClosure(forgeRoot, ["./src/tooling/gate/carry.ts", "./src/tooling/gate/receipt.ts"]);
    write(root, Object.fromEntries(sources.map((path) => [path, readFileSync(join(forgeRoot, path), "utf-8")])));
    gitWorkTree(root);
    symlinkSync(join(forgeRoot, "node_modules"), join(root, "node_modules"));
    writeFileSync(join(root, ".git/info/exclude"), "node_modules\n");
    rmSync(join(root, SECTIONS));
    gitIn(root, ["add", "-A"]);
    gitIn(root, ["commit", "-q", "-m", "forge"]);
    return root;
  }

  it("carries under the digest HEAD's files give, reached by its path or through a link, and refuses any other", async () => {
    const root = await forgeCheckout();
    const link = join(keep(gateFixtureRoot()), "forge");
    symlinkSync(root, link);
    const tree = worktreeHash(root) ?? "";
    const atHead = installedForgeDigest(root);
    writeRelease(root);
    const own = (await import(join(root, "src/tooling/gate/carry.ts"))) as { planCarry: typeof planCarry };
    const { installedForgeDigest: digest } = (await import(join(root, "src/tooling/gate/receipt.ts"))) as {
      installedForgeDigest: typeof installedForgeDigest;
    };
    const planned = async (cwd: string, forge: string): Promise<string[]> => {
      rmSync(join(root, ".git/forge-verify-receipt.json"), { force: true });
      recordRun(cwd, { tree, ...keyAt(cwd), forge }, { passed: allPassed(), tier: "push" });
      return carriedLabels(await own.planCarry(cwd, wantedAt(cwd, { key: { ...keyAt(cwd), forge: digest() } })));
    };

    expect(digest()).not.toBe(atHead);
    expect([await planned(root, atHead), await planned(link, atHead), await planned(root, OTHER)]).toEqual([
      ["source", "suite"],
      ["source", "suite"],
      [],
    ]);
  });
});
