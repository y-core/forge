import { createCfClient } from "../../api/client";
import { workerSettings } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfWorkerBinding } from "../../api/types";
import type { RateLimitConfig, SyncResult } from "../../types";
import { createFailureRows } from "./rows";
import type { HandlerContext, ReconcileResult, ResourceHandler } from "./types";

const describeSimple = (simple?: { limit?: number; period?: number }): string => `${simple?.limit ?? "?"}/${simple?.period ?? "?"}s`;

function matches(local: RateLimitConfig, remote: CfWorkerBinding): boolean {
  return (
    local.namespace_id === remote.namespace_id && local.simple?.limit === remote.simple?.limit && local.simple?.period === remote.simple?.period
  );
}

async function reconcileWorkerRateLimits(entries: RateLimitConfig[], ctx: HandlerContext): Promise<ReconcileResult<RateLimitConfig>> {
  const client = createCfClient(ctx.auth, ctx.fetch);
  const getResult = await client.get(workerSettings(ctx.auth.accountId, ctx.scriptName), CF_OPERATIONS.getWorkerSettings);

  if (!getResult.ok) {
    const identities = entries.map((entry) => ({ binding: entry.name }));
    return { entries, results: createFailureRows("ratelimits", identities, getResult.error, ctx) };
  }

  const remote = new Map(getResult.data.bindings.filter((b) => b.type === "ratelimit").map((b) => [b.name, b]));

  const results: SyncResult[] = entries.map((entry) => {
    const row = { resourceType: "ratelimits" as const, binding: entry.name, local: true };
    const found = remote.get(entry.name);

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
  });

  return { entries, results };
}

/** Compares each rate-limit binding's namespace and limit against the deployed Worker's settings. @internal */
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
};
