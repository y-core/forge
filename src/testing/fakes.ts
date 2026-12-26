import type { AssetsFetcher } from "../app/types";
import type { CacheLike, CacheStorageLike } from "../assets/client/types";
import { base64DecodeOrNull, base64Encode } from "../crypto/primitives/base64";
import { bytesToHex, utf8Decode, utf8Encode } from "../crypto/primitives/bytes";
import type { RateLimit } from "../security/types";
import { compareCodePoints } from "../storage/db/schema";
import { ROWS_WRITTEN_GUARD } from "../storage/db/sql";
import type { D1DatabaseLike, D1DatabaseSession, D1PreparedStatement, D1Result } from "../storage/db/types";
import type { KVListOptions, KVListResult, KVNamespace, KVPutOptions } from "../storage/kv/types";
import { CONTENT_TYPE_DEFAULT, lookupExtensionContentType } from "../storage/r2/content-type";
import type { R2BucketLike, R2ListLike, R2ObjectBodyLike, R2ObjectLike, R2PutLike } from "../storage/r2/types";
import { assertD1BindValues, D1_NO_STATEMENT } from "./bind-values";
import type { FakeCacheStorageOptions, FakeD1Options, FakeKVOptions, FakeR2Options, FakeRateLimitOptions } from "./types";

const KV_EXPIRATION_TTL_MIN = 60;
const KV_KEY_BYTES_MAX = 512;
const KV_METADATA_BYTES_MAX = 1024;
const KV_VALUE_BYTES_MAX = 26_214_400;
const KV_LIST_LIMIT_MAX = 1000;
const R2_LIST_LIMIT_MAX = 1000;
const R2_DELETE_KEYS_MAX = 1000;
const R2_KEY_BYTES_MAX = 1024;
const R2_METADATA_BYTES_MAX = 8192;
const ASSET_METHODS: readonly string[] = ["GET", "HEAD"];
const RATE_LIMIT_PERIODS: readonly number[] = [10, 60];
const RATE_LIMIT_OVERRIDES: readonly string[] = ["limit", "period", "delta"];

interface StoredEntry {
  bytes: Uint8Array;
  metadata?: unknown;
  expiration?: number;
}

const KV_READ_TYPES = ["text", "json", "arrayBuffer", "stream"] as const;

type KVReadType = (typeof KV_READ_TYPES)[number];

function encodeCursor(name: string): string {
  // Each binding pages on from the last name it listed, so a page deleted meanwhile moves nothing.
  return base64Encode(utf8Encode(name));
}

function namesAfter(names: Iterable<string>, prefix: string, cursor = ""): string[] {
  const after = utf8Decode(base64DecodeOrNull(cursor) ?? new Uint8Array());
  return [...names].filter((name) => name.startsWith(prefix) && (after === "" || compareCodePoints(name, after) > 0)).sort(compareCodePoints);
}

function readKVValue(value: unknown): string | ArrayBuffer | ArrayBufferView | ReadableStream {
  if (value instanceof ReadableStream || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
  if ((typeof value === "object" && value !== null) || typeof value === "function") {
    throw new TypeError("KV put() accepts only strings, ArrayBuffers, ArrayBufferViews, and ReadableStreams as values.");
  }
  return String(value);
}

function resolveExpiration(now: number, options?: KVPutOptions): number | undefined {
  // KV never reads an `expiration` beside an `expirationTtl`, not even to refuse one already past.
  if (options?.expirationTtl !== undefined) return now + options.expirationTtl;
  return options?.expiration;
}

function assertKVKey(operation: string, key: string): void {
  if (key === "") throw new Error(`KV ${operation}: key names must not be empty`);
  if (key === "." || key === "..") throw new Error(`KV ${operation}: illegal key name "${key}"`);
  const bytes = utf8Encode(key).byteLength;
  if (bytes > KV_KEY_BYTES_MAX) {
    throw new Error(`KV ${operation}: UTF-8 encoded length of ${bytes} exceeds key length limit of ${KV_KEY_BYTES_MAX}`);
  }
}

function assertKVPutOptions(nowSeconds: number, options?: KVPutOptions): void {
  if (options?.expirationTtl !== undefined && !(options.expirationTtl >= KV_EXPIRATION_TTL_MIN)) {
    throw new Error(`KV put: expirationTtl must be at least ${KV_EXPIRATION_TTL_MIN} seconds, received ${options.expirationTtl}`);
  }
  if (options?.expirationTtl === undefined && options?.expiration !== undefined && !(options.expiration >= nowSeconds + KV_EXPIRATION_TTL_MIN)) {
    throw new Error(`KV put: expiration must be at least ${KV_EXPIRATION_TTL_MIN} seconds in the future, received ${options.expiration}`);
  }
  if (options?.metadata !== undefined) {
    const bytes = utf8Encode(JSON.stringify(options.metadata)).byteLength;
    if (bytes > KV_METADATA_BYTES_MAX) throw new Error(`KV put: metadata length of ${bytes} exceeds limit of ${KV_METADATA_BYTES_MAX}`);
  }
}

function assertListLimit(binding: string, limit: number | undefined, max: number): void {
  if (limit === undefined) return;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new Error(`${binding} list: limit must be an integer from 1 to ${max}, received ${limit}`);
  }
}

/** In-memory `KVNamespace` fake backed by a per-instance `Map` of raw bytes, honoring `expirationTtl` and `expiration` against an injectable clock, and refusing the keys, values and sizes KV refuses. @public */
export function createFakeKV(seed?: Record<string, string>, { now }: FakeKVOptions = {}): KVNamespace {
  const data = new Map<string, StoredEntry>(Object.entries(seed ?? {}).map(([k, v]) => [k, { bytes: utf8Encode(v) }]));
  const clock = now ?? Date.now;
  const seconds = (): number => Math.floor(clock() / 1000);

  function live(key: string): StoredEntry | undefined {
    const entry = data.get(key);
    if (!entry) return undefined;
    if (entry.expiration !== undefined && entry.expiration <= seconds()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  }

  function read(key: string, options?: KVReadType | { type?: KVReadType }): unknown {
    const entry = live(key);
    if (!entry) return null;
    const type = (typeof options === "string" ? options : options?.type) ?? "text";
    if (!KV_READ_TYPES.includes(type)) {
      throw new TypeError('Unknown response type. Possible types are "text", "arrayBuffer", "json", and "stream".');
    }
    if (type === "arrayBuffer") return entry.bytes.slice().buffer as ArrayBuffer;
    if (type === "stream") return new Response(entry.bytes.slice()).body;
    const text = utf8Decode(entry.bytes);
    return type === "json" ? JSON.parse(text) : text;
  }

  const impl = {
    delete: async (key: string): Promise<void> => {
      assertKVKey("delete", key);
      data.delete(key);
    },
    get: async (key: string, options?: KVReadType | { type?: KVReadType }) => {
      assertKVKey("get", key);
      return read(key, options);
    },
    getWithMetadata: async (key: string, options?: KVReadType | { type?: KVReadType }) => {
      assertKVKey("getWithMetadata", key);
      return { value: read(key, options), metadata: live(key)?.metadata ?? null };
    },
    put: async (key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream, options?: KVPutOptions): Promise<void> => {
      assertKVKey("put", key);
      assertKVPutOptions(seconds(), options);
      // Decoding to a string here would replace every invalid UTF-8 sequence with U+FFFD
      // and silently corrupt binary values.
      const metadata: unknown = options?.metadata === undefined ? undefined : JSON.parse(JSON.stringify(options.metadata));
      const bytes = await toBytes(readKVValue(value));
      if (bytes.byteLength > KV_VALUE_BYTES_MAX) {
        throw new Error(`KV PUT failed: 413 Value length of ${bytes.byteLength} exceeds limit of ${KV_VALUE_BYTES_MAX}.`);
      }
      const expiration = resolveExpiration(seconds(), options);
      data.set(key, { bytes, ...(metadata !== undefined ? { metadata } : {}), ...(expiration !== undefined ? { expiration } : {}) });
    },
    list: async <M = unknown>(options?: KVListOptions): Promise<KVListResult<M>> => {
      const prefix = options?.prefix ?? "";
      const prefixBytes = utf8Encode(prefix).byteLength;
      if (prefixBytes > KV_KEY_BYTES_MAX) {
        throw new Error(`KV GET failed: 414 UTF-8 encoded length of ${prefixBytes} exceeds key length limit of ${KV_KEY_BYTES_MAX}.`);
      }
      assertListLimit("KV", options?.limit, KV_LIST_LIMIT_MAX);
      const names = namesAfter(data.keys(), prefix, options?.cursor).filter((n) => live(n) !== undefined);
      const page = names.slice(0, options?.limit ?? KV_LIST_LIMIT_MAX);
      const keys = page.map((name) => {
        const entry = data.get(name);
        return {
          name,
          ...(entry?.metadata === undefined || entry.metadata === null ? {} : { metadata: entry.metadata as M }),
          ...(entry?.expiration !== undefined ? { expiration: entry.expiration } : {}),
        };
      });
      if (page.length === names.length) return { keys, list_complete: true };
      return { keys, list_complete: false, cursor: encodeCursor(page.at(-1) as string) };
    },
  };
  return impl as unknown as KVNamespace;
}

/** In-memory rate-limit binding counting each key in fixed windows aligned to an injectable clock, refusing what the binding refuses; every key asked is recorded on `keys`. @public */
export function createFakeRateLimit({ limit, period, now }: FakeRateLimitOptions): RateLimit & { readonly keys: readonly string[] } {
  if (!RATE_LIMIT_PERIODS.includes(period)) throw new Error(`createFakeRateLimit: period must be 10 or 60, got ${JSON.stringify(period)}`);
  if (!(Number.isInteger(limit) && limit >= 1))
    throw new Error(`createFakeRateLimit: limit must be a positive integer, got ${JSON.stringify(limit)}`);
  const clock = now ?? Date.now;
  const windows = new Map<string, { epoch: number; count: number }>();
  const keys: string[] = [];
  return {
    keys,
    limit: async (options: unknown) => {
      if (options === null || typeof options !== "object") throw new Error("invalid rate limit options");
      const named = Object.keys(options).filter((name) => name !== "key");
      const overrides = named.filter((name) => RATE_LIMIT_OVERRIDES.includes(name));
      const unknown = named.filter((name) => !RATE_LIMIT_OVERRIDES.includes(name));
      if (unknown.length > 0) throw new Error(`bad rate limit options: [${unknown.join(",")}]`);
      if (overrides.length > 0) {
        throw new Error(
          `createFakeRateLimit: \`${overrides.join("`, `")}\` overrides the binding's window, which forge's RateLimit does not declare`,
        );
      }
      const { key = "" } = options as { key?: unknown };
      if (typeof key !== "string") throw new Error(`invalid key: ${String(key)}`);
      keys.push(key);
      const epoch = Math.floor(clock() / (period * 1000));
      const held = windows.get(key);
      const count = held?.epoch === epoch ? held.count : 0;
      if (count >= limit) return { success: false };
      windows.set(key, { epoch, count: count + 1 });
      return { success: true };
    },
  };
}

type FakeAsset = string | Uint8Array | { body: string | Uint8Array; type?: string };

/** `AssetsFetcher` fake serving an in-memory path→asset map with a content type, `404` for a path it does not hold and `405` for a method other than GET and HEAD, recording each path on `requests`. @public */
export function createFakeAssetsFetcher(files: Record<string, FakeAsset>): AssetsFetcher & { requests: readonly string[] } {
  const requests: string[] = [];
  return {
    requests,
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : undefined;
      const path = new URL(request ? request.url : String(input)).pathname;
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      requests.push(path);
      const asset = files[path];
      if (asset === undefined) return new Response("Not Found", { status: 404 });
      if (!ASSET_METHODS.includes(method)) return new Response("Method Not Allowed", { status: 405, headers: { allow: ASSET_METHODS.join(", ") } });
      const { body, type } = typeof asset === "string" || asset instanceof Uint8Array ? { body: asset, type: undefined } : asset;
      const headers = { "content-type": type ?? lookupExtensionContentType(path) ?? CONTENT_TYPE_DEFAULT };
      if (method === "HEAD") return new Response(null, { status: 200, headers });
      return new Response(typeof body === "string" ? body : new Uint8Array(body), { status: 200, headers });
    },
  };
}

function variesOnEverything(response: Response): boolean {
  return (response.headers.get("vary") ?? "").split(",").some((field) => field.trim() === "*");
}

/** In-memory `CacheStorage` fake for `attachPrecache`, whose `addAll` fetches through `fetch` and stores nothing unless a real `Cache` would take every response. @public */
export function createFakeCacheStorage({ fetch, baseUrl = "http://test" }: FakeCacheStorageOptions = {}): CacheStorageLike {
  const caches = new Map<string, Map<string, Response>>();
  const network =
    fetch ??
    (async (): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    });
  const toHref = (request: Request | string): string => {
    const parsed = new URL(typeof request === "string" ? request : request.url, baseUrl);
    parsed.hash = "";
    return parsed.href;
  };

  function cache(entries: Map<string, Response>): CacheLike {
    return {
      addAll: async (requests: readonly (Request | string)[]): Promise<void> => {
        const fetched = requests.map((request) => (typeof request === "string" ? new Request(toHref(request)) : request));
        if (fetched.some(({ method }) => method !== "GET")) throw new TypeError("Cache.addAll: a request is not a GET");
        const hrefs = fetched.map(toHref);
        const responses = await Promise.all(fetched.map((request) => network(request)));
        const failed = responses.find((response) => !response.ok || response.status === 206);
        if (failed !== undefined) throw new TypeError(`Cache.addAll: a request answered ${failed.status}`);
        if (responses.some(variesOnEverything)) throw new TypeError("Cache.addAll: a response varies on *");
        if (new Set(hrefs).size !== hrefs.length) throw new DOMException("Cache.addAll: the list names one request twice", "InvalidStateError");
        hrefs.forEach((href, index) => entries.set(href, responses[index] as Response));
      },
      match: async (request: Request | string): Promise<Response | undefined> => {
        if (typeof request !== "string" && request.method !== "GET") return undefined;
        return entries.get(toHref(request))?.clone();
      },
    };
  }

  return {
    open: async (cacheName: string): Promise<CacheLike> => {
      const entries = caches.get(cacheName) ?? new Map<string, Response>();
      caches.set(cacheName, entries);
      return cache(entries);
    },
    keys: async (): Promise<string[]> => [...caches.keys()],
    delete: async (cacheName: string): Promise<boolean> => caches.delete(cacheName),
  };
}

interface StoredR2Entry {
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
  httpMetadata?: R2PutLike["httpMetadata"];
  customMetadata?: Record<string, string>;
}

function hashBytes(bytes: Uint8Array): string {
  let h = 5381;
  for (const b of bytes) h = ((h << 5) + h + b) >>> 0;
  return h.toString(16).padStart(8, "0");
}

async function toBytes(value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | undefined | Blob): Promise<Uint8Array> {
  if (value === null || value === undefined) return new Uint8Array();
  if (typeof value === "string") return utf8Encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  if (value instanceof ReadableStream) {
    const reader = value.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      chunks.push(chunk);
      total += chunk.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
}

function assertR2DigestShape(digest: string | Uint8Array): void {
  if (typeof digest !== "string") {
    if (digest.byteLength !== 32) throw new TypeError(`SHA-256 is 32 bytes, not ${digest.byteLength}`);
    return;
  }
  if (digest.length !== 64) throw new TypeError(`SHA-256 is 64 hex characters, not ${digest.length}`);
  if (!/^[0-9a-f]{64}$/i.test(digest)) throw new TypeError("Provided SHA-256 wasn't a valid hex string");
}

async function assertR2Checksum(bytes: Uint8Array, expected: string | Uint8Array): Promise<void> {
  const actual = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))));
  if (actual === (typeof expected === "string" ? expected.toLowerCase() : bytesToHex(expected))) return;
  const message = "put: The SHA-256 checksum you specified did not match what we received. (10037)";
  throw Object.assign(new Error(message), { name: "R2Error", code: 10037 });
}

function toR2Object(key: string, entry: StoredR2Entry): R2ObjectLike {
  return {
    key,
    size: entry.bytes.byteLength,
    etag: entry.etag,
    httpEtag: `"${entry.etag}"`,
    uploaded: entry.uploaded,
    httpMetadata: { ...entry.httpMetadata },
    customMetadata: { ...entry.customMetadata },
  };
}

interface R2GetLike {
  range?: { offset?: number; length?: number; suffix?: number };
}

const R2_INVALID_RANGE = "get: The requested range is not satisfiable (10039)";

function assertR2RangeMember(prefix: string, name: string, value: number | undefined): void {
  if (value === undefined) return;
  if (!(value >= 0)) throw new RangeError(`${prefix} (${Number.isNaN(value) ? "nan" : value}) must be greater than or equal to 0.`);
  // R2 takes an infinite member: an offset counts as none, a length or a suffix as the whole of what is there.
  if (value !== Number.POSITIVE_INFINITY && !Number.isInteger(value)) {
    throw new RangeError(`Invalid range. ${name} (${value}) must be an integer, not floating point.`);
  }
}

function assertR2Range({ offset, length, suffix }: NonNullable<R2GetLike["range"]>): void {
  if (suffix !== undefined && offset !== undefined) throw new TypeError("Suffix is incompatible with offset.");
  if (suffix !== undefined && length !== undefined) throw new TypeError("Suffix is incompatible with length.");
  assertR2RangeMember("Invalid range. Starting offset", "Starting offset", offset);
  assertR2RangeMember("Invalid range. Length", "Length", length);
  assertR2RangeMember("Invalid suffix. Suffix", "Suffix", suffix);
}

function resolveRange(size: number, range?: R2GetLike["range"]): { start: number; end: number } {
  if (!range) return { start: 0, end: size };
  const start = range.suffix !== undefined ? Math.max(0, size - range.suffix) : range.offset === Number.POSITIVE_INFINITY ? 0 : (range.offset ?? 0);
  const end = Math.min(start + (range.length ?? size), size);
  // R2 clamps an overrun and refuses a range that selects no byte. Local workerd answers `Unspecified error (0)` for some of those.
  if (start >= end) throw new Error(R2_INVALID_RANGE);
  return { start, end };
}

function assertR2Key(operation: string, key: string): void {
  if (utf8Encode(key).byteLength > R2_KEY_BYTES_MAX) throw new Error(`${operation}: The specified object name is not valid. (10020)`);
}

function assertR2Value(value: unknown): void {
  if (value === null || value === undefined || typeof value === "string") return;
  if (value instanceof ReadableStream || value instanceof ArrayBuffer || ArrayBuffer.isView(value) || value instanceof Blob) return;
  throw new TypeError(
    "Failed to execute 'put' on 'R2Bucket': parameter 2 is not of type 'JsReadableStream or ArrayBuffer or ArrayBufferView or string or Blob'.",
  );
}

function assertR2Metadata(metadata: Record<string, string> = {}): void {
  // R2 stores a string of Latin-1 characters at one byte each and any other string at two.
  const stored = (text: string): number => (/[\u0100-\uffff]/.test(text) ? text.length * 2 : text.length);
  const bytes = Object.entries(metadata).reduce((total, [name, value]) => total + stored(name) + stored(String(value)), 0);
  if (bytes > R2_METADATA_BYTES_MAX) throw new Error("put: Your metadata headers exceed the maximum allowed metadata size. (10012)");
}

/** Functional in-memory `R2BucketLike` fake supporting `put`/`get`/`head`/`delete`/`list` with ranged reads and cursor pagination, refusing what R2 refuses. @public */
export function createFakeR2(seed?: Record<string, string>, { streamsHaveKnownLength = false }: FakeR2Options = {}): R2BucketLike {
  const data = new Map<string, StoredR2Entry>(
    Object.entries(seed ?? {}).map(([k, v]) => {
      const bytes = utf8Encode(v);
      return [k, { bytes, etag: hashBytes(bytes), uploaded: new Date() }];
    }),
  );

  const impl = {
    put: async (
      key: string,
      value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
      options?: R2PutLike,
    ): Promise<R2ObjectLike> => {
      assertR2Value(value);
      if (options?.sha256 !== undefined) assertR2DigestShape(options.sha256);
      if (value instanceof ReadableStream && !streamsHaveKnownLength) {
        throw new TypeError("Provided readable stream must have a known length (request/response body or readable half of FixedLengthStream)");
      }
      assertR2Key("put", key);
      assertR2Metadata(options?.customMetadata);
      const [httpMetadata, customMetadata] = [{ ...options?.httpMetadata }, { ...options?.customMetadata }];
      const bytes = await toBytes(value);
      if (options?.sha256 !== undefined) await assertR2Checksum(bytes, options.sha256);
      const entry: StoredR2Entry = { bytes, etag: hashBytes(bytes), uploaded: new Date(), httpMetadata, customMetadata };
      data.set(key, entry);
      return toR2Object(key, entry);
    },
    get: async (key: string, options?: R2GetLike): Promise<R2ObjectBodyLike | null> => {
      if (options?.range) assertR2Range(options.range);
      assertR2Key("get", key);
      const entry = data.get(key);
      if (!entry) return null;
      const { start, end } = resolveRange(entry.bytes.byteLength, options?.range);
      // A `Response` already marks its body used on a read or a cancel, and not when `body` is only looked at.
      const held = new Response(entry.bytes.slice(start, end));
      const read = async (): Promise<ArrayBuffer> => {
        if (held.bodyUsed) {
          throw new TypeError("Body has already been used. It can only be used once. Use tee() first if you need to read it twice.");
        }
        if (held.body?.locked) throw new TypeError("This ReadableStream is currently locked to a reader.");
        return held.arrayBuffer();
      };
      return {
        // R2 reports `size` as the whole object even for a ranged read, and `serveObject`
        // builds the `Content-Range` total from it.
        ...toR2Object(key, entry),
        get body(): ReadableStream {
          return held.body as ReadableStream;
        },
        get bodyUsed(): boolean {
          return held.bodyUsed;
        },
        arrayBuffer: read,
        text: async (): Promise<string> => utf8Decode(new Uint8Array(await read())),
        blob: async (): Promise<Blob> => new Blob([await read()]),
      };
    },
    head: async (key: string): Promise<R2ObjectLike | null> => {
      assertR2Key("head", key);
      const entry = data.get(key);
      return entry ? toR2Object(key, entry) : null;
    },
    delete: async (keys: string | string[]): Promise<void> => {
      const named = Array.isArray(keys) ? keys : [keys];
      if (named.length > R2_DELETE_KEYS_MAX) throw new Error(`delete: ${named.length} keys is over the ${R2_DELETE_KEYS_MAX} one call may name.`);
      for (const k of named) assertR2Key("delete", k);
      for (const k of named) data.delete(k);
    },
    list: async (options?: {
      prefix?: string;
      limit?: number;
      cursor?: string;
      delimiter?: string;
      include?: readonly ("httpMetadata" | "customMetadata")[];
    }): Promise<R2ListLike> => {
      const prefix = options?.prefix ?? "";
      const delimiter = options?.delimiter ?? "";
      assertListLimit("R2", options?.limit, R2_LIST_LIMIT_MAX);

      // A page holds keys and collapsed prefixes in one name order, and ends on the last key it covers.
      const entries: { name: string; isPrefix: boolean; last: string }[] = [];
      for (const key of namesAfter(data.keys(), prefix, options?.cursor)) {
        const at = delimiter === "" ? -1 : key.indexOf(delimiter, prefix.length);
        const name = at === -1 ? key : key.slice(0, at + delimiter.length);
        const previous = entries.at(-1);
        if (at !== -1 && previous?.isPrefix === true && previous.name === name) previous.last = key;
        else entries.push({ name, isPrefix: at !== -1, last: key });
      }
      const page = entries.slice(0, options?.limit ?? R2_LIST_LIMIT_MAX);

      const include = options?.include ?? [];
      const objects = page
        .filter((entry) => !entry.isPrefix)
        .map((entry) => {
          const obj = toR2Object(entry.name, data.get(entry.name) as StoredR2Entry);
          if (!include.includes("httpMetadata")) obj.httpMetadata = {};
          if (!include.includes("customMetadata")) obj.customMetadata = {};
          return obj;
        });
      const delimitedPrefixes = page.filter((entry) => entry.isPrefix).map((entry) => entry.name);

      return {
        objects,
        delimitedPrefixes,
        ...(page.length < entries.length ? { truncated: true, cursor: encodeCursor(page.at(-1)?.last as string) } : { truncated: false }),
      };
    },
  };
  return impl as unknown as R2BucketLike;
}

const D1_WRITE = /^\s*(insert|update|delete|replace)\b/i;

/** Whether `sql` is a statement D1 counts in `meta.changes`. @internal */
export function isD1Write(sql: string): boolean {
  return D1_WRITE.test(sql);
}

interface FakeD1Statement extends D1PreparedStatement {
  readonly sql: string;
  readonly params: unknown[];
}

/** Programmable `D1DatabaseLike` stub whose `query` responder supplies results and whose `calls` array records every bound statement; an empty `batch` is refused, as D1 refuses it. @public */
export function createFakeD1(
  query: (sql: string, params: unknown[]) => unknown[] = () => [],
  options?: FakeD1Options,
): D1DatabaseLike & { calls: { sql: string; params: unknown[] }[]; sessions: string[] } {
  const calls: { sql: string; params: unknown[] }[] = [];
  const sessions: string[] = [];

  function failIfInjected(sql: string, params: unknown[]): void {
    const failure = options?.failOn?.(sql, params);
    if (failure) throw failure;
  }

  function statement(sql: string, params: unknown[]): FakeD1Statement {
    return {
      sql,
      params,
      bind: (...values: unknown[]): D1PreparedStatement => {
        assertD1BindValues(values);
        calls.push({ sql, params: values });
        return statement(sql, values);
      },
      all: async <T = unknown>(): Promise<D1Result<T>> => {
        failIfInjected(sql, params);
        const results = query(sql, params) as T[];
        return { results, success: true, meta: { duration: 0, rows_read: results.length } };
      },
      run: async (): Promise<D1Result<unknown>> => {
        failIfInjected(sql, params);
        const written = options?.rowsWritten?.(sql, params) ?? 0;
        return { results: [], success: true, meta: { rows_written: written, changes: written, last_row_id: 0, duration: 0 } };
      },
    };
  }

  const prepare = (sql: string): D1PreparedStatement => statement(sql, []);
  const batch = async <T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> => {
    // `changes()` reports on the last *write*, so a guard behind a non-write reads straight through
    // it — and with no write behind it at all there is nothing for the guard to fail on.
    let changed: number | undefined;
    if (statements.length === 0) throw new Error(D1_NO_STATEMENT);
    return statements.map((s) => {
      const fs = s as FakeD1Statement;
      failIfInjected(fs.sql, fs.params);
      if (fs.sql === ROWS_WRITTEN_GUARD && changed === 0) throw new Error("D1_ERROR: integer overflow");
      const written = options?.rowsWritten?.(fs.sql, fs.params) ?? 0;
      if (isD1Write(fs.sql)) changed = written;
      return { results: query(fs.sql, fs.params) as T[], success: true, meta: { duration: 0, rows_written: written, changes: written } };
    });
  };

  return {
    calls,
    sessions,
    prepare,
    batch,
    withSession: (constraint: string): D1DatabaseSession => {
      sessions.push(constraint);
      const bookmark = `00000000-${sessions.length.toString(16).padStart(8, "0")}-00000000-${"0".repeat(32)}`;
      return { prepare, batch, getBookmark: () => bookmark };
    },
  };
}
