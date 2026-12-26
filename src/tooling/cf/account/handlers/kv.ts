import { ok } from "../../../../result/result";
import { KV_STORAGE_PERMISSION, kvNamespacePath, kvNamespacesPath } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { KvNamespaceConfig } from "../../types";
import { derivePrefixedName, prefixedNameHead } from "./naming";
import { createProvisionedHandler } from "./provisioned";

/** Provisions KV namespaces under the prefixed name, writing each namespace's id back into the config. @internal */
export const kvHandler = createProvisionedHandler<KvNamespaceConfig>({
  type: "kv_namespaces",
  displayName: "KV Namespaces",
  permission: KV_STORAGE_PERMISSION,
  extract: (config) => config.kv_namespaces ?? [],
  list: async (client, accountId) => {
    const res = await client.list(kvNamespacesPath(accountId), CF_OPERATIONS.listKvNamespaces);
    return res.ok ? ok(res.data.map((ns) => ({ id: ns.id, name: ns.title }))) : res;
  },
  create: async (client, accountId, name) => {
    const res = await client.post(kvNamespacesPath(accountId), { title: name }, CF_OPERATIONS.createKvNamespace);
    return res.ok ? ok({ id: res.data.id, name: res.data.title }) : res;
  },
  naming: derivePrefixedName,
  hasWritableId: true,
  destroysData: true,
  nameHead: prefixedNameHead,
  declared: (block, prefix) =>
    (block.kv_namespaces ?? [])
      .flatMap((entry) => [entry.id, entry.preview_id, derivePrefixedName(prefix, entry.binding)])
      .filter((value): value is string => value !== undefined),
  remove: (client, accountId, remote) => client.delete(kvNamespacePath(accountId, remote.id as string), CF_OPERATIONS.deleteKvNamespace),
  localId: (entry) => entry.id,
  remoteIdForm: /^[0-9a-f]{32}$/i,
  writeback: (entry, remote) => ({ ...entry, id: remote.id as string }),
});
