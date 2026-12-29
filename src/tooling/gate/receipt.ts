import { createHash } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { worktreeGitPath } from "../cli/worktree";
import { GATE_TIERS } from "./types";
import type { GateReceipt, GateTier, ResolvedTiers } from "./types";

const RECEIPT_FILE = "forge-verify-receipt.json";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const DIGEST = /^[0-9a-f]{64}$/;

function isStamps(value: unknown): value is Readonly<Record<string, string>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((stamp) => typeof stamp === "string");
}

function isReceipt(value: unknown): value is GateReceipt {
  if (typeof value !== "object" || value === null) return false;
  const { tree, tier, root, table, forge, base, labels, stamps } = value as Record<string, unknown>;
  return (
    typeof tree === "string" &&
    OBJECT_ID.test(tree) &&
    typeof root === "string" &&
    root !== "" &&
    typeof table === "string" &&
    DIGEST.test(table) &&
    typeof forge === "string" &&
    DIGEST.test(forge) &&
    (base === undefined || (typeof base === "string" && OBJECT_ID.test(base))) &&
    GATE_TIERS.some((known) => known === tier) &&
    Array.isArray(labels) &&
    labels.every((label) => typeof label === "string") &&
    (stamps === undefined || isStamps(stamps))
  );
}

/** Removes the file at `path`, answering `false` when it could not be; an absent one counts as removed. @internal */
export function removeQuietly(path: string): boolean {
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

function rank(tier: GateTier): number {
  return GATE_TIERS.indexOf(tier);
}

function agreesWith(existing: Readonly<Record<string, string>> | undefined, recorded: Readonly<Record<string, string>> | undefined): boolean {
  return Object.entries(recorded ?? {}).every(([label, stamp]) => existing?.[label] === stamp);
}

function readRecord(cwd: string): unknown {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return undefined;
  }
}

interface RootStamps {
  root: string;
  stamps: Readonly<Record<string, string>>;
}

function isWithdrawn(value: unknown): value is RootStamps {
  if (typeof value !== "object" || value === null) return false;
  const { root, stamps, ...rest } = value as Record<string, unknown>;
  return typeof root === "string" && root !== "" && isStamps(stamps) && Object.keys(rest).length === 0;
}

function readRootStamps(cwd: string): RootStamps | undefined {
  const parsed = readRecord(cwd);
  if (!isReceipt(parsed) && !isWithdrawn(parsed)) return undefined;
  return parsed.stamps === undefined ? undefined : { root: parsed.root, stamps: parsed.stamps };
}

/** Reads the receipt recorded in the git directory of the work tree at `cwd`, or `undefined` when there is no valid one or it was withdrawn. */
export function readReceipt(cwd: string): GateReceipt | undefined {
  const parsed = readRecord(cwd);
  return isReceipt(parsed) ? parsed : undefined;
}

/** Reads the stamps the gate root `root` has on record in the work tree at `cwd`, from a receipt or from one a red run withdrew; `undefined` when neither holds any, or another root recorded them. */
export function readStamps(cwd: string, root: string): Readonly<Record<string, string>> | undefined {
  const recorded = readRootStamps(cwd);
  return recorded?.root === root ? recorded.stamps : undefined;
}

/** Writes `record` to `path` as one JSON line through a rename, so a reader never sees half of it; `false` when it could not. @internal */
export function writeRecord(path: string, record: object): boolean {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(record)}\n`, "utf-8");
    renameSync(tmp, path);
    return true;
  } catch {
    removeQuietly(tmp);
    return false;
  }
}

function mergeStamps(
  existing: Readonly<Record<string, string>> | undefined,
  recorded: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  const stamps = { ...existing, ...recorded };
  return Object.keys(stamps).length === 0 ? undefined : stamps;
}

/** Records `receipt` atomically, carrying forward the stamps its gate root has on record, unless the standing receipt already covers it at a higher tier; `judgesChange` says that a step it ran judged a change since its `base`. */
export function recordReceipt(cwd: string, receipt: GateReceipt, judgesChange = false): void {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return;
  const existing = readReceipt(cwd);
  if (
    existing !== undefined &&
    rank(existing.tier) > rank(receipt.tier) &&
    receiptCovers(existing, { ...receipt, judgesChange }) &&
    agreesWith(existing.stamps, receipt.stamps)
  )
    return;
  const { tree, tier, root, table, forge, base, labels } = receipt;
  const stamps = mergeStamps(readStamps(cwd, root), receipt.stamps);
  writeRecord(path, {
    tree,
    tier,
    root,
    table,
    forge,
    ...(base === undefined ? {} : { base }),
    labels,
    ...(stamps === undefined ? {} : { stamps }),
  });
}

/** Where the receipt for the work tree at `cwd` lives, as `git rev-parse --git-path` places it, or `undefined` outside a git work tree. */
export function resolveReceiptPath(cwd: string): string | undefined {
  return worktreeGitPath(cwd, RECEIPT_FILE);
}

/** Withdraws the recorded receipt from vouching for any tree, keeping its stamps on record for {@link readStamps} where it can and removing it otherwise; `false` when a receipt may still vouch. */
export function withdrawReceipt(cwd: string): boolean {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return true;
  const recorded = readRootStamps(cwd);
  if (recorded !== undefined && writeRecord(path, recorded)) return true;
  return removeQuietly(path);
}

/** Digests every tier of `tiers`, each step's functions by their source text, so a receipt names the table that ran. */
export function stepTableDigest(tiers: ResolvedTiers): string {
  const text = JSON.stringify(tiers, (_key, value: unknown) => (typeof value === "function" ? String(value) : value));
  return createHash("sha256").update(text).digest("hex");
}

const forgePackageRoot = resolve(import.meta.dir, "../../..");

const FORGE_SOURCE_DIRS = ["src", "warden", "config"];

const FORGE_DIGESTS = new Map<string, string>();

/** Digests the forge package at `packageRoot` — its manifest and every file of its source directories — once per process, so a receipt names the forge that judged the tree. */
export function installedForgeDigest(packageRoot: string = forgePackageRoot): string {
  const known = FORGE_DIGESTS.get(packageRoot);
  if (known !== undefined) return known;
  const digest = digestPackage(packageRoot);
  FORGE_DIGESTS.set(packageRoot, digest);
  return digest;
}

function digestPackage(packageRoot: string): string {
  const files = FORGE_SOURCE_DIRS.flatMap((dir) => {
    try {
      return readdirSync(join(packageRoot, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !relative(packageRoot, entry.parentPath).split("/").includes("node_modules"))
        .map((entry) => relative(packageRoot, join(entry.parentPath, entry.name)));
    } catch {
      return [];
    }
  });
  const hash = createHash("sha256");
  for (const file of ["package.json", ...files.sort()]) {
    hash.update(`${file}\0`);
    try {
      hash.update(readFileSync(join(packageRoot, file)));
    } catch {
      hash.update("\0absent");
    }
  }
  return hash.digest("hex");
}

/** Answers whether `receipt` vouches for a run of `wanted.labels` at `wanted.tier` over `wanted.tree`, from the same root, table and installed forge; a `runtime` receipt also needs `wanted.base`, and so does any while `wanted.judgesChange`. */
export function receiptCovers(
  receipt: GateReceipt,
  wanted: {
    tree: string;
    tier: GateTier;
    root: string;
    table: string;
    forge: string;
    base?: string | undefined;
    labels: readonly string[];
    judgesChange?: boolean;
  },
): boolean {
  if ((receipt.tier === "runtime" || wanted.judgesChange === true) && receipt.base !== wanted.base) return false;
  if (receipt.root !== wanted.root || receipt.table !== wanted.table || receipt.forge !== wanted.forge) return false;
  return receipt.tree === wanted.tree && rank(receipt.tier) >= rank(wanted.tier) && wanted.labels.every((label) => receipt.labels.includes(label));
}
