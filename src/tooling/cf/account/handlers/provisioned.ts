import { ok } from "../../../../result/result";
import type { Result } from "../../../../result/types";
import { createCfClient } from "../../api/client";
import { describeCfFailure } from "../../api/errors";
import { withR2Jurisdiction } from "../../api/jurisdiction";
import type { CfApiClientError } from "../../api/types";
import type { CfClient } from "../../api/types";
import { listDeployments } from "../../config/environment";
import type { SyncResult } from "../../types";
import type { WranglerConfig } from "../../types";
import { deriveProjectPrefix } from "./naming";
import { createFailureRows, describeMissingId, describeStaleId } from "./rows";
import { listWorkerScripts } from "./scripts";
import type { HandlerContext, ReconcileResult } from "./types";
import type { OrphanContext, ProvisionedHandler, RemoteResource } from "./types";
import type { FailureRowOptions, ProvisionSpec } from "./types";

const NO_PREFIX_NOTE = "--no-prefix: no name proves a resource is this project's, so no orphan is reported";

type Listing = Result<RemoteResource[], CfApiClientError>;
type ListingFor = (ctx: HandlerContext, jurisdiction: string | undefined) => Promise<Listing>;

function clientFor(ctx: HandlerContext, jurisdiction: string | undefined): CfClient {
  return createCfClient(ctx.auth, withR2Jurisdiction(ctx.fetch, jurisdiction));
}

/** Creates a handler that reconciles a provisioned binding by list, match-by-id, match-by-name, create, write-back. @internal */
export function createProvisionedHandler<TLocal extends { binding: string }>(spec: ProvisionSpec<TLocal>): ProvisionedHandler<TLocal> {
  const listings = new WeakMap<HandlerContext, Map<string | undefined, Promise<Listing>>>();
  const listingFor: ListingFor = (ctx, jurisdiction) => {
    const held = listings.get(ctx) ?? new Map<string | undefined, Promise<Listing>>();
    listings.set(ctx, held);
    const known = held.get(jurisdiction);
    if (known !== undefined) return known;
    const fresh = spec
      .list(clientFor(ctx, jurisdiction), ctx.auth.accountId, ctx)
      .then((listed) => (listed.ok && jurisdiction !== undefined ? ok(listed.data.map((remote) => ({ ...remote, jurisdiction }))) : listed));
    held.set(jurisdiction, fresh);
    return fresh;
  };
  return {
    type: spec.type,
    displayName: spec.displayName,
    extract: (config) => spec.extract(config),
    reconcileConfig: (config, ctx) => reconcileOrphans(spec, config, ctx, listingFor),

    async reconcile(entries, ctx): Promise<ReconcileResult<TLocal>> {
      if (entries.length === 0) return { entries: [], results: [] };

      const updated: TLocal[] = [];
      const results: SyncResult[] = [];

      for (const entry of entries) {
        const jurisdiction = spec.jurisdiction?.(entry);
        const listed = await listingFor(ctx, jurisdiction);
        if (!listed.ok) {
          results.push(...createFailureRows(spec.type, [{ binding: entry.binding }], listed.error, ctx, failureOn(spec)));
          updated.push(entry);
          continue;
        }
        const row = { resourceType: spec.type, binding: entry.binding, local: true };
        const remoteName = spec.localName?.(entry) ?? spec.naming(ctx.prefix, entry.binding);

        const localId = spec.localId?.(entry);
        const byId = localId ? listed.data.find((remote) => remote.id === localId) : undefined;
        if (byId) {
          results.push({ ...row, remoteName: byId.name, action: "in-sync", remote: true, remoteId: byId.id });
          updated.push(entry);
          continue;
        }

        const stale = describeStaleId(localId);

        const byName = listed.data.find((remote) => remote.name === remoteName);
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

        if (localId && (spec.remoteIdForm?.test(localId) ?? true)) {
          results.push({ ...row, remoteName, action: "refused", remote: false, detail: describeMissingId(localId, remoteName) });
          updated.push(entry);
          continue;
        }

        if (ctx.dryRun) {
          results.push({ ...row, remoteName, action: "would-create", remote: false, detail: stale });
          updated.push(entry);
          continue;
        }

        const createResult = await spec.create(clientFor(ctx, jurisdiction), ctx.auth.accountId, remoteName, ctx, entry);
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
  listingFor: ListingFor,
): Promise<{ config: WranglerConfig; results: SyncResult[]; notes?: string[] }> {
  const orphans = ctx.orphans;
  if (orphans === undefined) return { config, results: [] };
  if (ctx.prefix === "") return { config, results: [], notes: [NO_PREFIX_NOTE] };

  const deployments = listDeployments(config);
  const stated = deployments.flatMap((deployment) => spec.extract(deployment.stated).map((entry) => spec.jurisdiction?.(entry)));
  const reported = new Set(spec.extract(config).map((entry) => spec.jurisdiction?.(entry)));
  const remotes: RemoteResource[] = [];
  const unlisted: string[] = [];
  const notes: string[] = [];
  for (const jurisdiction of new Set([undefined, ...stated])) {
    const listed = await listingFor(ctx, jurisdiction);
    if (listed.ok) {
      remotes.push(...listed.data);
      continue;
    }
    const place = describePlace(jurisdiction);
    unlisted.push(place);
    if (reported.has(jurisdiction)) continue;
    const surface = jurisdiction === undefined ? spec.displayName : `${spec.displayName} in ${place}`;
    notes.push(`${surface}: orphans not checked — ${describeCfFailure(listed.error, ctx.scriptName, failureOn(spec))}`);
  }

  const declared = new Set(deployments.flatMap((deployment) => spec.declared(deployment.stated, ctx.prefix)));
  const head = spec.nameHead(ctx.prefix);
  const candidates = remotes.filter(
    (remote) => remote.name.startsWith(head) && !declared.has(remote.name) && !(remote.id !== undefined && declared.has(remote.id)),
  );
  const remarks = notes.length === 0 ? {} : { notes };
  if (candidates.length === 0) return { config, results: [], ...remarks };

  const scripts = await listWorkerScripts(ctx);
  if (!scripts.ok) {
    return {
      config,
      results: [],
      notes: [
        ...notes,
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

  const results: SyncResult[] = [];
  for (const remote of candidates) {
    const matching = others.filter((other) => remote.name.startsWith(other.head));
    if (matching.some((other) => other.head.length > head.length)) continue;
    if (matching.length > 0) {
      const sharing = matching.map((other) => other.script);
      results.push(describeSharedName(spec, remote, sharing, orphans));
      continue;
    }
    const holders = candidates.filter((other) => other.name === remote.name).map((other) => describePlace(other.jurisdiction));
    const ambiguity = describeAmbiguity(holders, unlisted);
    if (ambiguity === undefined) results.push(...(await settleOrphan(spec, remote, ctx, orphans)));
    else results.push(describeAmbiguousName(spec, remote, ambiguity, orphans));
  }
  return { config, results, ...remarks };
}

function describePlace(jurisdiction: string | undefined): string {
  return jurisdiction === undefined ? "no jurisdiction" : `jurisdiction ${jurisdiction}`;
}

function describeAmbiguity(holders: readonly string[], unlisted: readonly string[]): string | undefined {
  if (holders.length > 1) return `the name is held in ${holders.join(" and in ")}, and --prune-resource cannot say which`;
  if (unlisted.length > 0) return `the listing for ${unlisted.join(" and for ")} failed, so the name may be held there too`;
  return undefined;
}

function describeAmbiguousName(
  spec: Pick<ProvisionSpec<never>, "type">,
  remote: RemoteResource,
  ambiguity: string,
  orphans: OrphanContext,
): SyncResult {
  const detail = `no deployment declares the one in ${describePlace(remote.jurisdiction)}, but ${ambiguity}`;
  return orphans.prune.includes(remote.name)
    ? { ...orphanRow(spec, remote), action: "refused", detail: `${detail}; delete it by hand — nothing was sent` }
    : { ...orphanRow(spec, remote), action: "remote-only", detail: `${detail}; kept` };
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
): Promise<SyncResult[]> {
  const client = clientFor(ctx, remote.jurisdiction);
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
