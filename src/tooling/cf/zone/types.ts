import type { Result } from "../../../result/types";
import type { ZoneRule } from "../../../site/types";
import type { WranglerConfig } from "../types";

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

export interface RouteCheckInput {
  readonly originHost: string;
  readonly redirectHosts: readonly string[];
  readonly wrangler: WranglerConfig;
}

export type RouteFinding =
  | { readonly kind: "undeclared-host"; readonly pattern: string; readonly host: string }
  | { readonly kind: "origin-unrouted"; readonly host: string };

export type RouteReport =
  | { readonly wrangler: string; readonly checked: true; readonly findings: readonly RouteFinding[] }
  | { readonly wrangler: string; readonly checked: false; readonly reason: string };

/** One phase's reconciliation: what is there, what forge would write, and one row per rule. @internal */
export interface PhasePlan {
  /** The `sync zone` name for this phase — `firewall` or `redirect`. */
  name: string;
  phase: string;
  desired: OwnedZoneRule[];
  /** Unmarked remote rules forge claims as its own, per `ref`. */
  adoptable: AdoptableRules;
  lookalike: LookalikeRules;
  remote: RemoteZoneRule[] | null;
  remoteDescription?: string | undefined;
  /** Whether the entry point ruleset exists, so a write knows whether it is creating it. */
  exists?: boolean;
  /** The merged rule list a write would send. */
  rules?: RemoteZoneRule[];
  rows?: ZoneRuleRow[];
  inSync?: boolean;
  error?: string;
  /** The upstream message, printed under the table — too long for the row, too useful to drop. */
  errorDetail?: string;
}

export interface ZoneRun {
  readonly apex: string | undefined;
  readonly commit: boolean;
  readonly committed: boolean;
  readonly plans: readonly PhasePlan[];
  readonly routes: RouteReport;
}

export interface ZonePhaseReport {
  readonly phase: string;
  readonly inSync: boolean;
  readonly desired: readonly OwnedZoneRule[];
  readonly remote: readonly RemoteZoneRule[] | null;
  readonly rules: readonly ZoneRuleRow[];
  readonly error?: string;
  readonly errorDetail?: string | undefined;
}

export interface ZoneReport {
  readonly zone: string | undefined;
  readonly committed: boolean;
  readonly phases: readonly ZonePhaseReport[];
  readonly routes: RouteReport;
}
