import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { version } from "bun";

import { worktreeGitPath } from "../cli/worktree";
import { GATE_TIERS } from "./types";
import type { GateReceipt, GateRunRecord, GateTier, ReceiptKey, ResolvedTiers, StepPass } from "./types";

const RECEIPT_FILE = "forge-verify-receipt.json";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const DIGEST = /^[0-9a-f]{64}$/;

const RECEIPTS_KEPT = 20;

type Stamps = Readonly<Record<string, string>>;

type PassRecord = { receipts: readonly GateReceipt[]; stamps: Readonly<Record<string, Stamps>> };

/** Whether `value`, read from JSON, is an object with fields rather than an array or `null`. @internal */
export function isFields(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStamps(value: unknown): value is Stamps {
  return isFields(value) && Object.values(value).every((stamp) => typeof stamp === "string");
}

function isPass(value: unknown): value is StepPass {
  if (!isFields(value)) return false;
  const { base, stamp, carriedFrom } = value;
  return (
    (stamp === undefined || typeof stamp === "string") &&
    [base, carriedFrom].every((id) => id === undefined || (typeof id === "string" && OBJECT_ID.test(id)))
  );
}

function isReceipt(value: unknown): value is GateReceipt {
  if (!isFields(value)) return false;
  const { tree, root, table, forge, bun, tier, steps, red } = value;
  return (
    typeof tree === "string" &&
    OBJECT_ID.test(tree) &&
    typeof root === "string" &&
    root !== "" &&
    typeof table === "string" &&
    DIGEST.test(table) &&
    typeof forge === "string" &&
    DIGEST.test(forge) &&
    typeof bun === "string" &&
    (tier === undefined || GATE_TIERS.some((known) => known === tier)) &&
    isFields(steps) &&
    Object.values(steps).every(isPass) &&
    (red === undefined || (Array.isArray(red) && red.every((label) => typeof label === "string")))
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

function readRecord(cwd: string): unknown {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return undefined;
  }
}

function readPasses(cwd: string): PassRecord {
  const parsed = readRecord(cwd);
  const { receipts, stamps } = isFields(parsed) ? parsed : {};
  return {
    receipts: Array.isArray(receipts) ? receipts.filter(isReceipt) : [],
    stamps: isFields(stamps) ? Object.fromEntries(Object.entries(stamps).filter((entry): entry is [string, Stamps] => isStamps(entry[1]))) : {},
  };
}

function isUnder({ tree, root, table, forge, bun }: ReceiptKey, key: ReceiptKey): boolean {
  return tree === key.tree && root === key.root && table === key.table && forge === key.forge && bun === key.bun;
}

/** Reads the passes on record under `key` in the work tree at `cwd`, or `undefined` when there are none. */
export function readReceipt(cwd: string, key: ReceiptKey): GateReceipt | undefined {
  return readPasses(cwd).receipts.find((receipt) => isUnder(receipt, key));
}

/** The pass `receipt` holds for the step labeled `label`, reading its own entries alone, so a label such as `constructor` finds none. @internal */
export function findPass(receipt: GateReceipt | undefined, label: string): StepPass | undefined {
  return receipt !== undefined && Object.hasOwn(receipt.steps, label) ? receipt.steps[label] : undefined;
}

/** The tier the newest receipt for `tree` at the gate root `root`, from this forge and Bun, ended green at; `undefined` when there is none, or its last run with a red step has not gone green since. */
export function readGreenTier(cwd: string, root: string, tree: string): GateTier | undefined {
  const forge = installedForgeDigest();
  return readPasses(cwd).receipts.find((receipt) => isUnder(receipt, { ...receipt, tree, root, forge, bun: version }))?.tier;
}

/** Reads the stamp each step last passed under at the gate root `root`, on any tree, or `undefined` when that root has none on record. */
export function readStamps(cwd: string, root: string): Stamps | undefined {
  return readPasses(cwd).stamps[root];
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

function higherTier(one: GateTier | undefined, other: GateTier | undefined): GateTier | undefined {
  return GATE_TIERS.findLast((tier) => tier === one || tier === other);
}

function omitLabel<T>(entries: Readonly<Record<string, T>>, label: string | undefined): Record<string, T> {
  return Object.fromEntries(Object.entries(entries).filter(([key]) => key !== label));
}

function stampsOf(passed: GateRunRecord["passed"]): Record<string, string | undefined> {
  const ran = Object.entries(passed).filter(([, pass]) => pass.carriedFrom === undefined);
  return Object.fromEntries(ran.map(([label, pass]) => [label, pass.stamp]));
}

/** Merges `run` into the receipt under `key`, moved to the front, and into its root's stamps; a red step loses its pass and its stamp and is named until it passes, and the receipt loses its tier. `false` only when that step's earlier pass may still stand. */
export function recordRun(cwd: string, key: ReceiptKey, run: GateRunRecord): boolean {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return true;
  const { tree, root, table, forge, bun } = key;
  const { passed, failed } = run;
  const { receipts, stamps } = readPasses(cwd);
  const standing = receipts.find((receipt) => isUnder(receipt, key));
  const tier = failed === undefined ? higherTier(standing?.tier, run.tier) : undefined;
  const steps = omitLabel({ ...standing?.steps, ...passed }, failed);
  const stillRed = (standing?.red ?? []).filter((label) => label !== failed && !Object.hasOwn(passed, label));
  const red = failed === undefined ? stillRed : [...stillRed, failed];
  const others = receipts.filter((other) => !isUnder(other, key));
  // A field that is `undefined` is left out of the JSON.
  const record = {
    receipts: [{ tree, root, table, forge, bun, tier, steps, red: red.length === 0 ? undefined : red }, ...others].slice(0, RECEIPTS_KEPT),
    stamps: { ...stamps, [root]: omitLabel({ ...stamps[root], ...stampsOf(passed) }, failed) },
  };
  return writeRecord(path, record) || failed === undefined || removeQuietly(path);
}

/** Where the receipt for the work tree at `cwd` lives, as `git rev-parse --git-path` places it, or `undefined` outside a git work tree. */
export function resolveReceiptPath(cwd: string): string | undefined {
  return worktreeGitPath(cwd, RECEIPT_FILE);
}

/** Digests every tier of `tiers`, each step's functions by their source text, so a receipt names the table that ran. */
export function stepTableDigest(tiers: ResolvedTiers): string {
  const text = JSON.stringify(tiers, (_key, value: unknown) => (typeof value === "function" ? String(value) : value));
  return createHash("sha256").update(text).digest("hex");
}

const forgePackageRoot = resolve(import.meta.dir, "../../..");

const FORGE_SOURCE_DIRS = ["src", "warden", "config"];

const FORGE_DIGESTS = new Map<string, string>();

/** Whether `cwd` is the forge package itself, by either path or through a link, rather than an app forge is installed into. @internal */
export function isForgePackage(cwd: string): boolean {
  return realpathSync(cwd) === realpathSync(forgePackageRoot);
}

/** Digests the forge package at `packageRoot` — its manifest and every file of its source directories — once per process, so a receipt names the forge that judged the tree; `overrides` gives a path's contents in place of the file on disk, `null` for none, and is digested afresh. */
export function installedForgeDigest(packageRoot: string = forgePackageRoot, overrides?: ReadonlyMap<string, string | null>): string {
  if (overrides !== undefined) return digestPackage(packageRoot, overrides);
  const known = FORGE_DIGESTS.get(packageRoot);
  if (known !== undefined) return known;
  const digest = digestPackage(packageRoot);
  FORGE_DIGESTS.set(packageRoot, digest);
  return digest;
}

function isDigested(path: string): boolean {
  const segments = path.split("/");
  return FORGE_SOURCE_DIRS.some((dir) => dir === segments[0]) && !segments.includes("node_modules");
}

function digestPackage(packageRoot: string, overrides: ReadonlyMap<string, string | null> = new Map()): string {
  const onDisk = FORGE_SOURCE_DIRS.flatMap((dir) => {
    try {
      return readdirSync(join(packageRoot, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !relative(packageRoot, entry.parentPath).split("/").includes("node_modules"))
        .map((entry) => relative(packageRoot, join(entry.parentPath, entry.name)));
    } catch {
      return [];
    }
  });
  const files = [...new Set([...onDisk, ...[...overrides.keys()].filter(isDigested)])].filter((file) => overrides.get(file) !== null);
  const hash = createHash("sha256");
  for (const file of ["package.json", ...files.sort()]) {
    hash.update(`${file}\0`);
    const override = overrides.get(file);
    try {
      hash.update(override === null ? "\0absent" : (override ?? readFileSync(join(packageRoot, file))));
    } catch {
      hash.update("\0absent");
    }
  }
  return hash.digest("hex");
}
