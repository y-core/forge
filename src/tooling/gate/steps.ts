import { matchesGlob } from "node:path";

import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { splitList } from "../cli/parse";
import type {
  CheckStep,
  EveryRunCheckStep,
  GateTier,
  ResolvedTiers,
  SelectionPlan,
  StampReadings,
  Step,
  StepPass,
  StepReach,
  StepRequirement,
} from "./types";
import { GATE_TIERS } from "./types";

/** Paths every step reads, so a change to one selects the whole table under `--affected`. @public */
export const DEFAULT_GATE_INPUTS: readonly string[] = ["package.json", "bun.lock", "bunfig.toml", "tsconfig*.json", "config/**", "../**"];

/** Narrows a step to the in-process variant. @public */
export function isCheckStep(step: Step): step is CheckStep | EveryRunCheckStep {
  return step.run !== undefined;
}

/** A step's dependencies as a list, in the order they are probed: none, one, or each of a list. @internal */
export function listRequirements(step: Step): readonly StepRequirement[] {
  const required = step.requires;
  if (required === undefined) return [];
  return isRequirementList(required) ? required : [required];
}

function isRequirementList(required: StepRequirement | readonly StepRequirement[]): required is readonly StepRequirement[] {
  return Array.isArray(required);
}

function rank(tier: GateTier): number {
  return GATE_TIERS.indexOf(tier);
}

/** Whether an absent prerequisite fails a run at `tier` rather than skipping its step. @internal */
export function failsWhenAbsent(tier: GateTier): boolean {
  return rank(tier) >= rank("runtime");
}

function describe(tier: GateTier): string {
  return `a ${tier} run`;
}

function matchesAnyFile(glob: string, files: readonly string[]): boolean {
  return files.some((path) => matchesGlob(path, glob));
}

function isDeadGlob(glob: string, files: readonly string[]): boolean {
  if (!glob.includes("/") || glob.startsWith("../") || matchesAnyFile(glob, files)) return false;
  const segments = glob.split("/");
  const wild = segments.findIndex((segment) => /[*?[{]/.test(segment));
  const base = (wild === -1 ? segments : segments.slice(0, wild)).join("/");
  return base !== "" && !files.some((path) => path === base || path.startsWith(`${base}/`));
}

function findDeadGlob(steps: readonly Step[], files: readonly string[]): string | undefined {
  for (const step of steps) {
    const dead = (step.watches ?? []).find((glob) => isDeadGlob(glob, files));
    if (dead !== undefined) {
      return `Step "${step.label}" declares \`watches\` glob "${dead}", which matches no file in the work tree — a renamed path no longer reaches the step, so update the glob.`;
    }
  }
  return undefined;
}

function findTableError(steps: readonly Step[], files: readonly string[] | undefined): string | undefined {
  for (const step of steps) {
    if (step.watches === undefined) continue;
    if (step.watches.length === 0) return `Step "${step.label}" declares an empty \`watches\` — omit it to run the step on every change.`;
    const negated = step.watches.find((entry) => entry.startsWith("!"));
    if (negated !== undefined) {
      return `Step "${step.label}" declares \`watches\` entry "${negated}" — a declaration only widens, so \`!\` exclusions are refused.`;
    }
  }

  return files === undefined ? undefined : findDeadGlob(steps, files);
}

/** Whether `changed` holds a path `step` watches; a step that declares no `watches` is touched by any change. @internal */
export function isTouchedBy(step: Step, changed: readonly string[]): boolean {
  if (changed.length === 0) return false;
  return step.watches === undefined || step.watches.some((glob) => changed.some((path) => matchesGlob(path, glob)));
}

/** Whether `pending` holds a path the step's `widen` answers; a rejection counts as one. @internal */
export async function isWidenedBy(step: Step, pending: readonly string[], cwd: string): Promise<boolean> {
  const widen = step.widen;
  if (widen === undefined || pending.length === 0) return false;
  try {
    const paths = new Set(await widen(cwd));
    return pending.some((path) => paths.has(path));
  } catch {
    return true;
  }
}

function matchesAny(changed: readonly string[], globs: readonly string[]): boolean {
  return changed.some((path) => globs.some((glob) => matchesGlob(path, glob)));
}

function resolveReach(
  step: Step,
  tier: GateTier,
  pending: readonly string[] | undefined,
  wide: { gate: boolean; forced: boolean },
  home: GateTier | undefined,
): StepReach {
  if (step.everyRun === true || tier !== "runtime" || pending === undefined || home !== "runtime" || wide.gate || wide.forced) return "whole";
  return isTouchedBy(step, pending) ? "whole" : "untouched";
}

/** Resolves which rows of a resolved table run at `tier`, and how each runs, under `--only`, the changed paths and the stale stamps. @public */
export function selectStepRuns(
  table: ResolvedTiers,
  opts: {
    tier: GateTier;
    only?: readonly string[];
    changed?: readonly string[];
    pending?: readonly string[];
    gateInputs?: readonly string[];
    files?: readonly string[];
    stale?: readonly string[];
  },
): Result<SelectionPlan, string> {
  const every = [...new Set(GATE_TIERS.flatMap((key) => table[key]?.steps ?? []))];
  const malformed = findTableError(every, opts.files);
  if (malformed !== undefined) return err(malformed);

  const run = table[opts.tier];
  if (run === undefined) {
    return err(`The step table declares neither the ${opts.tier} tier nor any tier below it — add a \`${opts.tier}\` key under \`tiers\`.`);
  }
  const inTier = run.steps;
  const known = inTier.map((step) => step.label);

  const only = opts.only !== undefined && opts.only.length === 0 ? undefined : opts.only;

  let selected = inTier;
  const wanted = only === undefined ? [] : splitList(only);
  if (only !== undefined) {
    for (const label of wanted) {
      if (!known.includes(label)) {
        return err(`Unknown --only label: "${label}". Known labels for ${describe(opts.tier)}: ${known.join(", ")}`);
      }
    }
    selected = inTier.filter((step) => wanted.includes(step.label));
  }

  const inputs = [...DEFAULT_GATE_INPUTS, ...(opts.gateInputs ?? [])];
  const changed = opts.changed;
  const stale = new Set(opts.stale);
  if (changed !== undefined && !matchesAny(changed, inputs))
    selected = selected.filter((step) => isTouchedBy(step, changed) || stale.has(step.label));

  if (selected.length === 0 && changed === undefined) {
    const scope = only === undefined ? "" : ` from --only "${only.join(" ")}"`;
    return err(`No steps selected for ${describe(opts.tier)}${scope} — refusing to report a green gate that ran nothing.`);
  }

  const pending = opts.pending;
  const gateWide = pending !== undefined && matchesAny(pending, inputs);
  const reach = Object.fromEntries(
    selected.map((step) => [
      step.label,
      resolveReach(step, opts.tier, pending, { gate: gateWide, forced: wanted.includes(step.label) }, run.home[step.label]),
    ]),
  );

  return ok({ steps: selected, reach, total: inTier.length, scoped: changed !== undefined || selected.length < inTier.length });
}

/** Whether `pass` still answers for `step`, given what its stamp and the change since `HEAD` say now. @internal */
export function holdsPass(
  step: Step,
  pass: StepPass | undefined,
  now: { stamps: StampReadings; base: string | undefined; changed: boolean },
): pass is StepPass {
  if (pass === undefined || step.everyRun === true || now.stamps.unreadable.has(step.label)) return false;
  if (pass.stamp !== now.stamps.recorded[step.label]) return false;
  return step.judgesChange !== true || !now.changed || pass.base === now.base;
}
