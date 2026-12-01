import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

import { worktreeGitPath } from "../cli/worktree";
import { GATE_TIERS } from "./types";
import type { GateReceipt, GateTier } from "./types";

const RECEIPT_FILE = "forge-verify-receipt.json";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function isStamps(value: unknown): value is Readonly<Record<string, string>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((stamp) => typeof stamp === "string");
}

function isReceipt(value: unknown): value is GateReceipt {
  if (typeof value !== "object" || value === null) return false;
  const { tree, tier, base, labels, stamps } = value as Record<string, unknown>;
  return (
    typeof tree === "string" &&
    OBJECT_ID.test(tree) &&
    (base === undefined || (typeof base === "string" && OBJECT_ID.test(base))) &&
    GATE_TIERS.some((known) => known === tier) &&
    Array.isArray(labels) &&
    labels.every((label) => typeof label === "string") &&
    (stamps === undefined || isStamps(stamps))
  );
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    return;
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

// A withdrawn receipt leaves its stamps alone in the file, with no tree, tier or labels to vouch for.
function isWithdrawn(value: unknown): value is { stamps: Readonly<Record<string, string>> } {
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === "stamps" && isStamps((value as Record<string, unknown>)["stamps"]);
}

/** Reads the receipt recorded in the git directory of the work tree at `cwd`, or `undefined` when there is no valid one or it was withdrawn. */
export function readReceipt(cwd: string): GateReceipt | undefined {
  const parsed = readRecord(cwd);
  return isReceipt(parsed) ? parsed : undefined;
}

/** Reads the stamps on record at `cwd`, from a receipt or from one a red run withdrew; `undefined` when neither holds any. */
export function readStamps(cwd: string): Readonly<Record<string, string>> | undefined {
  const parsed = readRecord(cwd);
  return isReceipt(parsed) || isWithdrawn(parsed) ? parsed.stamps : undefined;
}

function writeRecord(path: string, record: object): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(record)}\n`, "utf-8");
    renameSync(tmp, path);
  } catch {
    removeQuietly(tmp);
  }
}

function carriedForward(
  existing: Readonly<Record<string, string>> | undefined,
  recorded: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  const stamps = { ...existing, ...recorded };
  return Object.keys(stamps).length === 0 ? undefined : stamps;
}

/** Records `receipt` atomically with the stamps on record, whatever tree they came from, for labels `receipt` does not stamp, unless the standing receipt names the same tree at a higher tier and holds the same value for every stamp `receipt` records; it is then kept unchanged. */
export function recordReceipt(cwd: string, receipt: GateReceipt): void {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return;
  const existing = readReceipt(cwd);
  if (
    existing !== undefined &&
    existing.tree === receipt.tree &&
    rank(existing.tier) > rank(receipt.tier) &&
    agreesWith(existing.stamps, receipt.stamps)
  )
    return;
  const { tree, tier, base, labels } = receipt;
  const stamps = carriedForward(readStamps(cwd), receipt.stamps);
  writeRecord(path, { tree, tier, ...(base === undefined ? {} : { base }), labels, ...(stamps === undefined ? {} : { stamps }) });
}

/** Withdraws the recorded receipt, so it vouches for no tree, while keeping its stamps on record for {@link readStamps}; with no stamps, removes it. */
export function withdrawReceipt(cwd: string): void {
  const path = worktreeGitPath(cwd, RECEIPT_FILE);
  if (path === undefined) return;
  const stamps = readStamps(cwd);
  if (stamps === undefined) removeQuietly(path);
  else writeRecord(path, { stamps });
}

/** Answers whether `receipt` vouches for a run of `wanted.labels` at `wanted.tier` over `wanted.tree`; a `runtime` receipt also needs `wanted.base`, since its narrowing read changes against it. */
export function receiptCovers(
  receipt: GateReceipt,
  wanted: { tree: string; tier: GateTier; base?: string | undefined; labels: readonly string[] },
): boolean {
  if (receipt.tier === "runtime" && receipt.base !== wanted.base) return false;
  return receipt.tree === wanted.tree && rank(receipt.tier) >= rank(wanted.tier) && wanted.labels.every((label) => receipt.labels.includes(label));
}
