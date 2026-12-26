import { ok } from "../../../../result/result";
import type { Result } from "../../../../result/types";
import { createCfClient } from "../../api/client";
import { D1_DATABASE_ID, D1_PERMISSION, D1_WRITE_PERMISSION, d1DatabasePath, d1Path } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfApiClientError, CfD1Database } from "../../api/types";
import type { D1DatabaseConfig } from "../../types";
import { createD1EnvironmentPass, D1_DISPLAY_NAME } from "./d1-env";
import { derivePrefixedName, prefixedNameHead, previewName } from "./naming";
import { createProvisionedHandler } from "./provisioned";
import type { D1Inventory, HandlerContext, ResourceHandler } from "./types";

const D1_WRITE_UNVERIFIED = `D1 write access is unverified — a token without ${D1_WRITE_PERMISSION} fails the first forge db migrate --target remote`;

function createD1Inventory(ctx: HandlerContext): D1Inventory {
  let listing: Promise<Result<CfD1Database[], CfApiClientError>> | undefined;
  let attempted = false;
  return {
    list: () => (listing ??= createCfClient(ctx.auth, ctx.fetch).list(d1Path(ctx.auth.accountId), CF_OPERATIONS.listD1Databases)),
    record(created) {
      attempted = true;
      if (!created.ok || listing === undefined) return;
      listing = listing.then((listed) => (listed.ok ? ok([...listed.data, created.data]) : listed));
    },
    attemptedCreate: () => attempted,
  };
}

/** The D1 handler, sharing one account listing across its reconcile and its environment pass. @internal */
export function createD1Handler(): ResourceHandler<D1DatabaseConfig> {
  const inventories = new WeakMap<HandlerContext, D1Inventory>();
  const inventoryFor = (ctx: HandlerContext): D1Inventory => {
    const known = inventories.get(ctx);
    if (known !== undefined) return known;
    const fresh = createD1Inventory(ctx);
    inventories.set(ctx, fresh);
    return fresh;
  };
  const provisioned = createProvisionedHandler<D1DatabaseConfig>({
    type: "d1_databases",
    displayName: D1_DISPLAY_NAME,
    permission: D1_PERMISSION,
    extract: (config) => config.d1_databases ?? [],
    list: async (_client, _accountId, ctx) => {
      const res = await inventoryFor(ctx).list();
      return res.ok ? ok(res.data.map((db) => ({ id: db.uuid, name: db.name }))) : res;
    },
    create: async (client, accountId, name, ctx, entry) => {
      const body = entry.jurisdiction === undefined ? { name } : { name, jurisdiction: entry.jurisdiction };
      const res = await client.post(d1Path(accountId), body, CF_OPERATIONS.createD1Database);
      inventoryFor(ctx).record(res);
      return res.ok ? ok({ id: res.data.uuid, name: res.data.name }) : res;
    },
    naming: derivePrefixedName,
    hasWritableId: true,
    destroysData: true,
    nameHead: prefixedNameHead,
    declared: (block, prefix) =>
      (block.d1_databases ?? [])
        .flatMap((entry) => [
          entry.database_id,
          entry.preview_database_id,
          entry.database_name ?? derivePrefixedName(prefix, entry.binding),
          previewName(entry, prefix),
        ])
        .filter((value): value is string => value !== undefined),
    remove: (client, accountId, remote) => client.delete(d1DatabasePath(accountId, remote.id as string), CF_OPERATIONS.deleteD1Database),
    localId: (entry) => entry.database_id,
    remoteIdForm: D1_DATABASE_ID,
    localName: (entry) => entry.database_name,
    writeback: (entry, remote, name) => ({ ...entry, database_id: remote.id as string, database_name: name }),
  });
  const environmentPass = createD1EnvironmentPass((ctx) => inventoryFor(ctx).list());
  return {
    ...provisioned,
    async reconcileConfig(config, ctx) {
      const environments = await environmentPass(config, ctx);
      const orphans = await provisioned.reconcileConfig(environments.config, ctx);
      return {
        config: orphans.config,
        results: [...environments.results, ...orphans.results],
        notes: [...(environments.notes ?? []), ...(orphans.notes ?? [])],
      };
    },
    async reconcile(entries, ctx) {
      const base = await provisioned.reconcile(entries, ctx);
      if (ctx.dryRun || entries.length === 0 || inventoryFor(ctx).attemptedCreate()) return base;
      return { ...base, notes: [...(base.notes ?? []), D1_WRITE_UNVERIFIED] };
    },
  };
}
