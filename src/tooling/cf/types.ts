import { syncKinds } from "./kinds/kinds";
import type { SyncKey } from "./kinds/types";

/** Cloudflare API credentials: the `CLOUDFLARE_API_TOKEN` variable and the account `resolveCfAuth` resolved, never a flag. @public */
export interface CfAuth {
  readonly apiToken: string;
  readonly accountId: string;
}

/** The environment a remote command reads its Cloudflare credentials from. @internal */
export type CfCredentialEnv = Readonly<Record<string, string | undefined>>;

/** What `resolveCfAuth` resolves the credentials from. @internal */
export interface CfAuthRequest {
  readonly env: CfCredentialEnv;
  readonly scope: string;
  readonly accountId?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** Every resource type `forge cf sync` reconciles, in sync order: the keys of the `RESOURCE_KINDS` rows with a sync part (`kinds/kinds.ts`). @internal */
export const resourceTypes: readonly ResourceType[] = syncKinds.map((kind) => kind.key);

/** A resource type `forge cf sync` reconciles, keyed as in the wrangler config. @public */
export type ResourceType = SyncKey;

/** A package.json's scripts, by name. @public */
export type PackageScripts = Readonly<Record<string, string>>;

/** The Workers Builds scope a deploy command runs in, which decides the forge verb it must run. @public */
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

/** How remote resource names are prefixed: by the project name, by a custom prefix, or not at all. @public */
export type PrefixStrategy = { kind: "project-name" } | { kind: "custom"; prefix: string } | { kind: "none" };

/** The name prefix a sync run applies, where an empty string means no prefix. @internal */
export type ResolvedPrefix = string;

/** What a handler is saying about one binding, in a vocabulary uniform across every handler. @public */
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

/** How each action is spelled in a table cell. @internal */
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

/** One binding's row in a sync report. @public */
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

/** A remark about a whole resource type rather than about one binding. @public */
export interface SyncNote {
  resourceType: ResourceType;
  message: string;
}

/** A whole sync run: every row and note, the reconciled config, and whether it differs from the one read. @public */
export interface SyncOutput {
  results: SyncResult[];
  /** Remarks about a resource type as a whole; rendered under its section. */
  notes: SyncNote[];
  updatedConfig: WranglerConfig;
  configChanged: boolean;
  /** The Worker script every row was compared against. */
  scriptName: string;
  prefix: ResolvedPrefix;
}

/** What a sync run reconciles, and whether it may create, adopt or prune. @public */
export interface SyncOptions {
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

/** A KV namespace binding as the wrangler config declares it. @internal */
export interface KvNamespaceConfig {
  binding: string;
  id?: string;
  preview_id?: string;
}

/** A D1 database binding as the wrangler config declares it, with where its migrations live. @internal */
export interface D1DatabaseConfig {
  binding: string;
  database_id?: string;
  database_name?: string;
  preview_database_id?: string;
  /** Where a database created for this binding keeps its data, passed to Cloudflare as declared; an existing one is never checked. */
  jurisdiction?: string;
  /** Where `wrangler d1 migrations` reads, relative to the config. Defaults to `migrations`. */
  migrations_dir?: string;
  /** The glob `wrangler d1 migrations` applies, relative to the config. Defaults to `${migrations_dir}/*.sql`. */
  migrations_pattern?: string;
  /** The table wrangler records applied migrations in. Defaults to `d1_migrations`. */
  migrations_table?: string;
}

/** An R2 bucket binding as the wrangler config declares it. @internal */
export interface R2BucketConfig {
  binding: string;
  bucket_name?: string;
  preview_bucket_name?: string;
  /** Where the bucket's data stays, passed to Cloudflare as declared. */
  jurisdiction?: string;
}

/** A queue producer binding as the wrangler config declares it. @internal */
export interface QueueProducerConfig {
  binding: string;
  queue?: string;
  queue_id?: string;
}

/** A queue consumer as the wrangler config declares it, with its batching and retry settings. @internal */
export interface QueueConsumerConfig {
  queue: string;
  max_batch_size?: number;
  max_batch_timeout?: number;
  max_retries?: number;
  dead_letter_queue?: string;
}

/** A rate-limit binding as the wrangler config declares it. @internal */
export interface RateLimitConfig {
  name: string;
  namespace_id: string;
  simple?: { limit: number; period: number };
}

/** A Durable Object binding as the wrangler config declares it, naming its class and the script that hosts it. @internal */
export interface DurableObjectConfig {
  name: string;
  class_name: string;
  script_name?: string;
  environment?: string;
}

/** A Hyperdrive binding as the wrangler config declares it. @internal */
export interface HyperdriveConfig {
  binding: string;
  id: string;
}

/** A Vectorize index binding as the wrangler config declares it. @internal */
export interface VectorizeConfig {
  binding: string;
  index_name: string;
}

/** An Analytics Engine dataset binding as the wrangler config declares it. @internal */
export interface AnalyticsEngineConfig {
  binding: string;
  dataset?: string;
}

/** A service binding to another Worker as the wrangler config declares it. @internal */
export interface ServiceConfig {
  binding: string;
  service: string;
  environment?: string;
}

/** A send-email binding as the wrangler config declares it. @internal */
export interface SendEmailConfig {
  name: string;
  destination_address?: string;
}

/** A Workers for Platforms dispatch namespace binding as the wrangler config declares it. @internal */
export interface DispatchNamespaceConfig {
  binding: string;
  namespace: string;
}

/** An mTLS certificate binding as the wrangler config declares it. @internal */
export interface MtlsCertificateConfig {
  binding: string;
  certificate_id: string;
}

/** A workflow binding as the wrangler config declares it, naming its class and the script that hosts it. @internal */
export interface WorkflowConfig {
  binding: string;
  name: string;
  class_name: string;
  script_name?: string;
}

/** A Pipelines binding as the wrangler config declares it. @internal */
export interface PipelineConfig {
  binding: string;
  stream?: string;
  pipeline?: string;
}

/** A wrangler config's static assets block: the directory served, its binding, and which paths reach the Worker first. @public */
export interface WranglerAssetsConfig {
  directory?: string;
  binding?: string;
  /** `true` sends every request to the Worker; a list routes matching paths to it, and a `!` entry exempts a path. */
  run_worker_first?: boolean | string[];
  [key: string]: unknown;
}

/** A route a wrangler config declares: a bare pattern, or one with its zone or as a custom domain. @public */
export type WranglerRoute = string | { pattern: string; zone_id?: string; zone_name?: string; custom_domain?: boolean };

/** The keys one deployment block states, read alike from the top level and from each `env.<name>`. @public */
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
  vars?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A wrangler config as forge reads it: the top-level deployment, its named environments, and every binding block. @public */
export interface WranglerConfig extends WranglerEnvironmentConfig {
  name: string;
  /** `wrangler dev`'s local server, stated at the top level only. */
  dev?: { ip?: string; port?: number; local_protocol?: string; [key: string]: unknown };
  pages_build_output_dir?: string;
  env?: Record<string, WranglerEnvironmentConfig>;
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

/** One reason a deploy would ship armed, under the register rule it breaks. @internal */
export interface DeployHazard {
  message: string;
  detail: readonly string[];
  rule: string;
  file?: string;
  line?: number;
}

/** How `writeFileAtomic` sets the written file's mode: owner-only after sweeping the temp files a crashed write left, or the replaced file's own. @internal */
export type AtomicWriteMode = "owner-only" | "preserve";

/** The file operations a takeover mutex is claimed through, each answering null or false for a path that is absent. @internal */
export interface TakeoverMutexFiles {
  readText(path: string): string | null;
  mtime(path: string): number | null;
  createExclusive(path: string, text: string): boolean;
  /** Moves the file, replacing whatever is at `to`, and returns false when nothing is at `from`. */
  rename(from: string, to: string): boolean;
  remove(path: string): void;
}

/** One taker's claim on a takeover mutex: the mutex, the body it writes there, its clock reading, and the age past which a mutex counts as left by a crashed taker. @internal */
export interface TakeoverMutexClaim {
  readonly mutex: string;
  readonly body: string;
  readonly at: number;
  readonly staleMs: number;
}
