import type { Result } from "../../../result/types";
import type { ZoneRule } from "../../../site/types";

/** A rule forge writes: a site builder's output plus the `ref` that marks it as forge's. @internal */
export type OwnedZoneRule = ZoneRule & { ref: string };

/** A rule as Cloudflare returns it, carrying its `id`, `ref`, `version` and any field this tool does not model. @internal */
export type RemoteZoneRule = ZoneRule & { id?: string; ref?: string; version?: string; last_updated?: string };

/** What the run does, or did, to one rule. @internal */
export type ZoneRuleAction = "in-sync" | "create" | "update" | "delete" | "adopt" | "keep" | "created" | "updated" | "deleted" | "adopted";

/** One rule's line in the report. @internal */
export interface ZoneRuleRow {
  /** The forge `ref`, or a foreign rule's own `ref` when it has one. */
  ref: string | null;
  owner: "forge" | "foreign";
  action: ZoneRuleAction;
  description: string;
  warning?: string;
}

/** Per forge `ref`, whether an unmarked remote rule is forge's own from before rules carried a `ref`. @internal */
export type AdoptableRules = Readonly<Record<string, (rule: RemoteZoneRule) => boolean>>;

/** Per forge `ref`, whether a foreign remote rule looks like forge's own from before rules carried a `ref`. @internal */
export type LookalikeRules = Readonly<Record<string, (rule: RemoteZoneRule) => boolean>>;

/** A phase's merge: the rule list to write, one row per rule, and whether forge's rules already match. @internal */
export type PhaseRulesPlan = Result<{ rules: RemoteZoneRule[]; rows: ZoneRuleRow[]; inSync: boolean }, string>;
