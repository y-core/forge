import type { Colorize } from "../term/types";
import { SYNC_KINDS } from "./kinds/kinds";
import type { SyncKey } from "./kinds/types";

/** Cloudflare API credentials, always supplied from the environment or from flags. */
export interface CfAuth {
  readonly apiToken: string;
  readonly accountId: string;
}

/** The environment a remote command reads its Cloudflare credentials from, passed in so a test sets it. @internal */
export type CfCredentialEnv = Readonly<Record<string, string | undefined>>;

/** What `resolveCfAuth` resolves the credentials from: the environment, the token's scope a refusal names, the config's effective `account_id`, and the fetch the account lookup goes through. @internal */
export interface CfAuthRequest {
  readonly env: CfCredentialEnv;
  readonly scope: string;
  readonly accountId?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** Every resource type `forge cf sync` reconciles, in sync order: the keys of the `RESOURCE_KINDS` rows with a sync part (`kinds/kinds.ts`). */
export const RESOURCE_TYPES: readonly ResourceType[] = SYNC_KINDS.map((kind) => kind.key);

export type ResourceType = SyncKey;

/** A package.json's scripts, by name. @public */
export type PackageScripts = Readonly<Record<string, string>>;

/** The Workers Builds scope a deploy command runs in, which decides the forge verb it shall run. @public */
export type DeployScope = "production" | "preview";

/** A forge verb that uploads a Worker: `forge cf deploy`, `forge cf upload`, `forge cf preview` or `forge cf apply`. @public */
export type ForgeDeployVerb = "deploy" | "upload" | "preview" | "apply";

/** A forge deploy verb as a segment runs it: the verb, its command's words and the arguments the shell hands it. @internal */
export interface ForgeDeployRun {
  verb: ForgeDeployVerb;
  command: readonly string[];
  arguments: readonly string[];
}

/** Whether a deploy command runs its scope's forge verb, and the first reason it does not. @public */
export type DeployCommandVerdict =
  | { kind: "forge" }
  | { kind: "wrangler"; segment: string; script?: string }
  | { kind: "missing-script"; script: string }
  | { kind: "wrong-verb"; verb: ForgeDeployVerb; script?: string }
  | { kind: "wrong-arguments"; verb: ForgeDeployVerb; arguments: readonly string[]; script?: string }
  | { kind: "no-forge" };

export type PrefixStrategy = { kind: "project-name" } | { kind: "custom"; prefix: string } | { kind: "none" };

export type ResolvedPrefix = string; // empty string = no prefix

/** What a handler is saying about one binding, in a vocabulary uniform across every handler. */
export type SyncAction =
  | "in-sync"
  | "deploy-pushes"
  | "drift"
  | "would-create"
  | "created"
  | "would-adopt"
  | "adopted"
  | "updated"
  | "remote-only"
  | "unavailable"
  | "refused"
  | "error"
  | "missing"
  | "unverified"
  | "stale"
  | "would-delete"
  | "deleted";

/** How each action is spelled in a table cell. */
export const ACTION_LABELS: Record<SyncAction, string> = {
  "in-sync": "in sync",
  "deploy-pushes": "deploy pushes",
  drift: "drift",
  "would-create": "create on --commit",
  created: "created",
  "would-adopt": "adopt on --commit --adopt",
  adopted: "adopted",
  updated: "updated",
  "remote-only": "remote only",
  unavailable: "unavailable",
  refused: "refused",
  error: "error",
  missing: "missing",
  unverified: "unverified",
  stale: "stale — kept",
  "would-delete": "delete on --commit",
  deleted: "deleted",
};

export interface SyncResult {
  resourceType: ResourceType;
  binding: string;
  remoteName?: string | undefined;
  action: SyncAction;
  remoteId?: string | undefined;
  detail?: string | undefined;
  /** Where the name was found; undefined for a side that was never queried. */
  local?: boolean | undefined;
  remote?: boolean | undefined;
}

/** A remark about a whole resource type rather than about one binding. */
export interface SyncNote {
  resourceType: ResourceType;
  message: string;
}

export interface SyncOutput {
  results: SyncResult[];
  /** Remarks about a resource type as a whole; rendered under its section. */
  notes: SyncNote[];
  updatedConfig: WranglerConfig;
  configChanged: boolean;
  /** The Worker script every row was compared against. */
  scriptName: string;
  /** The resolved name prefix, so a report can state the naming convention it applied. */
  prefix: ResolvedPrefix;
}

export interface SyncConfig {
  auth: CfAuth;
  scriptName?: string | undefined;
  resources?: ResourceType[] | undefined;
  prefix?: PrefixStrategy | undefined;
  dryRun?: boolean | undefined;
  adopt?: boolean | undefined;
  pruneResources?: readonly string[] | undefined;
  pruneData?: boolean | undefined;
  processEnv?: CfCredentialEnv | undefined;
}

export interface KvNamespaceConfig {
  binding: string;
  id?: string;
  preview_id?: string;
}

export interface D1DatabaseConfig {
  binding: string;
  database_id?: string;
  database_name?: string;
  preview_database_id?: string;
  /** Where `wrangler d1 migrations` reads, relative to the config. Defaults to `migrations`. */
  migrations_dir?: string;
  /** The glob `wrangler d1 migrations` applies, relative to the config. Defaults to `${migrations_dir}/*.sql`. */
  migrations_pattern?: string;
  /** The table wrangler records applied migrations in. Defaults to `d1_migrations`. */
  migrations_table?: string;
}

export interface R2BucketConfig {
  binding: string;
  bucket_name?: string;
  preview_bucket_name?: string;
}

export interface QueueProducerConfig {
  binding: string;
  queue?: string;
  queue_id?: string;
}

export interface QueueConsumerConfig {
  queue: string;
  max_batch_size?: number;
  max_batch_timeout?: number;
  max_retries?: number;
  dead_letter_queue?: string;
}

export interface RateLimitConfig {
  name: string;
  namespace_id: string;
  simple?: { limit: number; period: number };
}

export interface DurableObjectConfig {
  name: string;
  class_name: string;
  script_name?: string;
  environment?: string;
}

export interface HyperdriveConfig {
  binding: string;
  id: string;
}

export interface VectorizeConfig {
  binding: string;
  index_name: string;
}

export interface AnalyticsEngineConfig {
  binding: string;
  dataset?: string;
}

export interface ServiceConfig {
  binding: string;
  service: string;
  environment?: string;
}

export interface SendEmailConfig {
  name: string;
  destination_address?: string;
}

export interface DispatchNamespaceConfig {
  binding: string;
  namespace: string;
}

export interface MtlsCertificateConfig {
  binding: string;
  certificate_id: string;
}

export interface WorkflowConfig {
  binding: string;
  name: string;
  class_name: string;
  script_name?: string;
}

export interface PipelineConfig {
  binding: string;
  stream?: string;
  pipeline?: string;
}

export interface WranglerAssetsConfig {
  directory?: string;
  binding?: string;
  /** `true` sends every request to the Worker; a list routes matching paths to it, and a `!` entry exempts a path. */
  run_worker_first?: boolean | string[];
  [key: string]: unknown;
}

export type WranglerRoute = string | { pattern: string; zone_id?: string; zone_name?: string; custom_domain?: boolean };

/** The keys one deployment block states, read alike from the top level and from each `env.<name>`. */
export interface WranglerEnvironmentConfig {
  name?: string;
  main?: string;
  compatibility_date?: string;
  compatibility_flags?: string[];
  account_id?: string;
  assets?: WranglerAssetsConfig;
  workers_dev?: boolean;
  preview_urls?: boolean;
  routes?: WranglerRoute[];
  route?: WranglerRoute;
  d1_databases?: D1DatabaseConfig[];
  kv_namespaces?: KvNamespaceConfig[];
  r2_buckets?: R2BucketConfig[];
  queues?: { producers?: QueueProducerConfig[]; consumers?: QueueConsumerConfig[] };
  secrets?: { required?: string[] };
  [key: string]: unknown;
}

export interface WranglerConfig extends WranglerEnvironmentConfig {
  name: string;
  pages_build_output_dir?: string;
  env?: Record<string, WranglerEnvironmentConfig>;
  vars?: Record<string, string>;
  ratelimits?: RateLimitConfig[];
  durable_objects?: { bindings?: DurableObjectConfig[] };
  hyperdrive?: HyperdriveConfig[];
  vectorize?: VectorizeConfig[];
  ai?: { binding: string };
  browser?: { binding: string };
  analytics_engine_datasets?: AnalyticsEngineConfig[];
  services?: ServiceConfig[];
  send_email?: SendEmailConfig[];
  dispatch_namespaces?: DispatchNamespaceConfig[];
  mtls_certificates?: MtlsCertificateConfig[];
  workflows?: WorkflowConfig[];
  pipelines?: PipelineConfig[];
  [key: string]: unknown;
}

export type TableRow = Record<string, string>;

/** How to render a grid: what to style it with, and what it has to fit in. */
export interface TableOptions {
  /** Styler for the headings. Defaults to `PLAIN`, so output carries no escape sequence unless asked. */
  style?: Colorize;
  /** Columns the grid must fit in; omitted, it is as wide as its content. */
  width?: number;
  /** Columns permitted to wrap when `width` forces a shrink; every other column is truncated instead. */
  wrap?: readonly string[];
}

/** One heading, an optional one-line rule that governs every row under it, and the rows. */
export interface TableSection {
  title: string;
  note?: string;
  rows: TableRow[];
  /** Lines printed under the grid — remarks about the section rather than about any binding in it. */
  footers?: string[];
}

/** One reason a deploy would ship armed, under the register rule it breaks. @internal */
export interface DeployHazard {
  message: string;
  detail: readonly string[];
  rule: string;
  file?: string;
  line?: number;
}
