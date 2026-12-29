import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { GateTier, ResolvedTier, ResolvedTiers, Step, StepsConfig, StepTiers, TierEntry, TierRef } from "./types";
import { GATE_TIERS } from "./types";

/** Names a lower tier whose resolved rows a tier includes in place. @public */
export function createTierRef<T extends GateTier>(name: T): TierRef<T> {
  return { tier: name };
}

/** Types the `stepsConfig` export of a `config/steps.config.ts`. @public */
export function defineStepsConfig(config: StepsConfig): StepsConfig {
  return config;
}

function isTierRef(entry: Step | TierRef): entry is TierRef {
  return !("label" in entry);
}

function readTierEntries<K extends GateTier>(tiers: StepTiers, key: K): readonly (Step | TierRef)[] | undefined {
  return tiers[key];
}

/** Every step a table declares directly, its tiers walked in ascending order and each tier's order kept. @public */
export function flattenStepTiers(tiers: StepTiers): readonly Step[] {
  return GATE_TIERS.flatMap((key) => (readTierEntries(tiers, key) ?? []).filter((entry): entry is Step => !isTierRef(entry)));
}

/** Whether a loaded `stepsConfig` export is a `defineStepsConfig` table. @public */
export function isStepsConfig(value: unknown): value is StepsConfig {
  if (typeof value !== "object" || value === null) return false;
  const tiers = (value as { tiers?: unknown }).tiers;
  return typeof tiers === "object" && tiers !== null && !Array.isArray(tiers);
}

/** The remedy for a name that is no tier: the known tiers, and `push` where the name is its former one. @internal */
export function describeKnownTiers(unknown: readonly string[]): string {
  const renamed = unknown.includes("scheduled") ? " `scheduled` is now `push` — rename it." : "";
  return `Known tiers: ${GATE_TIERS.join(", ")}.${renamed}`;
}

function listUnknownTiers(tiers: StepTiers): readonly string[] {
  return Object.keys(tiers).filter((key) => !GATE_TIERS.some((known) => known === key));
}

/** Concatenates two tables tier by tier, `a`'s rows first, declaring each tier either declares and keeping a key that names no tier for `resolveTiers` to refuse. @public */
export function mergeTiers(a: StepTiers, b: StepTiers): StepTiers {
  const mergeKey = <K extends GateTier>(key: K): [K, readonly TierEntry<K>[]][] => {
    const left: readonly TierEntry<K>[] | undefined = a[key];
    const right: readonly TierEntry<K>[] | undefined = b[key];
    if (left === undefined && right === undefined) return [];
    return [[key, [...(left ?? []), ...(right ?? [])]]];
  };
  const keys = new Set([...GATE_TIERS, ...listUnknownTiers(a), ...listUnknownTiers(b)]) as ReadonlySet<GateTier>;
  return Object.fromEntries([...keys].flatMap((key) => mergeKey(key))) as StepTiers;
}

function findDuplicateLabels(steps: readonly Step[]): readonly string[] {
  const labels = steps.map((step) => step.label);
  return [...new Set(labels.filter((label, index) => labels.indexOf(label) !== index))];
}

function findNearestTierBelow(resolved: Partial<Record<GateTier, ResolvedTier>>, key: GateTier): [GateTier, ResolvedTier] | undefined {
  for (let index = GATE_TIERS.indexOf(key) - 1; index >= 0; index--) {
    const below = GATE_TIERS[index];
    const found = below === undefined ? undefined : resolved[below];
    if (below !== undefined && found !== undefined) return [below, found];
  }
  return undefined;
}

/** Expands every `createTierRef()` reference in place, runs an undeclared tier as the nearest declared one below it, and refuses a key that names no tier, a reference to a non-lower tier or to one nothing below declares, and a label a tier holds twice. @public */
export function resolveTiers(tiers: StepTiers): Result<ResolvedTiers, string> {
  const unknown = listUnknownTiers(tiers);
  if (unknown.length > 0) {
    const named = unknown.map((key) => `"${key}"`).join(", ");
    return err(`The step table declares an unknown tier: ${named}. ${describeKnownTiers(unknown)}`);
  }

  const resolved: Partial<Record<GateTier, ResolvedTier>> = {};

  for (const key of GATE_TIERS) {
    const entries = readTierEntries(tiers, key);
    if (entries === undefined) {
      const below = findNearestTierBelow(resolved, key);
      if (below !== undefined) resolved[key] = { steps: below[1].steps, home: below[1].home, from: below[1].from ?? below[0] };
      continue;
    }

    const steps: Step[] = [];
    const home: Record<string, GateTier> = {};
    for (const entry of entries) {
      if (!isTierRef(entry)) {
        steps.push(entry);
        home[entry.label] = key;
        continue;
      }
      const ref = entry.tier;
      if (GATE_TIERS.indexOf(ref) >= GATE_TIERS.indexOf(key)) {
        return err(`The ${key} tier includes createTierRef("${ref}"), which is not below it — a tier may include only a lower one.`);
      }
      const included = resolved[ref];
      if (included === undefined) {
        return err(
          `The ${key} tier includes createTierRef("${ref}"), which neither the table nor any tier below it declares — add a \`${ref}\` key, or drop the reference.`,
        );
      }
      steps.push(...included.steps);
      Object.assign(home, included.home);
    }

    const duplicated = findDuplicateLabels(steps);
    if (duplicated.length > 0) {
      return err(
        `Duplicate step label in the ${key} tier: ${duplicated.join(", ")}. A label is the \`--only\` token and the name reported on failure, so it must name exactly one step.`,
      );
    }
    resolved[key] = { steps, home };
  }

  return ok(resolved);
}
