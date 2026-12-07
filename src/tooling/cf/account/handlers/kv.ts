import { CF_OPERATIONS } from "../../api/operations";
import type { KvNamespaceConfig } from "../../types";
import { derivePrefixedName } from "./naming";
import { createProvisionedHandler } from "./provisioned";

const path = (accountId: string) => `/accounts/${encodeURIComponent(accountId)}/storage/kv/namespaces`;

export const kvHandler = createProvisionedHandler<KvNamespaceConfig>({
  type: "kv_namespaces",
  displayName: "KV Namespaces",
  extract: (config) => config.kv_namespaces ?? [],
  list: async (client, accountId) => {
    const res = await client.list(path(accountId), CF_OPERATIONS.listKvNamespaces);
    return res.ok ? { ok: true, data: res.data.map((ns) => ({ id: ns.id, name: ns.title })) } : res;
  },
  create: async (client, accountId, name) => {
    const res = await client.post(path(accountId), { title: name }, CF_OPERATIONS.createKvNamespace);
    return res.ok ? { ok: true, data: { id: res.data.id, name: res.data.title } } : res;
  },
  naming: derivePrefixedName,
  localId: (entry) => entry.id,
  writeback: (entry, remote) => ({ ...entry, id: remote.id as string }),
});
