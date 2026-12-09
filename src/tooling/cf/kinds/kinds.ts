import type { WranglerConfig } from "../types";
import type { GenKind, ResourceKind, SyncKey, SyncKind } from "./types";

const K2_PRODUCER_TYPE =
  "{ send(records: | { content: ArrayBuffer; headers?: Record<string, string> }[] | { content: Uint8Array; headers?: Record<string, string> }[] ): Promise< | { success: true } | { success: false; error: { code: number; message: string; retryable: boolean } } >; }";

/** Every Cloudflare resource kind forge knows, one row each: what `forge cf sync` reconciles, in sync order, and what `forge cf gen env` types. @internal */
export const RESOURCE_KINDS = [
  {
    key: "kv_namespaces",
    sync: {
      merge: (config: WranglerConfig, entries: unknown[]): WranglerConfig => ({
        ...config,
        kv_namespaces: entries as NonNullable<WranglerConfig["kv_namespaces"]>,
      }),
    },
    gen: { order: 0, nameField: "binding", tsType: "KVNamespace", shape: "list", label: "KV namespace", message: "must be a KV namespace binding" },
  },
  {
    key: "d1_databases",
    sync: {
      merge: (config: WranglerConfig, entries: unknown[]): WranglerConfig => ({
        ...config,
        d1_databases: entries as NonNullable<WranglerConfig["d1_databases"]>,
      }),
    },
    gen: { order: 2, nameField: "binding", tsType: "D1Database", shape: "list", label: "D1 database", message: "must be a D1 database binding" },
  },
  {
    key: "r2_buckets",
    sync: {
      merge: (config: WranglerConfig, entries: unknown[]): WranglerConfig => ({
        ...config,
        r2_buckets: entries as NonNullable<WranglerConfig["r2_buckets"]>,
      }),
    },
    gen: { order: 1, nameField: "binding", tsType: "R2Bucket", shape: "list", label: "R2 bucket", message: "must be an R2 bucket binding" },
  },
  {
    key: "queues",
    sync: {
      merge: (config: WranglerConfig, entries: unknown[]): WranglerConfig => ({
        ...config,
        queues: { ...config.queues, producers: entries as NonNullable<NonNullable<WranglerConfig["queues"]>["producers"]> },
      }),
    },
    gen: {
      order: 9,
      path: "producers",
      nameField: "binding",
      tsType: "Queue",
      shape: "list",
      label: "Queue producer",
      message: "must be a Queue binding",
    },
  },
  { key: "vars", sync: {} },
  { key: "secrets", sync: {} },
  { key: "build_vars", sync: {} },
  { key: "build_commands", sync: {} },
  {
    key: "ratelimits",
    sync: {},
    gen: { order: 15, nameField: "name", tsType: "RateLimit", shape: "list", label: "rate-limit", message: "must be a rate-limit binding" },
  },
  {
    key: "durable_objects",
    sync: {},
    gen: {
      order: 31,
      path: "bindings",
      nameField: "name",
      tsType: "DurableObjectNamespace",
      shape: "list",
      label: "Durable Object",
      message: "must be a Durable Object binding",
    },
  },
  {
    key: "hyperdrive",
    sync: {},
    gen: { order: 4, nameField: "binding", tsType: "Hyperdrive", shape: "list", label: "Hyperdrive", message: "must be a Hyperdrive binding" },
  },
  {
    key: "vectorize",
    sync: {},
    gen: {
      order: 3,
      nameField: "binding",
      tsType: "VectorizeIndex",
      shape: "list",
      label: "Vectorize index",
      message: "must be a Vectorize index binding",
    },
  },
  { key: "ai", sync: {}, gen: { order: 24, nameField: "binding", tsType: "Ai", shape: "object", label: "AI", message: "must be an AI binding" } },
  {
    key: "browser",
    sync: {},
    gen: { order: 22, nameField: "binding", tsType: "BrowserRun", shape: "object", label: "browser", message: "must be a browser binding" },
  },
  {
    key: "analytics_engine_datasets",
    sync: {},
    gen: {
      order: 6,
      nameField: "binding",
      tsType: "AnalyticsEngineDataset",
      shape: "list",
      label: "Analytics Engine dataset",
      message: "must be an Analytics Engine dataset binding",
    },
  },
  {
    key: "services",
    sync: {},
    gen: { order: 32, nameField: "binding", tsType: "Fetcher", shape: "list", label: "service", message: "must be a service binding" },
  },
  {
    key: "send_email",
    sync: {},
    gen: { order: 5, nameField: "name", tsType: "SendEmail", shape: "list", label: "send-email", message: "must be a send-email binding" },
  },
  {
    key: "dispatch_namespaces",
    sync: {},
    gen: {
      order: 7,
      nameField: "binding",
      tsType: "DispatchNamespace",
      shape: "list",
      label: "dispatch namespace",
      message: "must be a dispatch-namespace binding",
    },
  },
  {
    key: "mtls_certificates",
    sync: {},
    gen: {
      order: 8,
      nameField: "binding",
      tsType: "Fetcher",
      shape: "list",
      label: "mTLS certificate",
      message: "must be an mTLS-certificate binding",
    },
  },
  {
    key: "workflows",
    sync: {},
    gen: { order: 33, nameField: "binding", tsType: "Workflow", shape: "list", label: "workflow", message: "must be a workflow binding" },
  },
  {
    key: "pipelines",
    sync: {},
    gen: {
      order: 30,
      nameField: "binding",
      tsType: 'import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>',
      shape: "list",
      label: "pipeline",
      message: "must be a pipeline binding",
    },
  },
  {
    key: "k2",
    gen: { order: 10, nameField: "binding", tsType: K2_PRODUCER_TYPE, shape: "list", label: "K2 stream", message: "must be a K2 stream binding" },
  },
  {
    key: "secrets_store_secrets",
    gen: {
      order: 11,
      nameField: "binding",
      tsType: "SecretsStoreSecret",
      shape: "list",
      label: "Secrets Store secret",
      message: "must be a Secrets Store secret binding",
    },
  },
  {
    key: "artifacts",
    gen: { order: 12, nameField: "binding", tsType: "Artifacts", shape: "list", label: "artifacts", message: "must be an artifacts binding" },
  },
  {
    key: "unsafe_hello_world",
    gen: {
      order: 13,
      nameField: "binding",
      tsType: "HelloWorldBinding",
      shape: "list",
      label: "hello-world",
      message: "must be a hello-world binding",
    },
  },
  {
    key: "flagship",
    gen: { order: 14, nameField: "binding", tsType: "Flagship", shape: "list", label: "flagship", message: "must be a flagship binding" },
  },
  {
    key: "worker_loaders",
    gen: {
      order: 16,
      nameField: "binding",
      tsType: "WorkerLoader",
      shape: "list",
      label: "worker loader",
      message: "must be a worker-loader binding",
    },
  },
  {
    key: "vpc_services",
    gen: { order: 17, nameField: "binding", tsType: "Fetcher", shape: "list", label: "VPC service", message: "must be a VPC-service binding" },
  },
  {
    key: "vpc_networks",
    gen: { order: 18, nameField: "binding", tsType: "Fetcher", shape: "list", label: "VPC network", message: "must be a VPC-network binding" },
  },
  {
    key: "ai_search_namespaces",
    gen: {
      order: 19,
      nameField: "binding",
      tsType: "AiSearchNamespace",
      shape: "list",
      label: "AI Search namespace",
      message: "must be an AI Search namespace binding",
    },
  },
  {
    key: "ai_search",
    gen: {
      order: 20,
      nameField: "binding",
      tsType: "AiSearchInstance",
      shape: "list",
      label: "AI Search",
      message: "must be an AI Search binding",
    },
  },
  {
    key: "agent_memory",
    gen: {
      order: 21,
      nameField: "binding",
      tsType: "AgentMemoryNamespace",
      shape: "list",
      label: "agent-memory",
      message: "must be an agent-memory binding",
    },
  },
  {
    key: "analytics",
    gen: {
      order: 23,
      nameField: "binding",
      tsType: "AnalyticsSQLBinding",
      shape: "object",
      label: "Analytics SQL",
      message: "must be an Analytics SQL binding",
    },
  },
  {
    key: "images",
    gen: { order: 25, nameField: "binding", tsType: "ImagesBinding", shape: "object", label: "Images", message: "must be an Images binding" },
  },
  {
    key: "stream",
    gen: { order: 26, nameField: "binding", tsType: "StreamBinding", shape: "object", label: "Stream", message: "must be a Stream binding" },
  },
  {
    key: "media",
    gen: { order: 27, nameField: "binding", tsType: "MediaBinding", shape: "object", label: "Media", message: "must be a Media binding" },
  },
  {
    key: "version_metadata",
    gen: {
      order: 28,
      nameField: "binding",
      tsType: "WorkerVersionMetadata",
      shape: "object",
      label: "version metadata",
      message: "must be a version-metadata binding",
    },
  },
  {
    key: "assets",
    gen: { order: 29, nameField: "binding", tsType: "Fetcher", shape: "object", label: "assets", message: "must be a Fetcher binding" },
  },
] as const satisfies readonly ResourceKind[];

/** The kinds `forge cf sync` reconciles, in table order. @internal */
export const syncKinds: readonly SyncKind<SyncKey>[] = RESOURCE_KINDS.flatMap((kind) =>
  "sync" in kind ? [{ key: kind.key, sync: kind.sync }] : [],
);

/** The kinds `forge cf gen env` types, in schema order. @internal */
export const genKinds: readonly GenKind[] = RESOURCE_KINDS.flatMap((kind) => ("gen" in kind ? [{ key: kind.key, gen: kind.gen }] : [])).toSorted(
  (a, b) => a.gen.order - b.gen.order,
);
