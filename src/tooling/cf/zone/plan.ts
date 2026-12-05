import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import type { ZoneRule } from "../../../site/types";
import type { AdoptableDescriptions, OwnedZoneRule, PhaseRulesPlan, RemoteZoneRule, ZoneRuleAction, ZoneRuleRow } from "./types";

/** The `ref` prefix that marks a zone rule as forge's; every other rule is foreign and is never changed. */
const FORGE_REF_PREFIX = "forge:";

/** The `ref` of each rule `cf sync zone` owns, one per slot. @internal */
export const ZONE_RULE_REFS = { allow: "forge:firewall:allow", redirect: "forge:redirect:apex" } as const;

/** Fields Cloudflare sets on every write and refuses or ignores on the way back in. */
const READ_ONLY_FIELDS = new Set(["version", "last_updated"]);

/** Whether a `ref` marks a rule as forge's. @internal */
export function isForgeRef(ref: string | undefined | null): ref is string {
  return typeof ref === "string" && ref.startsWith(FORGE_REF_PREFIX);
}

/** Recursively sorts object keys, leaving array order intact, so a comparison is about values. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
}

/** The fields this tool sets, so a remote rule is compared on those and not on `id` or `version`. */
function comparable(rule: ZoneRule): string {
  return JSON.stringify(
    canonical({
      action: rule.action,
      expression: rule.expression,
      description: rule.description,
      enabled: rule.enabled,
      action_parameters: rule.action_parameters ?? null,
    }),
  );
}

/** A foreign rule as it was read, less the fields Cloudflare alone writes. */
function writeBack(rule: RemoteZoneRule): RemoteZoneRule {
  return Object.fromEntries(Object.entries(rule).filter(([field]) => !READ_ONLY_FIELDS.has(field))) as RemoteZoneRule;
}

/** Which unmarked remote rule each absent forge rule claims, refusing a slot two rules could fill. */
function planAdoption(
  desired: readonly OwnedZoneRule[],
  remote: readonly RemoteZoneRule[],
  adoptable: AdoptableDescriptions,
): Result<Map<number, string>, string> {
  const adopted = new Map<number, string>();
  for (const rule of desired) {
    const matches = adoptable[rule.ref];
    if (matches === undefined || remote.some((existing) => existing.ref === rule.ref)) continue;
    const candidates = remote.flatMap((existing, at) =>
      !isForgeRef(existing.ref) && !adopted.has(at) && matches(existing.description) ? [at] : [],
    );
    if (candidates.length > 1) {
      const named = candidates.map((at) => JSON.stringify(remote[at]?.description)).join(" and ");
      return err(
        `${candidates.length} unmarked rules could be forge's ${rule.ref}: ${named}. Delete or rename all but one in the dashboard, then sync again`,
      );
    }
    const [only] = candidates;
    if (only !== undefined) adopted.set(only, rule.ref);
  }
  return ok(adopted);
}

/** Merges forge's rules into a phase by `ref`, writing every foreign rule back as read and in place. @internal */
export function planPhaseRules(
  desired: readonly OwnedZoneRule[],
  remote: readonly RemoteZoneRule[],
  adoptable: AdoptableDescriptions = {},
): PhaseRulesPlan {
  const adoption = planAdoption(desired, remote, adoptable);
  if (!adoption.ok) return adoption;

  const wanted = new Map(desired.map((rule) => [rule.ref, rule]));
  const placed = new Set<string>();
  const rules: RemoteZoneRule[] = [];
  const rows: ZoneRuleRow[] = [];

  remote.forEach((existing, at) => {
    const claimed = adoption.data.get(at);
    const ref = claimed ?? existing.ref;
    if (!isForgeRef(ref)) {
      rules.push(writeBack(existing));
      rows.push({ ref: existing.ref ?? null, owner: "foreign", action: "keep", description: existing.description });
      return;
    }
    const rule = wanted.get(ref);
    if (rule === undefined || placed.has(ref)) {
      rows.push({ ref, owner: "forge", action: "delete", description: existing.description });
      return;
    }
    placed.add(ref);
    rules.push({ ...rule, ...(existing.id === undefined ? {} : { id: existing.id }) });
    const action = claimed !== undefined ? "adopt" : comparable(existing) === comparable(rule) ? "in-sync" : "update";
    rows.push({ ref, owner: "forge", action, description: claimed !== undefined ? existing.description : rule.description });
  });

  for (const rule of desired) {
    if (placed.has(rule.ref)) continue;
    rules.push({ ...rule });
    rows.push({ ref: rule.ref, owner: "forge", action: "create", description: rule.description });
  }

  return ok({ rules, rows, inSync: rows.every((row) => row.action === "in-sync" || row.action === "keep") });
}

/** The past tense of a planned action, once the phase's write succeeded. @internal */
export function committedAction(action: ZoneRuleAction): ZoneRuleAction {
  switch (action) {
    case "create":
      return "created";
    case "update":
      return "updated";
    case "delete":
      return "deleted";
    case "adopt":
      return "adopted";
    default:
      return action;
  }
}
