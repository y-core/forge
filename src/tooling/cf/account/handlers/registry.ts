import { SYNC_KINDS } from "../../kinds/kinds";
import type { ResourceType } from "../../types";
import { createBuildCommandsHandler } from "./build-commands";
import { createBuildVarsHandler } from "./build-vars";
import { createD1Handler } from "./d1";
import { aiHandler, analyticsEngineHandler, browserHandler, durableObjectsHandler } from "./declarative";
import { kvHandler } from "./kv";
import {
  dispatchNamespacesHandler,
  hyperdriveHandler,
  mtlsCertificatesHandler,
  pipelinesHandler,
  sendEmailHandler,
  servicesHandler,
  vectorizeHandler,
  workflowsHandler,
} from "./presence";
import { queuesHandler } from "./queues";
import { r2Handler } from "./r2";
import { rateLimitsHandler } from "./ratelimits";
import { createSecretsHandler } from "./secrets";
import type { HandlerBuildOptions, ResourceHandler } from "./types";
import { createVarsHandler } from "./vars";

/** The handler that reconciles each resource type; keyed by `ResourceType`, so a sync row without a handler does not compile. */
const SYNC_HANDLERS: { readonly [K in ResourceType]: (opts: HandlerBuildOptions) => ResourceHandler } = {
  kv_namespaces: () => kvHandler,
  d1_databases: () => createD1Handler(),
  r2_buckets: () => r2Handler,
  queues: () => queuesHandler,
  vars: () => createVarsHandler(),
  secrets: (opts) => createSecretsHandler(opts.secrets),
  build_vars: (opts) => createBuildVarsHandler(opts.configPath),
  build_commands: (opts) => createBuildCommandsHandler(opts.configPath),
  ratelimits: () => rateLimitsHandler,
  durable_objects: () => durableObjectsHandler,
  hyperdrive: () => hyperdriveHandler,
  vectorize: () => vectorizeHandler,
  ai: () => aiHandler,
  browser: () => browserHandler,
  analytics_engine_datasets: () => analyticsEngineHandler,
  services: () => servicesHandler,
  send_email: () => sendEmailHandler,
  dispatch_namespaces: () => dispatchNamespacesHandler,
  mtls_certificates: () => mtlsCertificatesHandler,
  workflows: () => workflowsHandler,
  pipelines: () => pipelinesHandler,
};

/** Builds the full handler set for one invocation, in sync order, binding the Workers Builds handlers to the config's directory. */
export function buildHandlers(opts: HandlerBuildOptions): ResourceHandler[] {
  return SYNC_KINDS.map((kind) => SYNC_HANDLERS[kind.key](opts));
}

/** The handler set for a caller that has not said where its config is, defaulting to the CLI's own `wrangler.jsonc`. */
export const defaultHandlers: ResourceHandler[] = buildHandlers({ configPath: "wrangler.jsonc" });

export function findHandler(type: ResourceType): ResourceHandler | undefined {
  return defaultHandlers.find((h) => h.type === type);
}
