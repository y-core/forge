import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseJsoncTree } from "../cli/jsonc";
import { isWorktreeRoot, worktreeChanges, worktreeSourcesAt, worktreeTree } from "../cli/worktree";
import { findPass, installedForgeDigest, isForgePackage, readReceipt } from "./receipt";
import { holdsPass, isTouchedBy, isWidenedBy } from "./steps";
import type { CarriedPasses, GateTier, ReceiptKey, StampReadings, Step, StepPass } from "./types";

const MANIFEST = "package.json";

const RELEASE_FILES: readonly string[] = [MANIFEST, "CHANGELOG.md", "config/changelog-sections.json"];

/** Splits a `package.json` source around its top-level `version` value, quotes included; `undefined` unless it holds exactly one, a string. @internal */
export function splitManifestVersion(raw: string): { before: string; version: string; after: string } | undefined {
  const tree = parseJsoncTree(raw);
  const members = tree.ok && tree.data.kind === "object" ? tree.data.members.filter((member) => member.key === "version") : [];
  const [member] = members;
  if (member === undefined || members.length > 1 || member.value.kind !== "string") return undefined;
  const { start, end } = member.value;
  return { before: raw.slice(0, start), version: raw.slice(start, end), after: raw.slice(end) };
}

function changesVersionAlone(cwd: string, committed: string | null | undefined): boolean {
  if (typeof committed !== "string") return false;
  let written: string;
  try {
    written = readFileSync(join(cwd, MANIFEST), "utf-8");
  } catch {
    return false;
  }
  const [from, to] = [splitManifestVersion(committed), splitManifestVersion(written)];
  if (from === undefined || to === undefined) return false;
  return from.before === to.before && from.after === to.after && from.version !== to.version;
}

async function outlastsRelease(
  step: Step,
  pass: StepPass,
  { changed, cwd, stamps }: { changed: readonly string[]; cwd: string; stamps: StampReadings },
): Promise<boolean> {
  if (step.everyRun === true) return false;
  if (step.releaseCarries === "restamped") return true;
  // A carried step has no change to judge, whatever base its pass names.
  if (!holdsPass(step, pass, { stamps, base: undefined, changed: false })) return false;
  if (step.releaseCarries === true) return true;
  return !isTouchedBy(step, changed) && !(await isWidenedBy(step, changed, cwd));
}

/** The passes on `HEAD`'s own tree that still answer for `wanted.steps`, over a release's edits or none; `undefined` when no pass may be carried. @internal */
export async function planCarry(
  cwd: string,
  wanted: { tier: GateTier; key: Omit<ReceiptKey, "tree">; base: string | undefined; steps: readonly Step[]; stamps: StampReadings },
): Promise<CarriedPasses | undefined> {
  const { tier, key, base, steps, stamps } = wanted;
  if (tier !== "push" || !isWorktreeRoot(cwd)) return undefined;
  const tree = worktreeTree(cwd);
  const changed = worktreeChanges(cwd);
  const committed = worktreeSourcesAt(cwd, RELEASE_FILES);
  if (tree === undefined || changed === undefined || committed === undefined) return undefined;
  if (changed.length > 0) {
    const releaseShaped = changed.every((path) => RELEASE_FILES.includes(path));
    if (!releaseShaped || !changesVersionAlone(cwd, committed.get(MANIFEST))) return undefined;
  }

  // Forge's own release changes the digest of the forge judging it, so HEAD's passes are looked up under the one HEAD's files give.
  const forge = isForgePackage(cwd) ? installedForgeDigest(undefined, committed) : key.forge;
  const onHead = readReceipt(cwd, { ...key, tree, forge });
  const passes: Record<string, StepPass> = {};
  for (const step of steps) {
    const pass = findPass(onHead, step.label);
    if (pass === undefined || !(await outlastsRelease(step, pass, { changed, cwd, stamps }))) continue;
    passes[step.label] = { base: step.judgesChange === true ? base : undefined, stamp: pass.stamp, carriedFrom: pass.carriedFrom ?? tree };
  }
  return { tree, passes };
}
