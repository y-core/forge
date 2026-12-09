import type { ZoneRule } from "../../../site/types";
import type { OwnedZoneRule, PhaseRulesPlan, RemoteZoneRule, ZoneRuleAction, ZoneRuleRow } from "./types";

/** The `ref` of each rule `cf sync zone` owns, one per slot. @internal */
export const ZONE_RULE_REFS = { allow: "forge:firewall:allow", redirect: "forge:redirect:apex" } as const;

const FORGE_REFS: ReadonlySet<string> = new Set<string>(Object.values(ZONE_RULE_REFS));

const READ_ONLY_FIELDS = new Set(["version", "last_updated"]);

/** Whether a `ref` is one of `ZONE_RULE_REFS`. @internal */
export function isForgeRef(ref: string | undefined | null): ref is string {
  return typeof ref === "string" && FORGE_REFS.has(ref);
}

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

function writeBack(rule: RemoteZoneRule): RemoteZoneRule {
  return Object.fromEntries(Object.entries(rule).filter(([field]) => !READ_ONLY_FIELDS.has(field))) as RemoteZoneRule;
}

/** Merges forge's rules into a phase by `ref`, writing every foreign rule back as read and in place. @internal */
export function planPhaseRules(desired: readonly OwnedZoneRule[], remote: readonly RemoteZoneRule[]): PhaseRulesPlan {
  const wanted = new Map(desired.map((rule) => [rule.ref, rule]));
  const placed = new Set<string>();
  const rules: RemoteZoneRule[] = [];
  const rows: ZoneRuleRow[] = [];

  for (const existing of remote) {
    const ref = existing.ref;
    if (!isForgeRef(ref)) {
      rules.push(writeBack(existing));
      rows.push({ ref: ref ?? null, owner: "foreign", action: "keep", description: existing.description });
      continue;
    }
    const rule = wanted.get(ref);
    if (rule === undefined || placed.has(ref)) {
      rows.push({ ref, owner: "forge", action: "delete", description: existing.description });
      continue;
    }
    placed.add(ref);
    rules.push({ ...rule, ...(existing.id === undefined ? {} : { id: existing.id }) });
    rows.push({ ref, owner: "forge", action: comparable(existing) === comparable(rule) ? "in-sync" : "update", description: rule.description });
  }

  for (const rule of desired) {
    if (placed.has(rule.ref)) continue;
    rules.push({ ...rule });
    rows.push({ ref: rule.ref, owner: "forge", action: "create", description: rule.description });
  }

  return { rules, rows, inSync: rows.every((row) => row.action === "in-sync" || row.action === "keep") };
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
    default:
      return action;
  }
}
