import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { worktreeHash } from "../cli/worktree";
import { cloneWorktree, worktreeFixture } from "../cli/worktree.fixture";
import { gateFixtureRoot } from "./checks/gate.fixture";
import { createCheckResult } from "./finding";
import { installedForgeDigest, readReceipt, readStamps, receiptCovers, recordReceipt, stepTableDigest, withdrawReceipt } from "./receipt";
import { createTierRef, resolveTiers } from "./tiers";
import type { GateReceipt, Step, StepTiers } from "./types";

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
const RECEIPT_PATH = ".git/forge-verify-receipt.json";
const ROOT = "/repo/apps/a";
const TABLE = "d".repeat(64);
const FORGE = "e".repeat(64);
const PLACE = { root: ROOT, table: TABLE, forge: FORGE };

function receipt(overrides: Partial<GateReceipt> = {}): GateReceipt {
  return { tree: TREE, tier: "unit", ...PLACE, labels: ["typecheck", "lint"], ...overrides };
}

function status(root: string): string {
  return spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf-8" }).stdout ?? "";
}

describe("readReceipt()", () => {
  it("is undefined when nothing was recorded", () => {
    expect(readReceipt(worktreeClone())).toBeUndefined();
  });

  it("is undefined outside a git work tree", () => {
    expect(readReceipt(fixtureRoot())).toBeUndefined();
  });

  it("reads back what recordReceipt wrote", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt());

    expect(readReceipt(root)).toEqual(receipt());
  });

  const malformed: readonly [string, string][] = [
    ["malformed JSON", "{not json"],
    ["an unknown tier", JSON.stringify({ tree: TREE, tier: "full", ...PLACE, labels: [] })],
    ["a `mode` key in place of `tier`", JSON.stringify({ tree: TREE, mode: "standard", ...PLACE, labels: [] })],
    ["a non-hex base", JSON.stringify({ tree: TREE, tier: "runtime", ...PLACE, base: "HEAD", labels: [] })],
    ["a non-hex tree", JSON.stringify({ tree: "z".repeat(40), tier: "unit", ...PLACE, labels: [] })],
    ["no forge digest", JSON.stringify({ tree: TREE, tier: "unit", root: ROOT, table: TABLE, labels: [] })],
    ["a non-array labels", JSON.stringify({ tree: TREE, tier: "unit", ...PLACE, labels: "lint" })],
    ["stamps as an array", JSON.stringify({ tree: TREE, tier: "unit", ...PLACE, labels: [], stamps: ["1.0.0"] })],
    ["a stamp that is not a string", JSON.stringify({ tree: TREE, tier: "unit", ...PLACE, labels: [], stamps: { db: 1 } })],
    ["a withdrawn receipt, its stamps alone", JSON.stringify({ root: ROOT, stamps: { db: "1.0.0" } })],
    ["a receipt naming no root", JSON.stringify({ tree: TREE, tier: "unit", table: TABLE, labels: [] })],
    ["a receipt naming no table digest", JSON.stringify({ tree: TREE, tier: "unit", root: ROOT, labels: [] })],
    ["a non-hex table digest", JSON.stringify({ tree: TREE, tier: "unit", root: ROOT, table: "z".repeat(64), labels: [] })],
  ];
  for (const [name, contents] of malformed) {
    it(`reads ${name} as no receipt`, () => {
      const root = worktreeClone();
      writeFileSync(join(root, RECEIPT_PATH), contents);

      expect(readReceipt(root)).toBeUndefined();
    });
  }

  it("reads back the stamps recordReceipt wrote", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { "db:lint": "0.7.8" } }));

    expect(readReceipt(root)).toEqual(receipt({ stamps: { "db:lint": "0.7.8" } }));
  });

  it("reads a receipt with no stamps as having none", () => {
    const root = worktreeClone();
    writeFileSync(join(root, RECEIPT_PATH), JSON.stringify({ tree: TREE, tier: "unit", ...PLACE, labels: ["lint"] }));

    expect(readReceipt(root)?.stamps).toBeUndefined();
  });

  it("reads back the base a runtime receipt was recorded against", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: OTHER }));

    expect(readReceipt(root)).toEqual(receipt({ tier: "runtime", base: OTHER }));
  });

  it("accepts a 64-hex tree, as a SHA-256 repository writes", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tree: "c".repeat(64) }));

    expect(readReceipt(root)?.tree).toBe("c".repeat(64));
  });
});

describe("recordReceipt()", () => {
  it("carries forward the stamps a withdrawn receipt kept, and records the new verdict", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: OTHER, stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.8" } }));
    withdrawReceipt(root);
    recordReceipt(root, receipt({ tree: OTHER, tier: "static", stamps: { "db:schema:digests": "0.7.9" } }));

    expect(readReceipt(root)).toEqual(receipt({ tree: OTHER, tier: "static", stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.9" } }));
  });

  it("keeps a higher-tier receipt for the same tree over a lower-tier one", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "scheduled" }));
    recordReceipt(root, receipt({ tier: "static" }));

    expect(readReceipt(root)?.tier).toBe("scheduled");
  });

  it("replaces a runtime receipt from another base with a lower-tier pass, which the standing receipt no longer vouches for", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: "c".repeat(40) }));
    recordReceipt(root, receipt({ tier: "unit", base: "e".repeat(40) }));

    expect(readReceipt(root)?.tier).toBe("unit");
  });

  it("replaces a higher-tier receipt that never ran a step the lower-tier pass ran", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "scheduled", labels: ["typecheck"] }));
    recordReceipt(root, receipt({ tier: "static", labels: ["typecheck", "lint"] }));

    expect(readReceipt(root)?.tier).toBe("static");
  });

  it("keeps a higher-tier receipt for the same tree when the stamps are equal, and replaces it when they differ", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "scheduled", stamps: { db: "1.0.0" } }));
    recordReceipt(root, receipt({ tier: "static", stamps: { db: "1.0.0" } }));

    expect(readReceipt(root)?.tier).toBe("scheduled");

    recordReceipt(root, receipt({ tier: "static", stamps: { db: "1.0.1" } }));

    expect(readReceipt(root)).toEqual(receipt({ tier: "static", stamps: { db: "1.0.1" } }));
  });

  it("keeps a runtime receipt when a unit pass stamps a subset of its rows with the same values", () => {
    const root = worktreeClone();
    const runtime = receipt({ tier: "runtime", base: OTHER, stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.8" } });
    recordReceipt(root, runtime);
    recordReceipt(root, receipt({ base: OTHER, stamps: { "db:schema:digests": "0.7.8" } }));

    expect(readReceipt(root)).toEqual(runtime);
  });

  it("replaces a runtime receipt when a unit pass stamps one of its rows with a different value", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: OTHER, stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.8" } }));
    recordReceipt(root, receipt({ stamps: { "db:schema:digests": "0.7.9" } }));

    expect(readReceipt(root)).toEqual(receipt({ stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.9" } }));
  });

  it("carries forward no stamp another gate root recorded, standing or withdrawn", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { "db:lint": "0.7.8" } }));
    recordReceipt(root, receipt({ root: "/repo/apps/b", stamps: { digests: "0.7.8" } }));
    expect(readReceipt(root)?.stamps).toEqual({ digests: "0.7.8" });

    withdrawReceipt(root);
    recordReceipt(root, receipt());
    expect(readReceipt(root)?.stamps).toBeUndefined();
  });

  it("carries forward the stamps of a receipt for another tree that the new one does not record", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: OTHER, stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.8" } }));
    recordReceipt(root, receipt({ tree: OTHER, tier: "static", stamps: { "db:schema:digests": "0.7.9" } }));

    expect(readReceipt(root)).toEqual(receipt({ tree: OTHER, tier: "static", stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.9" } }));

    recordReceipt(root, receipt({ tree: TREE, tier: "static" }));

    expect(readReceipt(root)?.stamps).toEqual({ "db:lint": "0.7.8", "db:schema:digests": "0.7.9" });
  });

  it("replaces a receipt for a different tree, whatever its tier", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "scheduled" }));
    recordReceipt(root, receipt({ tree: OTHER, tier: "static" }));

    expect(readReceipt(root)).toEqual(receipt({ tree: OTHER, tier: "static" }));
  });

  it("replaces a higher-tier receipt that another gate root recorded over the same tree", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "scheduled" }));
    recordReceipt(root, receipt({ tier: "static", root: "/repo/apps/b" }));

    expect(readReceipt(root)).toEqual(receipt({ tier: "static", root: "/repo/apps/b" }));
  });

  it("replaces a receipt for the same tree with a higher-tier one", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "static" }));
    recordReceipt(root, receipt({ tier: "scheduled" }));

    expect(readReceipt(root)?.tier).toBe("scheduled");
  });

  it("changes neither the tree hash nor git status, since it lives in the git directory", () => {
    const root = worktreeRoot({ "a.txt": "alpha\n" });
    const hash = worktreeHash(root);
    const before = status(root);
    recordReceipt(root, receipt());

    expect(worktreeHash(root)).toBe(hash);
    expect(status(root)).toBe(before);
  });

  it("adds only the receipt to the git directory, leaving no temporary file behind", () => {
    const root = worktreeClone();
    const before = readdirSync(join(root, ".git"));
    recordReceipt(root, receipt());

    expect(readdirSync(join(root, ".git")).filter((name) => !before.includes(name))).toEqual(["forge-verify-receipt.json"]);
  });

  it("writes nothing outside a git work tree", () => {
    const root = fixtureRoot();
    recordReceipt(root, receipt());

    expect(readdirSync(root)).toEqual([]);
  });
});

describe("withdrawReceipt()", () => {
  it("removes a recorded receipt that holds no stamps", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt());
    withdrawReceipt(root);

    expect(existsSync(join(root, RECEIPT_PATH))).toBe(false);
  });

  it("withdraws the verdict of a stamped receipt and keeps its stamps on record", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: OTHER, stamps: { "db:lint": "0.7.8" } }));
    withdrawReceipt(root);

    expect(readReceipt(root)).toBeUndefined();
    expect(readStamps(root, ROOT)).toEqual({ "db:lint": "0.7.8" });
  });

  it("keeps the stamps through a second withdrawal", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { "db:lint": "0.7.8" } }));
    withdrawReceipt(root);
    withdrawReceipt(root);

    expect(readStamps(root, ROOT)).toEqual({ "db:lint": "0.7.8" });
  });

  it("removes a stamped receipt it cannot rewrite, so the red tree's verdict is withdrawn at the cost of the stamps", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { "db:lint": "0.7.8" } }));
    mkdirSync(join(root, `${RECEIPT_PATH}.${process.pid}.tmp`));

    expect([withdrawReceipt(root), readReceipt(root), existsSync(join(root, RECEIPT_PATH))]).toEqual([true, undefined, false]);
  });

  it("answers false when the receipt can be neither rewritten nor removed", () => {
    const root = worktreeClone();
    mkdirSync(join(root, RECEIPT_PATH, "held"), { recursive: true });

    expect(withdrawReceipt(root)).toBe(false);
  });

  it("does nothing when there is no receipt", () => {
    const root = worktreeClone();

    expect(() => withdrawReceipt(root)).not.toThrow();
    expect(() => withdrawReceipt(fixtureRoot())).not.toThrow();
    expect(existsSync(join(root, RECEIPT_PATH))).toBe(false);
  });
});

describe("readStamps()", () => {
  it("reads the stamps of a standing receipt", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { db: "1.0.0" } }));

    expect(readStamps(root, ROOT)).toEqual({ db: "1.0.0" });
  });

  it("answers undefined for another gate root, from a standing receipt and from a withdrawn one", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { db: "1.0.0" } }));
    expect(readStamps(root, "/repo/apps/b")).toBeUndefined();

    withdrawReceipt(root);
    expect(readStamps(root, "/repo/apps/b")).toBeUndefined();
    expect(readStamps(root, ROOT)).toEqual({ db: "1.0.0" });
  });

  it("answers undefined with no receipt, a receipt without stamps, or a file that is neither shape", () => {
    const root = worktreeClone();
    expect(readStamps(root, ROOT)).toBeUndefined();

    recordReceipt(root, receipt());
    expect(readStamps(root, ROOT)).toBeUndefined();

    writeFileSync(join(root, RECEIPT_PATH), `${JSON.stringify({ root: ROOT, stamps: { db: "1.0.0" }, tier: "nope" })}\n`);
    expect(readStamps(root, ROOT)).toBeUndefined();

    writeFileSync(join(root, RECEIPT_PATH), `${JSON.stringify({ root: ROOT, stamps: { db: 1 } })}\n`);
    expect(readStamps(root, ROOT)).toBeUndefined();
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
});

describe("receiptCovers()", () => {
  const wanted = { tree: TREE, tier: "unit" as const, ...PLACE, labels: ["lint"] };

  it("covers the same tree and tier when the request's labels are a subset", () => {
    expect(receiptCovers(receipt(), wanted)).toBe(true);
  });

  it("lets a scheduled receipt cover a unit request", () => {
    expect(receiptCovers(receipt({ tier: "scheduled" }), wanted)).toBe(true);
  });

  it("refuses a static receipt for a unit request", () => {
    expect(receiptCovers(receipt({ tier: "static" }), wanted)).toBe(false);
  });

  it("refuses a runtime receipt recorded against another base, since its narrowing read changes against that commit", () => {
    const runtime = { ...wanted, tier: "runtime" as const, base: TREE };

    expect(receiptCovers(receipt({ tier: "runtime", base: TREE }), runtime)).toBe(true);
    expect(receiptCovers(receipt({ tier: "runtime", base: OTHER }), runtime)).toBe(false);
    expect(receiptCovers(receipt({ tier: "runtime" }), runtime)).toBe(false);
  });

  it("ignores the base of a receipt from any other tier while no step judges a change", () => {
    expect(receiptCovers(receipt({ tier: "scheduled", base: OTHER }), { ...wanted, tier: "runtime", base: TREE })).toBe(true);
    expect(receiptCovers(receipt({ tier: "scheduled" }), { ...wanted, tier: "runtime", base: TREE })).toBe(true);
    expect(receiptCovers(receipt({ base: OTHER }), { ...wanted, base: TREE })).toBe(true);
  });

  it.each(["unit", "scheduled"] as const)("refuses a %s receipt of another base while a step judges the change since it", (tier) => {
    const pending = { ...wanted, labels: ["red-proof"], base: TREE, judgesChange: true };

    expect(receiptCovers(receipt({ tier, base: OTHER, labels: ["red-proof"] }), pending)).toBe(false);
    expect(receiptCovers(receipt({ tier, base: TREE, labels: ["red-proof"] }), pending)).toBe(true);
    expect(receiptCovers(receipt({ tier, base: OTHER, labels: ["red-proof"] }), { ...pending, judgesChange: false })).toBe(true);
  });

  it("refuses a receipt recorded under another installed forge, and covers one under the same", () => {
    expect(receiptCovers(receipt({ forge: "f".repeat(64) }), wanted)).toBe(false);
    expect(receiptCovers(receipt({ forge: FORGE }), wanted)).toBe(true);
  });

  it("refuses a different tree", () => {
    expect(receiptCovers(receipt({ tree: OTHER }), wanted)).toBe(false);
  });

  it("refuses when the request selects a label the receipt never ran", () => {
    expect(receiptCovers(receipt(), { ...wanted, labels: ["lint", "test"] })).toBe(false);
  });

  it("refuses a receipt another gate root ran, as a second app in the same repository", () => {
    expect(receiptCovers(receipt(), { ...wanted, root: "/repo/apps/b" })).toBe(false);
  });

  it("refuses a receipt another step table ran", () => {
    expect(receiptCovers(receipt(), { ...wanted, table: "e".repeat(64) })).toBe(false);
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
