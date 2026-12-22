import type { ZoneRule } from "../../../site/types";
import type { ResolvedFlags } from "../../cli/types";
import type { CfCredentialEnv, WranglerConfig } from "../types";
import type { ZONE_FLAGS } from "./commands";

/** A rule forge writes: a site builder's output plus the `ref` that marks it as forge's. @internal */
export type OwnedZoneRule = ZoneRule & { ref: string };

/** A rule as Cloudflare returns it, carrying its `id`, `ref`, `version` and any field this tool does not model. @internal */
export type RemoteZoneRule = ZoneRule & { id?: string; ref?: string; version?: string; last_updated?: string };

/** What the run does, or did, to one rule. @internal */
export type ZoneRuleAction = "in-sync" | "create" | "update" | "delete" | "keep" | "created" | "updated" | "deleted";

/** One rule's line in the report. @internal */
export interface ZoneRuleRow {
  /** The forge `ref`, or a foreign rule's own `ref` when it has one. */
  ref: string | null;
  owner: "forge" | "foreign";
  action: ZoneRuleAction;
  description: string;
}

/** A phase's merge: the rule list to write, one row per rule, and whether forge's rules already match. @internal */
export interface PhaseRulesPlan {
  rules: RemoteZoneRule[];
  rows: ZoneRuleRow[];
  inSync: boolean;
}

/** What the route check compares: the origin host, the redirect hosts, and the wrangler config. @internal */
export interface RouteCheckInput {
  readonly originHost: string;
  readonly redirectHosts: readonly string[];
  readonly wrangler: WranglerConfig;
}

/** One route problem: a route on an undeclared host, or an origin host no route serves. @internal */
export type RouteFinding =
  | { readonly kind: "undeclared-host"; readonly pattern: string; readonly host: string }
  | { readonly kind: "origin-unrouted"; readonly host: string };

/** The Worker routes check for one wrangler config: its findings, or why it was not checked. @internal */
export type RouteReport =
  | { readonly wrangler: string; readonly checked: true; readonly findings: readonly RouteFinding[] }
  | { readonly wrangler: string; readonly checked: false; readonly reason: string };

/** One phase's reconciliation: what is there, what forge would write, and one row per rule. @internal */
export interface PhasePlan {
  /** The `sync zone` name for this phase — `firewall` or `redirect`. */
  name: string;
  phase: string;
  desired: OwnedZoneRule[];
  remote: RemoteZoneRule[] | null;
  remoteDescription?: string | undefined;
  exists?: boolean;
  /** The merged rule list a write would send. */
  rules?: RemoteZoneRule[];
  rows?: ZoneRuleRow[];
  inSync?: boolean;
  error?: string;
  /** The upstream message, printed under the table. */
  errorDetail?: string;
}

/** One zone sync: the apex, whether it committed, each phase's plan, and the routes report. @internal */
export interface ZoneRun {
  readonly apex: string | undefined;
  readonly commit: boolean;
  readonly committed: boolean;
  readonly plans: readonly PhasePlan[];
  readonly routes: RouteReport;
}

interface ZonePhaseReport {
  readonly phase: string;
  readonly inSync: boolean;
  readonly desired: readonly OwnedZoneRule[];
  readonly remote: readonly RemoteZoneRule[] | null;
  readonly rules: readonly ZoneRuleRow[];
  readonly error?: string;
  readonly errorDetail?: string | undefined;
}

/** A zone sync as `--json` prints it: the zone, whether it committed, each phase, and the routes report. @internal */
export interface ZoneReport {
  readonly zone: string | undefined;
  readonly committed: boolean;
  readonly phases: readonly ZonePhaseReport[];
  readonly routes: RouteReport;
}

/** What `forge cf sync zone` reaches the world through, each defaulting to the process's own. @public */
export interface ZoneCommandDeps {
  readonly cwd?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly env?: CfCredentialEnv;
}

/** The flags a zone sync reads, as parsed or as `forge cf apply` passes them. @internal */
export type SyncZoneFlags = Partial<ResolvedFlags<typeof ZONE_FLAGS>>;
