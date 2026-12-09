import { ok } from "../../../../result/result";
import { QUEUES_PERMISSION, queuePath, queuesPath } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { QueueProducerConfig } from "../../types";
import { deriveDnsName, dnsNameHead } from "./naming";
import { createProvisionedHandler } from "./provisioned";

/** Provisions queue producers under the prefixed DNS-shaped name, writing each queue's id back into the config. @internal */
export const queuesHandler = createProvisionedHandler<QueueProducerConfig>({
  type: "queues",
  displayName: "Queues",
  permission: QUEUES_PERMISSION,
  extract: (config) => config.queues?.producers ?? [],
  list: async (client, accountId) => {
    const res = await client.list(queuesPath(accountId), CF_OPERATIONS.listQueues);
    return res.ok ? ok(res.data.map((q) => ({ id: q.queue_id, name: q.queue_name }))) : res;
  },
  create: async (client, accountId, name) => {
    const res = await client.post(queuesPath(accountId), { queue_name: name }, CF_OPERATIONS.createQueue);
    return res.ok ? ok({ id: res.data.queue_id, name: res.data.queue_name }) : res;
  },
  naming: deriveDnsName,
  hasWritableId: false,
  destroysData: true,
  nameHead: dnsNameHead,
  declared: (block, prefix) =>
    [
      ...(block.queues?.producers ?? []).flatMap((p) => [p.queue ?? deriveDnsName(prefix, p.binding), p.queue_id]),
      ...(block.queues?.consumers ?? []).flatMap((c) => [c.queue, c.dead_letter_queue]),
    ].filter((value): value is string => value !== undefined),
  remove: (client, accountId, remote) => client.delete(queuePath(accountId, remote.id as string), CF_OPERATIONS.deleteQueue),
  localId: (entry) => entry.queue_id,
  localName: (entry) => entry.queue,
  // `queue_id` is read but never written: wrangler validates a producer against
  // `binding`, `queue`, `delivery_delay` and `remote`, and warns on anything else.
  writeback: (entry, _remote, name) => ({ ...entry, queue: name }),
});
