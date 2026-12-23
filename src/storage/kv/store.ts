import { createLogger } from "../../logging/logger";
import { captureResult } from "../../result/result";
import { createJsonCodec } from "./codec";
import type { KVEntry, KVListEntry, KVListOptions, KVNamespaceLike, KVSetOptions, KVStore, KVStoreOptions, KVCodec } from "./types";

const KV_PREFIX_SEPARATOR = "||";

/** Creates a typed KV store wrapping a KVNamespace with codec, prefix, and Result-wrapped ops. @public */
export function createKVStore<T = unknown>(kv: KVNamespaceLike, options?: KVStoreOptions<T>): KVStore<T> {
  if (options?.prefix === "") {
    throw new Error(
      "createKVStore: `prefix` must not be an empty string — omit it for an unprefixed store, which is what an empty string silently becomes.",
    );
  }
  const prefix = options?.prefix;
  if (prefix?.includes("||") || prefix?.endsWith("|")) {
    throw new Error(`createKVStore: \`prefix\` must not contain "||" or end with "|": ${prefix}`);
  }
  const codec: KVCodec<T> = (options?.codec ?? createJsonCodec()) as KVCodec<T>;
  const defaultTtl = options?.defaultTtl;
  const logger = options?.logger ?? createLogger("storage/kv", { minLevel: "warn" });

  function validateKey(key: string): void {
    if (key.includes("||")) throw new Error('KV key must not contain "||"');
    if (key.startsWith("|")) throw new Error('KV key must not start with "|"');
  }

  function prefixKey(key: string): string {
    return prefix ? `${prefix}${KV_PREFIX_SEPARATOR}${key}` : key;
  }

  function stripPrefix(name: string): string {
    if (!prefix) return name;
    const pfx = `${prefix}${KV_PREFIX_SEPARATOR}`;
    return name.startsWith(pfx) ? name.slice(pfx.length) : name;
  }

  function validateExpiry(opts?: KVSetOptions): void {
    if (opts?.ttl === undefined || opts.expiration === undefined) return;
    throw new Error("KV write names both `ttl` and `expiration` — name one, because KV keeps `ttl` and ignores `expiration` without an error.");
  }

  function buildPutOptions(opts?: KVSetOptions): { expirationTtl?: number; expiration?: number; metadata?: unknown } | undefined {
    const ttl = opts?.ttl ?? (opts?.expiration === undefined ? defaultTtl : undefined);
    if (ttl === undefined && opts?.expiration === undefined && opts?.metadata === undefined) return undefined;
    return {
      ...(ttl !== undefined ? { expirationTtl: ttl } : {}),
      ...(opts?.expiration !== undefined ? { expiration: opts.expiration } : {}),
      ...(opts?.metadata !== undefined ? { metadata: opts.metadata } : {}),
    };
  }

  async function getRaw(fullKey: string): Promise<string | ArrayBuffer | null> {
    if (codec.type === "arrayBuffer") return kv.get(fullKey, { type: "arrayBuffer" });
    return kv.get(fullKey, { type: "text" });
  }

  function decode(raw: string | ArrayBuffer): T {
    try {
      return codec.decode(raw);
    } catch (err) {
      logger.warn("kv.decode-error", { thrown: err instanceof Error ? err.name : typeof err });
      throw err;
    }
  }

  return {
    get(key) {
      return captureResult(async () => {
        validateKey(key);
        const raw = await getRaw(prefixKey(key));
        return raw === null ? null : decode(raw);
      });
    },

    getWithMeta<M = unknown>(key: string) {
      return captureResult(async (): Promise<KVEntry<T, M>> => {
        validateKey(key);
        const fullKey = prefixKey(key);
        const { value, metadata } =
          codec.type === "arrayBuffer"
            ? await kv.getWithMetadata<M>(fullKey, { type: "arrayBuffer" })
            : await kv.getWithMetadata<M>(fullKey, { type: "text" });
        return { value: value !== null ? decode(value) : null, metadata };
      });
    },

    set(key, value, opts) {
      return captureResult(async () => {
        validateKey(key);
        validateExpiry(opts);
        await kv.put(prefixKey(key), codec.encode(value), buildPutOptions(opts));
      });
    },

    delete(key) {
      return captureResult(async () => {
        validateKey(key);
        await kv.delete(prefixKey(key));
      });
    },

    getOrSet(key, factory, opts) {
      return captureResult(async () => {
        validateKey(key);
        validateExpiry(opts);
        const raw = await getRaw(prefixKey(key));
        if (raw !== null) return decode(raw);
        logger.debug("kv.miss");
        const value = await factory();
        try {
          await kv.put(prefixKey(key), codec.encode(value), buildPutOptions(opts));
        } catch (err) {
          logger.warn("kv.write-error", { thrown: err instanceof Error ? err.name : typeof err });
        }
        return value;
      });
    },

    list<M = unknown>(listOpts?: KVListOptions) {
      return captureResult(async () => {
        if (listOpts?.prefix !== undefined) validateKey(listOpts.prefix);
        const listPrefix = prefix
          ? listOpts?.prefix
            ? `${prefix}${KV_PREFIX_SEPARATOR}${listOpts.prefix}`
            : `${prefix}${KV_PREFIX_SEPARATOR}`
          : listOpts?.prefix;
        const res = await kv.list<M>({ ...listOpts, ...(listPrefix !== undefined ? { prefix: listPrefix } : {}) });
        const keys: KVListEntry<M>[] = res.keys.map(({ name, expiration, metadata }) => ({
          name: stripPrefix(name),
          ...(expiration !== undefined ? { expiration } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
        }));
        return { keys, ...(res.cursor !== undefined ? { cursor: res.cursor } : {}), complete: res.list_complete };
      });
    },
  };
}
