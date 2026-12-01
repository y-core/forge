import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { worktreeHash } from "../cli/worktree";
import { cloneWorktree, worktreeFixture } from "../cli/worktree.fixture";
import { gateFixtureRoot } from "./checks/gate.fixture";
import { readReceipt, readStamps, receiptCovers, recordReceipt, withdrawReceipt } from "./receipt";
import type { GateReceipt } from "./types";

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

const TEMPLATE = worktreeRoot();

function worktreeClone(): string {
  const root = cloneWorktree(TEMPLATE);
  roots.push(root);
  return root;
}

const TREE = "a".repeat(40);
const OTHER = "b".repeat(40);
const RECEIPT_PATH = ".git/forge-verify-receipt.json";

function receipt(overrides: Partial<GateReceipt> = {}): GateReceipt {
  return { tree: TREE, tier: "unit", labels: ["typecheck", "lint"], ...overrides };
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
    ["an unknown tier", JSON.stringify({ tree: TREE, tier: "full", labels: [] })],
    ["a receipt written under the retired `mode` key", JSON.stringify({ tree: TREE, mode: "standard", labels: [] })],
    ["a non-hex base", JSON.stringify({ tree: TREE, tier: "runtime", base: "HEAD", labels: [] })],
    ["a non-hex tree", JSON.stringify({ tree: "z".repeat(40), tier: "unit", labels: [] })],
    ["a non-array labels", JSON.stringify({ tree: TREE, tier: "unit", labels: "lint" })],
    ["stamps as an array", JSON.stringify({ tree: TREE, tier: "unit", labels: [], stamps: ["1.0.0"] })],
    ["a stamp that is not a string", JSON.stringify({ tree: TREE, tier: "unit", labels: [], stamps: { db: 1 } })],
    ["a withdrawn receipt, its stamps alone", JSON.stringify({ stamps: { db: "1.0.0" } })],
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
    writeFileSync(join(root, RECEIPT_PATH), JSON.stringify({ tree: TREE, tier: "unit", labels: ["lint"] }));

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
    recordReceipt(root, receipt({ stamps: { "db:schema:digests": "0.7.8" } }));

    expect(readReceipt(root)).toEqual(runtime);
  });

  it("replaces a runtime receipt when a unit pass stamps one of its rows with a different value", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ tier: "runtime", base: OTHER, stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.8" } }));
    recordReceipt(root, receipt({ stamps: { "db:schema:digests": "0.7.9" } }));

    expect(readReceipt(root)).toEqual(receipt({ stamps: { "db:lint": "0.7.8", "db:schema:digests": "0.7.9" } }));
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
    expect(readStamps(root)).toEqual({ "db:lint": "0.7.8" });
  });

  it("keeps the stamps through a second withdrawal", () => {
    const root = worktreeClone();
    recordReceipt(root, receipt({ stamps: { "db:lint": "0.7.8" } }));
    withdrawReceipt(root);
    withdrawReceipt(root);

    expect(readStamps(root)).toEqual({ "db:lint": "0.7.8" });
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

    expect(readStamps(root)).toEqual({ db: "1.0.0" });
  });

  it("answers undefined with no receipt, a receipt without stamps, or a file that is neither shape", () => {
    const root = worktreeClone();
    expect(readStamps(root)).toBeUndefined();

    recordReceipt(root, receipt());
    expect(readStamps(root)).toBeUndefined();

    writeFileSync(join(root, RECEIPT_PATH), `${JSON.stringify({ stamps: { db: "1.0.0" }, tier: "nope" })}\n`);
    expect(readStamps(root)).toBeUndefined();

    writeFileSync(join(root, RECEIPT_PATH), `${JSON.stringify({ stamps: { db: 1 } })}\n`);
    expect(readStamps(root)).toBeUndefined();
  });
});

describe("receiptCovers()", () => {
  const wanted = { tree: TREE, tier: "unit" as const, labels: ["lint"] };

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

  it("ignores the base of a receipt from any other tier, since none of them narrows", () => {
    expect(receiptCovers(receipt({ tier: "scheduled", base: OTHER }), { ...wanted, tier: "runtime", base: TREE })).toBe(true);
    expect(receiptCovers(receipt({ tier: "scheduled" }), { ...wanted, tier: "runtime", base: TREE })).toBe(true);
    expect(receiptCovers(receipt({ base: OTHER }), { ...wanted, base: TREE })).toBe(true);
  });

  it("refuses a different tree", () => {
    expect(receiptCovers(receipt({ tree: OTHER }), wanted)).toBe(false);
  });

  it("refuses when the request selects a label the receipt never ran", () => {
    expect(receiptCovers(receipt(), { ...wanted, labels: ["lint", "test"] })).toBe(false);
  });
});
