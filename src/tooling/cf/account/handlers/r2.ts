import { ok } from "../../../../result/result";
import { R2_STORAGE_PERMISSION, r2BucketPath, r2BucketsPath, r2ObjectsPath } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { R2BucketConfig } from "../../types";
import { deriveDnsName, dnsNameHead } from "./naming";
import { createProvisionedHandler } from "./provisioned";

const R2_NOT_EMPTY = "it still holds objects, and Cloudflare deletes only an empty bucket; empty it, then prune it — nothing was sent";

/** Provisions R2 buckets under the prefixed DNS-shaped name, refusing to prune a bucket that still holds objects. @internal */
export const r2Handler = createProvisionedHandler<R2BucketConfig>({
  type: "r2_buckets",
  displayName: "R2 Buckets",
  permission: R2_STORAGE_PERMISSION,
  extract: (config) => config.r2_buckets ?? [],
  list: async (client, accountId) => {
    const res = await client.list(r2BucketsPath(accountId), CF_OPERATIONS.listR2Buckets);
    return res.ok ? ok(res.data.map((b) => ({ name: b.name }))) : res;
  },
  create: async (client, accountId, name) => {
    const res = await client.put(r2BucketPath(accountId, name), {}, CF_OPERATIONS.createR2Bucket);
    return res.ok ? ok({ name }) : res;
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
  remove: (client, accountId, remote) => client.delete(r2BucketPath(accountId, remote.name), CF_OPERATIONS.deleteR2Bucket),
  refuse: (entry, name) =>
    entry.jurisdiction === undefined
      ? undefined
      : `declares jurisdiction ${entry.jurisdiction}, and forge reads and creates only buckets with none — create it with \`wrangler r2 bucket create ${name} --jurisdiction ${entry.jurisdiction}\`, and leave the R2 buckets out of the sync with --resources; nothing was sent for it`,
  localName: (entry) => entry.bucket_name,
  writeback: (entry, _remote, name) => ({ ...entry, bucket_name: name }),
});
