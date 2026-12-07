import process from "node:process";

import type { SecretDefinitions } from "../../../../config/types";
import { createCfClient } from "../../api/client";
import { describeCfFailure } from "../../api/errors";
import type { CfClient } from "../../api/types";
import { applySecretsPlan, describeSecretsWriteFailure, planSecrets, readRemoteSecretNames, resolveSecretsTargets } from "../../secrets/remote";
import { pruneFlag, secretSetCommand } from "../../secrets/status";
import type { SecretsHandlerOptions, SecretsPlan, SecretsPlanRow, SecretsTarget } from "../../secrets/types";
import type { SyncResult } from "../../types";
import type { HandlerContext, ResourceHandler } from "./types";

const DRAFT = "a deny-all stub, workers.dev and previews off";

const IN_WORKSPACE =
  "a deployed Worker's secrets are written on the host or in its deploy pipeline, never in a workspace (IS_SANDBOX=1); nothing was sent: run `forge cf sync --commit` there";

/** What one target's reconcile reports: its rows, a note on a Worker that is or would be drafted, and the stale names its plan found, `null` when its names could not be read. */
interface TargetOutcome {
  results: SyncResult[];
  notes: string[];
  stale: readonly string[] | null;
}

function rootRow(row: Extract<SecretsPlanRow, { kind: "root" }>, committed: boolean): Omit<SyncResult, "resourceType" | "remoteName"> {
  if (row.missing.length === 0)
    return { binding: row.name, action: "in-sync", detail: `${row.name}_A and ${row.name}_B set`, local: true, remote: true };
  const slots = row.missing.join(" and ");
  return committed
    ? { binding: row.name, action: "created", detail: `generated ${slots} remotely; no value was written locally`, local: true, remote: false }
    : {
        binding: row.name,
        action: "would-create",
        detail: `missing ${slots}; --commit generates ${row.missing.length === 1 ? "it" : "them"} remotely, in memory`,
        local: true,
        remote: false,
      };
}

function staleRow(name: string, plan: SecretsPlan, committed: boolean): Omit<SyncResult, "resourceType" | "remoteName"> {
  if (!plan.remove.includes(name)) {
    const detail = `no declaration holds it; kept: name it with ${pruneFlag(name)} ${name} to delete it`;
    return { binding: name, action: "stale", detail, local: false, remote: true };
  }
  return committed
    ? { binding: name, action: "deleted", detail: "no declaration holds it", local: false, remote: false }
    : {
        binding: name,
        action: "would-delete",
        detail: `no declaration holds it; --commit deletes it, as ${pruneFlag(name)} names it`,
        local: false,
        remote: true,
      };
}

function planRow(row: SecretsPlanRow, plan: SecretsPlan, committed: boolean): Omit<SyncResult, "resourceType" | "remoteName"> {
  const { target } = plan;
  switch (row.kind) {
    case "root":
      return rootRow(row, committed);
    case "provided": {
      const set = `\`${secretSetCommand(row.name, target.env)}\``;
      return row.present
        ? {
            binding: row.name,
            action: "unverified",
            detail: `Cloudflare never returns a value to compare; ${set} replaces it`,
            local: true,
            remote: true,
          }
        : {
            binding: row.name,
            action: "missing",
            detail: `run ${set} on the host or in the dashboard; sync never pushes it`,
            local: true,
            remote: false,
          };
    }
    case "stale":
      return staleRow(row.name, plan, committed);
  }
}

function isPending(row: SecretsPlanRow, plan: SecretsPlan): boolean {
  return (row.kind === "stale" && plan.remove.includes(row.name)) || (row.kind === "root" && row.missing.length > 0);
}

/** The plan's rows, each pending one marked failed with `failure` when its write did not land. */
function planResults(plan: SecretsPlan, committed: boolean, failure?: string): SyncResult[] {
  return plan.rows.map((row): SyncResult => {
    const base = { resourceType: "secrets" as const, remoteName: plan.target.scriptName };
    if (failure !== undefined && isPending(row, plan)) return { ...base, binding: row.name, action: "error", detail: failure };
    return { ...base, ...planRow(row, plan, committed) };
  });
}

function errorRows(definitions: SecretDefinitions, target: SecretsTarget, detail: string): SyncResult[] {
  return Object.keys(definitions).map((name) => ({
    resourceType: "secrets",
    binding: name,
    remoteName: target.scriptName,
    action: "error",
    detail,
  }));
}

async function reconcileTarget(
  client: CfClient,
  ctx: HandlerContext,
  definitions: SecretDefinitions,
  target: SecretsTarget,
  sandboxed: boolean,
  prune: readonly string[],
): Promise<TargetOutcome> {
  const remote = await readRemoteSecretNames(client, ctx.auth.accountId, target.scriptName);
  if (!remote.ok) {
    const detail = describeCfFailure(remote.error, target.scriptName, { redactMessage: true });
    return { results: errorRows(definitions, target, detail), notes: [], stale: null };
  }
  const plan = planSecrets({ definitions, target, remote: remote.data, prune });
  const stale = plan.rows.flatMap((row) => (row.kind === "stale" ? [row.name] : []));
  if (ctx.dryRun) {
    const drafts = !plan.workerExists && plan.generate.length > 0;
    const notes = drafts ? [`${target.scriptName} does not exist yet: --commit drafts ${DRAFT}, first`] : [];
    return { results: planResults(plan, false), notes, stale };
  }
  if (sandboxed && plan.rows.some((row) => isPending(row, plan))) return { results: planResults(plan, true, IN_WORKSPACE), notes: [], stale };
  const applied = await applySecretsPlan(client, ctx.auth.accountId, plan);
  if (!applied.ok) return { results: planResults(plan, true, describeSecretsWriteFailure(applied.error, target)), notes: [], stale };
  return {
    results: planResults(plan, true),
    notes: applied.data.drafted ? [`drafted ${target.scriptName} as ${DRAFT}, then wrote its secrets`] : [],
    stale,
  };
}

/** The secrets section: per deployed Worker, generates each missing root slot remotely and deletes each stale name `--prune` or `--prune-key` names under `--commit`, outside a workspace alone; never pushes a provided value and reads no local file. */
export function createSecretsHandler(options?: SecretsHandlerOptions): ResourceHandler<SecretsTarget> {
  const definitions = options?.definitions;
  const sandboxed = (options?.processEnv ?? process.env).IS_SANDBOX === "1";
  const prune = options?.prune ?? [];
  return {
    type: "secrets",
    displayName: "Secrets",
    extract(config) {
      if (definitions === undefined) return [];
      const targets = resolveSecretsTargets(config, options?.env);
      return targets.ok ? [...targets.data] : [];
    },
    async reconcile(entries, ctx) {
      if (definitions === undefined) return { entries, results: [] };
      const client = createCfClient(ctx.auth, ctx.fetch);
      const outcomes: TargetOutcome[] = [];
      for (const target of entries) outcomes.push(await reconcileTarget(client, ctx, definitions, target, sandboxed, prune));
      const unread = outcomes.some((o) => o.stale === null);
      const stale = new Set(outcomes.flatMap((o) => o.stale ?? []));
      const unmatched = (unread ? [] : prune)
        .filter((name) => !stale.has(name))
        .map((name) => `--prune named ${name}, which no reconciled Worker holds; nothing to delete`);
      return { entries, results: outcomes.flatMap((o) => o.results), notes: [...outcomes.flatMap((o) => o.notes), ...unmatched] };
    },
  };
}
