import { createCfClient } from "../../api/client";
import { workerSettings } from "../../api/endpoints";
import { classifyCfError, describeCfFailure } from "../../api/errors";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfApiClientError, CfWorkerBinding } from "../../api/types";
import { isLocalEnvironment, listDeployments } from "../../config/environment";
import type { RateLimitConfig, SyncResult } from "../../types";
import { createFailureRows } from "./rows";
import { listWorkerScripts } from "./scripts";
import type { ConfigPass, HandlerContext, ReconcileResult, ResourceHandler } from "./types";

const PARALLEL_READS = 6;

interface Holder {
  readonly worker: string;
  readonly binding: string;
}

interface AccountHolders {
  readonly byId: ReadonlyMap<string, readonly Holder[]>;
  readonly unread: readonly SyncResult[];
}

const describeSimple = (simple?: { limit?: number; period?: number }): string => `${simple?.limit ?? "?"}/${simple?.period ?? "?"}s`;

function matches(local: RateLimitConfig, remote: CfWorkerBinding): boolean {
  return (
    local.namespace_id === remote.namespace_id && local.simple?.limit === remote.simple?.limit && local.simple?.period === remote.simple?.period
  );
}

function unreadRow(what: string, error: CfApiClientError, worker: string): SyncResult {
  const detail = `could not ${what}, so a shared id would go unseen: ${describeCfFailure(error, worker)}`;
  return { resourceType: "ratelimits", binding: "other Workers", remoteName: worker || undefined, action: "error", detail };
}

async function readHolders(ctx: HandlerContext): Promise<AccountHolders> {
  const byId = new Map<string, Holder[]>();
  const unread: SyncResult[] = [];
  const scripts = await listWorkerScripts(ctx);
  if (!scripts.ok) return { byId, unread: [unreadRow("list the account's Workers", scripts.error, "")] };

  const client = createCfClient(ctx.auth, ctx.fetch);
  const workers = scripts.data.map((script) => script.id);
  const read = (worker: string) => client.get(workerSettings(ctx.auth.accountId, worker), CF_OPERATIONS.getWorkerSettings);
  const reads = new Map<string, Awaited<ReturnType<typeof read>>>();
  const queue = workers.values();
  const readOn = async (): Promise<void> => {
    for (const worker of queue) reads.set(worker, await read(worker));
  };
  await Promise.all(Array.from({ length: PARALLEL_READS }, readOn));

  for (const worker of workers) {
    const settings = reads.get(worker);
    if (settings === undefined) continue;
    if (!settings.ok) {
      // A Worker deleted since the listing holds no id; any other failure could hide one that clashes.
      if (classifyCfError(settings.error) !== "not-found") {
        unread.push(unreadRow(`read the rate-limit ids of Worker ${worker}`, settings.error, worker));
      }
      continue;
    }
    for (const { type, name, namespace_id: id } of settings.data.bindings) {
      if (type === "ratelimit" && id !== undefined) byId.set(id, [...(byId.get(id) ?? []), { worker, binding: name }]);
    }
  }
  return { byId, unread };
}

const heldByRun = new WeakMap<HandlerContext, Promise<AccountHolders>>();

function accountHolders(ctx: HandlerContext): Promise<AccountHolders> {
  const held = heldByRun.get(ctx) ?? readHolders(ctx);
  heldByRun.set(ctx, held);
  return held;
}

function describeClash({ byId }: AccountHolders, entry: RateLimitConfig, worker: string | undefined): string | undefined {
  const others = (byId.get(entry.namespace_id) ?? []).filter((holder) => holder.worker !== worker);
  if (others.length === 0) return undefined;
  const named = others.map((holder) => `${holder.binding} on Worker ${holder.worker}`).join(", ");
  return `namespace_id ${entry.namespace_id} is also ${named}, so they share one count; give this binding an id no other Worker holds`;
}

function compareWithDeployed(entry: RateLimitConfig, found: CfWorkerBinding | undefined): SyncResult {
  const row = { resourceType: "ratelimits" as const, binding: entry.name, local: true };
  if (!found) return { ...row, action: "deploy-pushes", remote: false };

  if (matches(entry, found)) {
    return { ...row, action: "in-sync", remote: true, remoteId: found.namespace_id, detail: describeSimple(entry.simple) };
  }

  return {
    ...row,
    action: "drift",
    remote: true,
    detail: `ns ${found.namespace_id ?? "?"} ${describeSimple(found.simple)} → ns ${entry.namespace_id} ${describeSimple(entry.simple)}`,
  };
}

async function reconcileWorkerRateLimits(entries: RateLimitConfig[], ctx: HandlerContext): Promise<ReconcileResult<RateLimitConfig>> {
  const client = createCfClient(ctx.auth, ctx.fetch);
  const deployed = await client.get(workerSettings(ctx.auth.accountId, ctx.scriptName), CF_OPERATIONS.getWorkerSettings);
  const identities = entries.map((entry) => ({ binding: entry.name }));
  const failed = deployed.ok ? undefined : createFailureRows("ratelimits", identities, deployed.error, ctx);
  if (failed?.some((row) => row.action === "error")) return { entries, results: failed };

  const remote = new Map(deployed.ok ? deployed.data.bindings.filter((b) => b.type === "ratelimit").map((b) => [b.name, b]) : []);
  const holders = await accountHolders(ctx);
  const results = entries.map((entry, at): SyncResult => {
    const row = compareWithDeployed(entry, remote.get(entry.name));
    const clash = describeClash(holders, entry, ctx.scriptName);
    return clash === undefined ? (failed?.[at] ?? row) : { ...row, action: "refused", detail: clash };
  });
  return { entries, results };
}

const checkAccount: ConfigPass = async (config, ctx) => {
  const limited = listDeployments(config)
    .slice(1)
    .flatMap(({ env, stated, effective }) => {
      const entries = isLocalEnvironment(env) ? [] : (stated.ratelimits ?? []);
      return entries.map((entry) => ({ entry, label: `env.${env}.${entry.name}`, worker: effective.name }));
    });
  const checked = [...((config.ratelimits ?? []).length > 0 ? [ctx.scriptName] : []), ...limited.map(({ worker }) => worker)];
  if (checked.length === 0) return { config, results: [] };

  const holders = await accountHolders(ctx);
  const results = limited.flatMap(({ entry, label, worker }): SyncResult[] => {
    const detail = describeClash(holders, entry, worker);
    return detail === undefined ? [] : [{ resourceType: "ratelimits", binding: label, action: "refused", local: true, remote: false, detail }];
  });
  const unread = holders.unread.filter((row) => checked.some((worker) => worker !== row.remoteName));
  return { config, results: [...results, ...unread] };
};

/** Compares each rate-limit binding against the deployed Worker's settings, refusing a namespace id, a deployed environment's included, that another Worker on the account holds. @internal */
export const rateLimitsHandler: ResourceHandler<RateLimitConfig> = {
  type: "ratelimits",
  displayName: "Rate Limits",

  extract(config) {
    return config.ratelimits ?? [];
  },

  async reconcile(entries, ctx): Promise<ReconcileResult<RateLimitConfig>> {
    if (entries.length === 0) return { entries, results: [] };
    return reconcileWorkerRateLimits(entries, ctx);
  },

  reconcileConfig: checkAccount,
};
