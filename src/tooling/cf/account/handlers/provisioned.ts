import type { Result } from "../../../../result/types";
import { createCfClient } from "../../api/client";
import { describeCfFailure } from "../../api/errors";
import type { CfApiClientError } from "../../api/types";
import type { CfClient } from "../../api/types";
import { listDeployments } from "../../config/environment";
import type { SyncResult } from "../../types";
import type { WranglerConfig } from "../../types";
import { deriveProjectPrefix } from "./naming";
import { createFailureRows, describeStaleId } from "./rows";
import { listWorkerScripts } from "./scripts";
import type { HandlerContext, ReconcileResult } from "./types";
import type { OrphanContext, ProvisionedHandler, RemoteResource } from "./types";
import type { FailureRowOptions, ProvisionSpec } from "./types";

const NO_PREFIX_NOTE = "--no-prefix: no name proves a resource is this project's, so no orphan is reported";

/** Creates a handler that reconciles a provisioned binding by list, match-by-id, match-by-name, create, write-back. @internal */
export function createProvisionedHandler<TLocal extends { binding: string }>(spec: ProvisionSpec<TLocal>): ProvisionedHandler<TLocal> {
  const listings = new WeakMap<HandlerContext, Promise<Result<RemoteResource[], CfApiClientError>>>();
  const listingFor = (ctx: HandlerContext) => {
    const known = listings.get(ctx);
    if (known !== undefined) return known;
    const fresh = spec.list(createCfClient(ctx.auth, ctx.fetch), ctx.auth.accountId, ctx);
    listings.set(ctx, fresh);
    return fresh;
  };
  return {
    type: spec.type,
    displayName: spec.displayName,
    extract: (config) => spec.extract(config),
    reconcileConfig: (config, ctx) => reconcileOrphans(spec, config, ctx, listingFor),

    async reconcile(entries, ctx): Promise<ReconcileResult<TLocal>> {
      if (entries.length === 0) return { entries: [], results: [] };

      const client = createCfClient(ctx.auth, ctx.fetch);
      const listResult = await listingFor(ctx);

      const updated: TLocal[] = [];
      const results: SyncResult[] = [];

      if (!listResult.ok) {
        const identities = entries.map((entry) => ({ binding: entry.binding }));
        return { entries: [...entries], results: createFailureRows(spec.type, identities, listResult.error, ctx, failureOn(spec)) };
      }

      const remoteById = new Map(listResult.data.filter((r) => r.id !== undefined).map((r) => [r.id as string, r]));
      const remoteByName = new Map(listResult.data.map((r) => [r.name, r]));

      for (const entry of entries) {
        const row = { resourceType: spec.type, binding: entry.binding, local: true };
        const remoteName = spec.localName?.(entry) ?? spec.naming(ctx.prefix, entry.binding);

        const refusal = spec.refuse?.(entry, remoteName);
        if (refusal !== undefined) {
          results.push({ ...row, remoteName, action: "refused", detail: refusal });
          updated.push(entry);
          continue;
        }

        const localId = spec.localId?.(entry);
        const byId = localId ? remoteById.get(localId) : undefined;
        if (byId) {
          results.push({ ...row, remoteName: byId.name, action: "in-sync", remote: true, remoteId: byId.id });
          updated.push(entry);
          continue;
        }

        const stale = describeStaleId(localId);

        const byName = remoteByName.get(remoteName);
        if (byName) {
          const remoteId = byName.id ?? byName.name;
          const derivedName = spec.naming(ctx.projectPrefix ?? ctx.prefix, entry.binding);
          const identity = !spec.hasWritableId && spec.localName?.(entry) !== undefined;
          if (identity || remoteName === derivedName) {
            const written = spec.writeback(entry, byName, remoteName);
            if (ctx.dryRun && JSON.stringify(written) !== JSON.stringify(entry)) {
              const unwritten = spec.hasWritableId ? "the config names no id" : `the config does not name ${remoteName}`;
              const detail = `${(spec.hasWritableId ? stale : undefined) ?? unwritten}; --commit writes it back`;
              results.push({ ...row, remoteName, action: "drift", local: false, remote: true, remoteId, detail });
              updated.push(entry);
              continue;
            }
            results.push({ ...row, remoteName, action: "in-sync", remote: true, remoteId, detail: stale });
            updated.push(written);
            continue;
          }
          if (ctx.dryRun || ctx.adopt !== true) {
            const detail = [describeForeignName(remoteName, derivedName), stale].filter((part) => part !== undefined).join("; ");
            results.push({ ...row, remoteName, action: "would-adopt", remote: true, remoteId, detail });
            updated.push(entry);
            continue;
          }
          results.push({ ...row, remoteName, action: "adopted", remote: true, remoteId, detail: stale });
          updated.push(spec.writeback(entry, byName, remoteName));
          continue;
        }

        if (ctx.dryRun) {
          results.push({ ...row, remoteName, action: "would-create", remote: false, detail: stale });
          updated.push(entry);
          continue;
        }

        const createResult = await spec.create(client, ctx.auth.accountId, remoteName, ctx);
        if (!createResult.ok) {
          results.push(...createFailureRows(spec.type, [{ binding: entry.binding, remoteName }], createResult.error, ctx, failureOn(spec)));
          updated.push(entry);
          continue;
        }

        const created = createResult.data;
        results.push({ ...row, remoteName, action: "created", remote: true, remoteId: created.id ?? remoteName, detail: stale });
        updated.push(spec.writeback(entry, created, remoteName));
      }

      return { entries: updated, results };
    },
  };
}

function describeForeignName(remoteName: string, derivedName: string): string {
  return `${remoteName} is not ${derivedName}, the name the project name derives, so it may be another project's; --commit --adopt binds it`;
}

function failureOn(spec: Pick<ProvisionSpec<never>, "displayName" | "permission">): FailureRowOptions {
  return { surface: spec.displayName, permission: spec.permission };
}

async function reconcileOrphans<TLocal extends { binding: string }>(
  spec: ProvisionSpec<TLocal>,
  config: WranglerConfig,
  ctx: HandlerContext,
  listingFor: (ctx: HandlerContext) => Promise<Result<RemoteResource[], CfApiClientError>>,
): Promise<{ config: WranglerConfig; results: SyncResult[]; notes?: string[] }> {
  const orphans = ctx.orphans;
  if (orphans === undefined) return { config, results: [] };
  if (ctx.prefix === "") return { config, results: [], notes: [NO_PREFIX_NOTE] };

  const listed = await listingFor(ctx);
  if (!listed.ok) {
    if (spec.extract(config).length > 0) return { config, results: [] };
    return {
      config,
      results: [],
      notes: [`${spec.displayName}: orphans not checked — ${describeCfFailure(listed.error, ctx.scriptName, failureOn(spec))}`],
    };
  }

  const deployments = listDeployments(config);
  const declared = new Set(deployments.flatMap((deployment) => spec.declared(deployment.stated, ctx.prefix)));
  const head = spec.nameHead(ctx.prefix);
  const candidates = listed.data.filter(
    (remote) => remote.name.startsWith(head) && !declared.has(remote.name) && !(remote.id !== undefined && declared.has(remote.id)),
  );
  if (candidates.length === 0) return { config, results: [] };

  const scripts = await listWorkerScripts(ctx);
  if (!scripts.ok) {
    return {
      config,
      results: [],
      notes: [
        `${spec.displayName}: orphans not reported — the account's Worker scripts could not be listed, so no name's ownership is proven: ${describeCfFailure(scripts.error, ctx.scriptName, { surface: "Worker scripts" })}`,
      ],
    };
  }
  const own = new Set([
    ctx.scriptName,
    ...deployments.flatMap((deployment) => (deployment.effective.name === undefined ? [] : [deployment.effective.name])),
  ]);
  const others = scripts.data
    .filter((script) => !own.has(script.id))
    .map((script) => ({ script: script.id, head: spec.nameHead(deriveProjectPrefix(script.id)) }));

  const client = createCfClient(ctx.auth, ctx.fetch);
  const results: SyncResult[] = [];
  for (const remote of candidates) {
    const matching = others.filter((other) => remote.name.startsWith(other.head));
    if (matching.some((other) => other.head.length > head.length)) continue;
    if (matching.length > 0) {
      const sharing = matching.map((other) => other.script);
      results.push(describeSharedName(spec, remote, sharing, orphans));
    } else results.push(...(await settleOrphan(spec, remote, ctx, orphans, client)));
  }
  return { config, results };
}

function orphanRow(spec: Pick<ProvisionSpec<never>, "type">, remote: RemoteResource) {
  return { resourceType: spec.type, binding: remote.name, remoteName: remote.name, remoteId: remote.id ?? remote.name, local: false, remote: true };
}

function describeSharedName(
  spec: Pick<ProvisionSpec<never>, "type">,
  remote: RemoteResource,
  sharing: readonly string[],
  orphans: OrphanContext,
): SyncResult {
  const [workers, theirs] = sharing.length === 1 ? ["Worker", "that Worker's"] : ["Workers", "theirs"];
  const shared = `no deployment here declares it, but the prefix of ${workers} ${sharing.join(", ")} matches it too, so it may be ${theirs}`;
  return orphans.prune.includes(remote.name)
    ? { ...orphanRow(spec, remote), action: "refused", detail: `${shared}; if no Worker uses it, delete it by hand — nothing was sent` }
    : { ...orphanRow(spec, remote), action: "remote-only", detail: `${shared}; kept: if no Worker uses it, delete it by hand` };
}

async function settleOrphan<TLocal extends { binding: string }>(
  spec: ProvisionSpec<TLocal>,
  remote: RemoteResource,
  ctx: HandlerContext,
  orphans: OrphanContext,
  client: CfClient,
): Promise<SyncResult[]> {
  const row = orphanRow(spec, remote);
  const identity = [{ binding: remote.name, remoteName: remote.name }];
  if (!orphans.prune.includes(remote.name)) {
    const detail = `no deployment declares it; kept: name it with --prune-resource ${remote.name}${spec.destroysData ? " --prune-data" : ""} to delete it`;
    return [{ ...row, action: "remote-only", detail }];
  }
  if (spec.destroysData && !orphans.pruneData) {
    return [{ ...row, action: "refused", detail: "deleting it destroys the data in it; add --prune-data to delete it" }];
  }
  if (ctx.dryRun) {
    return [{ ...row, action: "would-delete", detail: "no deployment declares it; --commit deletes it, as --prune-resource names it" }];
  }
  if (spec.destroysData && orphans.sandboxed) {
    const detail = "deleting it destroys the data in it, which is done on the host, never in a workspace (IS_SANDBOX=1); nothing was sent";
    return [{ ...row, action: "refused", detail }];
  }
  if (spec.guardDelete !== undefined) {
    const guard = await spec.guardDelete(client, ctx.auth.accountId, remote);
    if (!guard.ok) return createFailureRows(spec.type, identity, guard.error, ctx, failureOn(spec));
    if (guard.data !== undefined) return [{ ...row, action: "refused", detail: guard.data }];
  }
  const removed = await spec.remove(client, ctx.auth.accountId, remote);
  if (!removed.ok) return createFailureRows(spec.type, identity, removed.error, ctx, failureOn(spec));
  return [{ ...row, action: "deleted", remote: false, detail: "no deployment declares it; deleted as --prune-resource named it" }];
}
