import type { AppContext } from "../../context/types";
import type { Logger } from "../../logging/types";
import type { Result } from "../../result/types";

/** Determines which KV get overload to call and how to encode/decode the value. @public */
export type KVValueType = "text" | "arrayBuffer";

/** Codec for encoding/decoding values stored in KV. @public */
export interface KVCodec<T> {
  readonly type: KVValueType;
  encode(value: T): string | ArrayBuffer;
  decode(raw: string | ArrayBuffer): T;
}

/** Structural contract — the consumed surface of a KV namespace binding. @public */
export interface KVNamespaceLike {
  delete(key: string): Promise<void>;
  get(key: string, options: { type: "text" }): Promise<string | null>;
  get(key: string, options: { type: "arrayBuffer" }): Promise<ArrayBuffer | null>;
  getWithMetadata<M = unknown>(key: string, options: { type: "text" }): Promise<{ value: string | null; metadata: M | null }>;
  getWithMetadata<M = unknown>(key: string, options: { type: "arrayBuffer" }): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
  put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream, options?: KVPutOptions): Promise<void>;
  list<M = unknown>(options?: KVListOptions): Promise<KVListResult<M>>;
}

/** Minimal structural KV namespace, adding the `json` and `stream` reads of `@cloudflare/workers-types` — type-only, erases at runtime. @public */
export interface KVNamespace extends KVNamespaceLike {
  get(key: string, options: { type: "text" }): Promise<string | null>;
  get(key: string, options: { type: "arrayBuffer" }): Promise<ArrayBuffer | null>;
  get<V = unknown>(key: string, type: "json"): Promise<V | null>;
  get<V = unknown>(key: string, options: { type: "json" }): Promise<V | null>;
  get(key: string, type: "stream"): Promise<ReadableStream | null>;
  get(key: string, options: { type: "stream" }): Promise<ReadableStream | null>;
  getWithMetadata<M = unknown>(key: string, options: { type: "text" }): Promise<{ value: string | null; metadata: M | null }>;
  getWithMetadata<M = unknown>(key: string, options: { type: "arrayBuffer" }): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
  getWithMetadata<V = unknown, M = unknown>(key: string, type: "json"): Promise<{ value: V | null; metadata: M | null }>;
  getWithMetadata<V = unknown, M = unknown>(key: string, options: { type: "json" }): Promise<{ value: V | null; metadata: M | null }>;
  getWithMetadata<M = unknown>(key: string, type: "stream"): Promise<{ value: ReadableStream | null; metadata: M | null }>;
  getWithMetadata<M = unknown>(key: string, options: { type: "stream" }): Promise<{ value: ReadableStream | null; metadata: M | null }>;
}

/** The options a KV binding's `put` takes: a relative or absolute expiry, and metadata. @public */
export interface KVPutOptions {
  expirationTtl?: number;
  expiration?: number;
  metadata?: unknown;
}

/** The options a KV binding's `list` takes: a key prefix, a page size and a resume cursor. @public */
export interface KVListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
}

/** One page of a KV binding's `list`: its keys, and a cursor while `list_complete` is false. @public */
export interface KVListResult<M = unknown> {
  keys: Array<{ name: string; expiration?: number; metadata?: M }>;
  list_complete: boolean;
  cursor?: string;
}

/** Options for `createKVStore`: a key prefix, a codec, the TTL in seconds of a write that names neither `ttl` nor `expiration`, and the logger for misses, decode failures and a `getOrSet` write that failed. @public */
export interface KVStoreOptions<T = unknown> {
  prefix?: string;
  codec?: KVCodec<T>;
  defaultTtl?: number;
  logger?: Logger;
}

/** Per-write options for `KVStore.set` and `getOrSet`: metadata, and either a relative `ttl` in seconds or an absolute `expiration` in Unix seconds; a write naming both is refused. @public */
export interface KVSetOptions {
  ttl?: number;
  expiration?: number;
  metadata?: unknown;
}

/** A value read with its metadata, each `null` when the key or its metadata is absent. @public */
export interface KVEntry<T = unknown, M = unknown> {
  value: T | null;
  metadata: M | null;
}

/** One key a `KVStore` list returns, its store prefix removed. @public */
export interface KVListEntry<M = unknown> {
  name: string;
  expiration?: number;
  metadata?: M;
}

/** A prefixed, codec-typed view over one KV namespace where every operation returns a `Result`. @public */
export interface KVStore<T = unknown> {
  delete(key: string): Promise<Result<void>>;
  get(key: string): Promise<Result<T | null>>;
  getWithMeta<M = unknown>(key: string): Promise<Result<KVEntry<T, M>>>;
  set(key: string, value: T, options?: KVSetOptions): Promise<Result<void>>;
  /** Reads the value, or answers what `factory` makes and stores it; a store that fails is logged, and the made value is still answered. */
  getOrSet(key: string, factory: () => T | Promise<T>, options?: KVSetOptions): Promise<Result<T>>;
  list<M = unknown>(options?: KVListOptions): Promise<Result<{ keys: KVListEntry<M>[]; cursor?: string; complete: boolean }>>;
}

/** Options for resolving a KV binding from context. @public */
export interface KVBindingOptions<Bindings = Record<string, unknown>, T = unknown, NS extends KVNamespaceLike = KVNamespace> {
  binding: (c: AppContext<Bindings>) => NS | undefined;
  required?: boolean;
  store?: KVStoreOptions<T>;
}
