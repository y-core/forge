import type { Result } from "../../../../result/types";
import type {
  CfApiClientError,
  CfD1Database,
  DescribeCfFailureOptions,
  CfTokenPermission,
  CfWorkerBuildSettings,
  CfWorkerScript,
} from "../../api/types";
import type { CfClient } from "../../api/types";
import type { SecretsHandlerOptions } from "../../secrets/types";
import type { CfAuth, ResolvedPrefix, ResourceType, SyncResult, WranglerConfig, WranglerEnvironmentConfig } from "../../types";

/** What every handler reconciles against. @internal */
export interface HandlerContext {
  auth: CfAuth;
  /** Seed for {@link prefix}, and the Worker script every request addresses. */
  scriptName: string;
  prefix: ResolvedPrefix;
  projectPrefix?: ResolvedPrefix;
  dryRun: boolean;
  fetch: typeof globalThis.fetch;
  adopt?: boolean;
  orphans?: OrphanContext;
  workerScripts?: WorkerScriptListing;
}

/** Lists the account's Worker scripts, answering every call after the first from the first one's request. @internal */
export type WorkerScriptListing = () => Promise<Result<readonly CfWorkerScript[], CfApiClientError>>;

/** Which orphaned resources a run may delete, whether data-holding ones may go, and whether it runs in a sandbox. @internal */
export interface OrphanContext {
  readonly prune: readonly string[];
  readonly pruneData: boolean;
  readonly sandboxed: boolean;
}

/** A handler's reconciled config entries together with one result row per binding. @internal */
export interface ReconcileResult<TLocal> {
  entries: TLocal[];
  results: import("../../types").SyncResult[];
  /** Remarks about the resource type as a whole, for things that are not a binding. */
  notes?: string[];
}

/** A pass over the whole config after a handler's own reconcile, for what lives outside the top-level entries it extracts. @internal */
export type ConfigPass = (
  config: WranglerConfig,
  ctx: HandlerContext,
) => Promise<{ config: WranglerConfig; results: SyncResult[]; notes?: string[] }>;

/** Extracts one resource type's bindings from a wrangler config and reconciles them against the account. @internal */
export interface ResourceHandler<TLocal = unknown> {
  readonly type: ResourceType;
  readonly displayName: string;
  /** Reconcile even when extract() yields nothing. */
  readonly reportsEmpty?: boolean;
  extract(config: WranglerConfig): TLocal[];
  reconcile(entries: TLocal[], ctx: HandlerContext): Promise<ReconcileResult<TLocal>>;
  readonly reconcileConfig?: ConfigPass;
}

/** What a handler that performs no API call knows about its bindings. @internal */
export type Verification = { kind: "no-remote-object"; reason: string };

/** One remote resource, reduced to the id and name reconciliation compares it by. @internal */
export interface RemoteResource {
  /** Absent for a resource the API gives no id — an R2 bucket is named and nothing more. */
  id?: string;
  name: string;
  /** The jurisdiction whose listing holds it, absent for the listing that names none. */
  jurisdiction?: string;
}

/** The per-resource part of the provision ladder: everything the handlers do not share. @internal */
export interface ProvisionSpec<TLocal extends { binding: string }> {
  type: ResourceType;
  displayName: string;
  /** The token permission this product's list, create and delete need, which an auth failure names. */
  permission: CfTokenPermission;
  extract(config: WranglerEnvironmentConfig): TLocal[];
  list(client: CfClient, accountId: string, ctx: HandlerContext): Promise<Result<RemoteResource[], CfApiClientError>>;
  create(client: CfClient, accountId: string, name: string, ctx: HandlerContext, entry: TLocal): Promise<Result<RemoteResource, CfApiClientError>>;
  naming(prefix: ResolvedPrefix, binding: string): string;
  /** Absent when the resource has no id. */
  localId?(entry: TLocal): string | undefined;
  /** The form Cloudflare gives this type's ids. A configured id of another form is a placeholder, which `--commit` replaces. Absent, every id counts. */
  remoteIdForm?: RegExp;
  /** Absent when a config name never overrides the computed one — a KV title is always recomputed. */
  localName?(entry: TLocal): string | undefined;
  writeback(entry: TLocal, remote: RemoteResource, name: string): TLocal;
  /** The R2 jurisdiction the entry declares, which every request for it names. Absent on a type that has none. */
  jurisdiction?(entry: TLocal): string | undefined;
  hasWritableId: boolean;
  destroysData: boolean;
  nameHead(prefix: ResolvedPrefix): string;
  declared(block: WranglerEnvironmentConfig, prefix: ResolvedPrefix): readonly string[];
  guardDelete?(client: CfClient, accountId: string, remote: RemoteResource): Promise<Result<string | undefined, CfApiClientError>>;
  remove(client: CfClient, accountId: string, remote: RemoteResource): Promise<Result<unknown, CfApiClientError>>;
}

/** A handler that creates its resources, carrying the config pass that finds and prunes orphans. @internal */
export interface ProvisionedHandler<TLocal> extends ResourceHandler<TLocal> {
  readonly reconcileConfig: ConfigPass;
}

/** The account's D1 databases as one sync run has seen them: listed once, with each database the run creates appended. @internal */
export interface D1Inventory {
  list(): Promise<Result<CfD1Database[], CfApiClientError>>;
  /** Takes the answer to every create the run sends, a refused one included. */
  record(created: Result<CfD1Database, CfApiClientError>): void;
  attemptedCreate(): boolean;
}

/** What building the handler set for one invocation needs: where the config lives and the secrets to reconcile. @internal */
export interface HandlerBuildOptions {
  /** Path to the wrangler config as given; the Workers Builds handlers read the package beside it. */
  configPath: string;
  /** What the secrets handler reconciles against; absent, it reconciles nothing. */
  secrets?: SecretsHandlerOptions;
}

/** How a row identifies the binding it is about. @internal */
export interface RowIdentity {
  binding: string;
  remoteName?: string;
}

/** How a failed Cloudflare call is worded on a binding's row: redacted or not, and which permission or API it names. @internal */
export type FailureRowOptions = DescribeCfFailureOptions & { authUnavailable?: boolean };

/** One Workers Builds settings scope, by its API key and report label. @internal */
export type BuildScope = { readonly key: "production_settings" | "previews_base_config"; readonly label: "production" | "previews" };

/** What reading a Worker's Workers Builds settings found. @internal */
export type BuildSettingsRead =
  | { kind: "read"; path: string; tag: string; settings: CfWorkerBuildSettings; scopes: BuildScope[] }
  | { kind: "unavailable"; detail: string }
  | { kind: "scripts-failed"; error: CfApiClientError }
  | { kind: "settings-failed"; error: CfApiClientError };

/** One auto-building Preview: its own deploy command, or why it could not be read. @internal */
export type PreviewSettings =
  | { kind: "read"; branch: string; deployCommand: string | undefined }
  | { kind: "failed"; branch: string; error: CfApiClientError };

/** What reading a Worker's Workers Builds Previews found. @internal */
export type PreviewsRead = { kind: "read"; previews: PreviewSettings[]; manualOnly: number } | { kind: "list-failed"; error: CfApiClientError };
