import { ok } from "../../../../result/result";
import type { Result } from "../../../../result/types";
import { createCfClient } from "../../api/client";
import {
  dispatchNamespacesPath,
  EMAIL_ADDRESSES_PERMISSION,
  emailAddressesPath,
  HYPERDRIVE_PERMISSION,
  hyperdriveConfigsPath,
  MTLS_PERMISSION,
  mtlsCertificatesPath,
  PIPELINES_PERMISSION,
  pipelineStreamsPath,
  VECTORIZE_PERMISSION,
  vectorizeIndexesPath,
  WORKER_PERMISSION,
  workflowsPath,
} from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfApiClientError, CfClient, CfTokenPermission } from "../../api/types";
import type {
  DispatchNamespaceConfig,
  HyperdriveConfig,
  MtlsCertificateConfig,
  PipelineConfig,
  ResourceType,
  SendEmailConfig,
  ServiceConfig,
  SyncResult,
  VectorizeConfig,
  WorkflowConfig,
  WranglerConfig,
} from "../../types";
import { createFailureRows } from "./rows";
import { listWorkerScripts } from "./scripts";
import type { HandlerContext, ReconcileResult, ResourceHandler } from "./types";

interface ObservedResource {
  readonly id?: string;
  readonly name: string;
  readonly unusable?: string;
}

interface PresenceSpec<TEntry extends { binding?: string; name?: string }> {
  readonly type: ResourceType;
  readonly displayName: string;
  readonly permission: CfTokenPermission;
  readonly matchBy: "id" | "name";
  readonly absent: string;
  readonly untargeted?: string;
  extract(config: WranglerConfig): TEntry[];
  target(entry: TEntry): string | undefined;
  list(client: CfClient, ctx: HandlerContext): Promise<Result<readonly ObservedResource[], CfApiClientError>>;
  createdByDeploy?(entry: TEntry, ctx: HandlerContext): boolean;
}

const CREATED_BY_DEPLOY = "not on the account yet; this Worker's deploy creates it";
const UNVERIFIED_ADDRESS =
  "a destination address not yet verified, so the binding reaches it only from an onboarded sending domain on the Workers Paid plan";

function bindingOf(entry: { binding?: string; name?: string }): string {
  return entry.binding ?? entry.name ?? "unknown";
}

async function listObserved<T>(
  pending: Promise<Result<T[], CfApiClientError>>,
  toObserved: (item: T) => ObservedResource,
): Promise<Result<readonly ObservedResource[], CfApiClientError>> {
  const listed = await pending;
  return listed.ok ? ok(listed.data.map(toObserved)) : listed;
}

function observeTarget<TEntry extends { binding?: string; name?: string }>(
  spec: PresenceSpec<TEntry>,
  entry: TEntry,
  target: string,
  remotes: readonly ObservedResource[],
  ctx: HandlerContext,
): SyncResult {
  const base = { resourceType: spec.type, binding: bindingOf(entry), remoteName: target, local: true };
  const found = remotes.find((remote) => (spec.matchBy === "id" ? remote.id : remote.name) === target);
  if (found !== undefined && found.unusable === undefined) {
    return { ...base, remoteName: found.name, remoteId: found.id, action: "in-sync", remote: true };
  }
  if (found !== undefined) return { ...base, remoteName: found.name, remoteId: found.id, action: "missing", remote: true, detail: found.unusable };
  if (spec.createdByDeploy?.(entry, ctx) === true) return { ...base, action: "deploy-pushes", detail: CREATED_BY_DEPLOY };
  return { ...base, action: "missing", remote: false, detail: spec.absent };
}

function createObservedHandler<TEntry extends { binding?: string; name?: string }>(spec: PresenceSpec<TEntry>): ResourceHandler<TEntry> {
  return {
    type: spec.type,
    displayName: spec.displayName,
    extract: (config) => spec.extract(config),
    async reconcile(entries, ctx): Promise<ReconcileResult<TEntry>> {
      const needsRead = entries.some((entry) => spec.target(entry) !== undefined);
      const listed: Result<readonly ObservedResource[], CfApiClientError> = needsRead
        ? await spec.list(createCfClient(ctx.auth, ctx.fetch), ctx)
        : ok([]);
      const results = entries.flatMap((entry): SyncResult[] => {
        const target = spec.target(entry);
        if (target === undefined) {
          return [{ resourceType: spec.type, binding: bindingOf(entry), action: "deploy-pushes", local: true, detail: spec.untargeted }];
        }
        if (!listed.ok) {
          return createFailureRows(spec.type, [{ binding: bindingOf(entry), remoteName: target }], listed.error, ctx, {
            permission: spec.permission,
            authUnavailable: true,
            surface: spec.displayName,
          });
        }
        return [observeTarget(spec, entry, target, listed.data, ctx)];
      });
      return { entries, results };
    },
  };
}

const HYPERDRIVE_PRESENCE: PresenceSpec<HyperdriveConfig> = {
  type: "hyperdrive",
  displayName: "Hyperdrive",
  permission: HYPERDRIVE_PERMISSION,
  matchBy: "id",
  absent: "no Hyperdrive config on the account has this id",
  extract: (config) => config.hyperdrive ?? [],
  target: (entry) => entry.id,
  list: (client, ctx) =>
    listObserved(client.list(hyperdriveConfigsPath(ctx.auth.accountId), CF_OPERATIONS.listHyperdriveConfigs), (item) => ({
      id: item.id,
      name: item.name,
    })),
};

const VECTORIZE_PRESENCE: PresenceSpec<VectorizeConfig> = {
  type: "vectorize",
  displayName: "Vectorize",
  permission: VECTORIZE_PERMISSION,
  matchBy: "name",
  absent: "no Vectorize index on the account has this name",
  extract: (config) => config.vectorize ?? [],
  target: (entry) => entry.index_name,
  list: (client, ctx) =>
    listObserved(client.list(vectorizeIndexesPath(ctx.auth.accountId), CF_OPERATIONS.listVectorizeIndexes), (item) => ({ name: item.name })),
};

const DISPATCH_PRESENCE: PresenceSpec<DispatchNamespaceConfig> = {
  type: "dispatch_namespaces",
  displayName: "Dispatch Namespaces",
  permission: WORKER_PERMISSION,
  matchBy: "name",
  absent: "no dispatch namespace on the account has this name",
  extract: (config) => config.dispatch_namespaces ?? [],
  target: (entry) => entry.namespace,
  list: (client, ctx) =>
    listObserved(client.list(dispatchNamespacesPath(ctx.auth.accountId), CF_OPERATIONS.listDispatchNamespaces), (item) => ({
      id: item.namespace_id,
      name: item.namespace_name,
    })),
};

const MTLS_PRESENCE: PresenceSpec<MtlsCertificateConfig> = {
  type: "mtls_certificates",
  displayName: "mTLS Certificates",
  permission: MTLS_PERMISSION,
  matchBy: "id",
  absent: "no mTLS certificate on the account has this id",
  extract: (config) => config.mtls_certificates ?? [],
  target: (entry) => entry.certificate_id,
  list: (client, ctx) =>
    listObserved(client.list(mtlsCertificatesPath(ctx.auth.accountId), CF_OPERATIONS.listMtlsCertificates), (item) => ({
      id: item.id,
      name: item.name ?? item.id,
    })),
};

const SERVICES_PRESENCE: PresenceSpec<ServiceConfig> = {
  type: "services",
  displayName: "Service Bindings",
  permission: WORKER_PERMISSION,
  matchBy: "name",
  absent: "no Worker on the account has this name",
  extract: (config) => config.services ?? [],
  target: (entry) => entry.service,
  list: async (_client, ctx) => {
    const scripts = await listWorkerScripts(ctx);
    return scripts.ok ? ok(scripts.data.map((script) => ({ name: script.id }))) : scripts;
  },
  createdByDeploy: (entry, ctx) => entry.service === ctx.scriptName,
};

const PIPELINES_PRESENCE: PresenceSpec<PipelineConfig> = {
  type: "pipelines",
  displayName: "Pipelines",
  permission: PIPELINES_PERMISSION,
  matchBy: "id",
  absent: "no Pipelines stream on the account has this id",
  untargeted: "names no stream id in stream, or in the deprecated pipeline, so there is nothing to check",
  extract: (config) => config.pipelines ?? [],
  target: (entry) => entry.stream ?? entry.pipeline,
  list: (client, ctx) =>
    listObserved(client.list(pipelineStreamsPath(ctx.auth.accountId), CF_OPERATIONS.listPipelineStreams), (item) => ({
      id: item.id,
      name: item.name,
    })),
};

const WORKFLOWS_PRESENCE: PresenceSpec<WorkflowConfig> = {
  type: "workflows",
  displayName: "Workflows",
  permission: WORKER_PERMISSION,
  matchBy: "name",
  absent: "no workflow on the account has this name, and the Worker its script_name names has not created it",
  extract: (config) => config.workflows ?? [],
  target: (entry) => entry.name,
  list: (client, ctx) =>
    listObserved(client.list(workflowsPath(ctx.auth.accountId), CF_OPERATIONS.listWorkflows), (item) => ({ id: item.id, name: item.name })),
  createdByDeploy: (entry, ctx) => entry.script_name === undefined || entry.script_name === ctx.scriptName,
};

const SEND_EMAIL_PRESENCE: PresenceSpec<SendEmailConfig> = {
  type: "send_email",
  displayName: "Email Routing",
  permission: EMAIL_ADDRESSES_PERMISSION,
  matchBy: "name",
  absent: "not a destination address on the account, so the binding reaches it only from an onboarded sending domain on the Workers Paid plan",
  untargeted: "no destination_address, so there is no one address to check",
  extract: (config) => config.send_email ?? [],
  target: (entry) => entry.destination_address,
  list: (client, ctx) =>
    listObserved(client.list(emailAddressesPath(ctx.auth.accountId), CF_OPERATIONS.listEmailAddresses), (item) => ({
      name: item.email,
      ...(item.verified === undefined || item.verified === null ? { unusable: UNVERIFIED_ADDRESS } : {}),
    })),
};

/** Checks each Hyperdrive binding's config id exists on the account. @internal */
export const hyperdriveHandler = createObservedHandler(HYPERDRIVE_PRESENCE);
/** Checks each Vectorize binding's index name exists on the account. @internal */
export const vectorizeHandler = createObservedHandler(VECTORIZE_PRESENCE);
/** Checks each service binding names a Worker that exists on the account. @internal */
export const servicesHandler = createObservedHandler(SERVICES_PRESENCE);
/** Checks each send-email binding's destination address is one on the account, and that it is verified. @internal */
export const sendEmailHandler = createObservedHandler(SEND_EMAIL_PRESENCE);
/** Checks each dispatch namespace binding names a namespace that exists on the account. @internal */
export const dispatchNamespacesHandler = createObservedHandler(DISPATCH_PRESENCE);
/** Checks each mTLS certificate binding's certificate id exists on the account. @internal */
export const mtlsCertificatesHandler = createObservedHandler(MTLS_PRESENCE);
/** Checks each workflow binding names a workflow on the account, unless this Worker's own deploy creates it. @internal */
export const workflowsHandler = createObservedHandler(WORKFLOWS_PRESENCE);
/** Checks each pipeline binding's stream id exists on the account. @internal */
export const pipelinesHandler = createObservedHandler(PIPELINES_PRESENCE);
