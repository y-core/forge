import { ok } from "../../../../result/result";
import { R2_STORAGE_PERMISSION, r2ObjectsPath } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { R2BucketConfig } from "../../types";
import { deriveDnsName, dnsNameHead } from "./naming";
import { createProvisionedHandler } from "./provisioned";

const path = (accountId: string) => `/accounts/${encodeURIComponent(accountId)}/r2/buckets`;

const R2_NOT_EMPTY = "it still holds objects, and Cloudflare deletes only an empty bucket; empty it, then prune it — nothing was sent";

export const r2Handler = createProvisionedHandler<R2BucketConfig>({
  type: "r2_buckets",
  displayName: "R2 Buckets",
  permission: R2_STORAGE_PERMISSION,
  extract: (config) => config.r2_buckets ?? [],
  list: async (client, accountId) => {
    const res = await client.list(path(accountId), CF_OPERATIONS.listR2Buckets);
    return res.ok ? { ok: true, data: res.data.map((b) => ({ name: b.name })) } : res;
  },
  create: async (client, accountId, name) => {
    const res = await client.put(`${path(accountId)}/${encodeURIComponent(name)}`, {}, CF_OPERATIONS.createR2Bucket);
    return res.ok ? { ok: true, data: { name } } : res;
  },
  naming: deriveDnsName,
  hasWritableId: false,
  destroysData: true,
  nameHead: dnsNameHead,
  declared: (block, prefix) =>
    (block.r2_buckets ?? [])
      .flatMap((entry) => [entry.bucket_name ?? deriveDnsName(prefix, entry.binding), entry.preview_bucket_name])
      .filter((value): value is string => value !== undefined),
  guardDelete: async (client, accountId, remote) => {
    const listed = await client.get(`${r2ObjectsPath(accountId, remote.name)}?per_page=1`, CF_OPERATIONS.listR2Objects);
    if (!listed.ok) return listed;
    return ok(listed.data.length === 0 ? undefined : R2_NOT_EMPTY);
  },
  remove: (client, accountId, remote) => client.delete(`${path(accountId)}/${encodeURIComponent(remote.name)}`, CF_OPERATIONS.deleteR2Bucket),
  localName: (entry) => entry.bucket_name,
  writeback: (entry, _remote, name) => ({ ...entry, bucket_name: name }),
});
