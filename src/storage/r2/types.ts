import type { AppContext } from "../../context/types";
import type { KeyRingResolver } from "../../crypto/keyring/types";
import type { Result } from "../../result/types";

/** Each field overrides the header stored on the object; an absent one serves the stored value. @public */
export interface ServeOptions {
  cacheControl?: string;
  contentDisposition?: "inline" | "attachment";
}

/** Options for verifySignedObjectUrl: the context a link is bound to. @public */
export interface SignedUrlVerifyOptions {
  /** Binds the link to this name rather than to the URL's path. */
  scope?: string;
}

/** Options for createSignedObjectUrl. @public */
export interface SignedUrlOptions extends SignedUrlVerifyOptions {
  expiresInSeconds?: number;
}

/** Why a signed URL failed verification. @public */
export type SignedUrlFailure = "expired" | "invalid-signature" | "invalid-format" | "unknown-key";

/** Why `createSignedObjectGuard` refused a request: a failed link, or a method other than GET and HEAD. @public */
export type SignedObjectRefusal = SignedUrlFailure | "method-not-allowed";

/** A verified signed URL's object key, or the reason it was refused. @public */
export type SignedUrlVerdict = Result<string, SignedUrlFailure>;

/** Options for the `createSignedObjectGuard` middleware. @public */
export interface SignedObjectLinkOptions<Bindings = Record<string, unknown>> {
  ring: KeyRingResolver<Bindings>;
  /** The scope the route's links were minted under; omitted, each link is bound to its request path. */
  scope?: string;
  /** Answers a refused request; defaults to a bare 403 "Forbidden", or a 405 with `Allow` for a method other than GET and HEAD. */
  onRefuse?: (c: AppContext<Bindings>, reason: SignedObjectRefusal) => Response | Promise<Response>;
}

/** Neutral stored object — metadata only (from put/head). @public */
export interface StoredObject {
  key: string;
  size: number;
  etag: string;
  httpEtag: string;
  contentType?: string;
  contentEncoding?: string;
  contentDisposition?: string;
  contentLanguage?: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
  uploaded: Date;
}

/** Neutral object with body (from get). @public */
export interface ObjectBody extends StoredObject {
  readonly body: ReadableStream;
  readonly bodyUsed: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  blob(): Promise<Blob>;
}

/** One page of `ObjectStore.list`: its objects, and a cursor while `truncated` is true. @public */
export interface ListObjectsResult {
  objects: StoredObject[];
  truncated: boolean;
  cursor?: string;
  delimitedPrefixes?: string[];
}

/** Per-write options for `ObjectStore.put`: the object's HTTP metadata and custom metadata. @public */
export interface StorePutOptions {
  contentType?: string;
  contentEncoding?: string;
  contentDisposition?: string;
  contentLanguage?: string;
  cacheControl?: string;
  metadata?: Record<string, string>;
  sha256?: string | Uint8Array;
}

/** Per-read options for `ObjectStore.get`: a byte range to read. @public */
export interface StoreGetOptions {
  range?: { offset?: number; length?: number; suffix?: number };
}

/** Options for `ObjectStore.list`: a prefix under the store's own, a page size, a resume cursor and a delimiter. @public */
export interface StoreListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
  delimiter?: string;
}

/** Pluggable backend interface — every object-storage adapter implements this. @public */
export interface ObjectStorageBackend {
  readonly name: string;
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null, options?: StorePutOptions): Promise<StoredObject>;
  get(key: string, options?: StoreGetOptions): Promise<ObjectBody | null>;
  head(key: string): Promise<StoredObject | null>;
  delete(key: string | string[]): Promise<void>;
  list(options?: StoreListOptions): Promise<ListObjectsResult>;
}

/** The HTTP metadata an R2 binding stores beside an object. @public */
export interface R2HttpMetadata {
  contentType?: string;
  contentEncoding?: string;
  contentDisposition?: string;
  contentLanguage?: string;
  cacheControl?: string;
}

/** An object's metadata as an R2 binding answers it. @public */
export interface R2Object {
  key: string;
  version: string;
  size: number;
  etag: string;
  httpEtag: string;
  uploaded: Date;
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
}

/** An R2 object with its body, as an R2 binding's `get` answers it. @public */
export interface R2ObjectBody extends R2Object {
  readonly body: ReadableStream;
  readonly bodyUsed: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  blob(): Promise<Blob>;
}

/** The options an R2 binding's `put` takes. @public */
export interface R2PutOptions {
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
  sha256?: string | Uint8Array;
}

/** The options an R2 binding's `get` takes: a byte range to read. @public */
export interface R2GetOptions {
  range?: { offset?: number; length?: number; suffix?: number };
}

/** The options an R2 binding's `list` takes. @public */
export interface R2ListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
  delimiter?: string;
  include?: readonly ("httpMetadata" | "customMetadata")[];
}

/** One page of an R2 binding's `list`. @public */
export interface R2ListResult {
  objects: R2Object[];
  truncated: boolean;
  cursor?: string;
  delimitedPrefixes?: string[];
}

/** Minimal structural R2Bucket — type-only, erases at runtime. @public */
export interface R2Bucket {
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null, options?: R2PutOptions): Promise<R2Object>;
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null>;
  head(key: string): Promise<R2Object | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: R2ListOptions): Promise<R2ListResult>;
}

/** Read surface of an R2 object the adapter consumes. @public */
export interface R2ObjectLike {
  key: string;
  size: number;
  etag: string;
  httpEtag: string;
  uploaded: Date;
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
}

/** Read surface of an R2 object body the adapter consumes. @public */
export interface R2ObjectBodyLike extends R2ObjectLike {
  readonly body: ReadableStream;
  readonly bodyUsed: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  blob(): Promise<Blob>;
}

/** List-result surface the adapter consumes. @public */
export interface R2ListLike {
  objects: R2ObjectLike[];
  truncated: boolean;
  cursor?: string;
  delimitedPrefixes?: string[];
}

/** Put-options surface the adapter constructs. @public */
export interface R2PutLike {
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
  sha256?: string | Uint8Array;
}

/** Structural contract — the consumed surface of an R2 bucket binding. @public */
export interface R2BucketLike {
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob, options?: R2PutLike): Promise<R2ObjectLike>;
  get(key: string, options?: unknown): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: unknown): Promise<R2ListLike>;
}

/** Options for `createObjectStore`: the key prefix that scopes every operation, refused when empty. @public */
export interface ObjectStoreOptions {
  prefix?: string;
}

/** A prefixed view over one object-storage backend where every operation returns a `Result`. @public */
export interface ObjectStore {
  readonly backend: ObjectStorageBackend;
  delete(key: string | string[]): Promise<Result<void>>;
  get(key: string, options?: StoreGetOptions): Promise<Result<ObjectBody | null>>;
  head(key: string): Promise<Result<StoredObject | null>>;
  list(options?: StoreListOptions): Promise<Result<ListObjectsResult>>;
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null, options?: StorePutOptions): Promise<Result<StoredObject>>;
  serveObject(request: Request, key: string, options?: ServeOptions): Promise<Result<Response>>;
}

/** Options for resolving an R2 binding from context. @public */
export interface R2BindingOptions<Bindings = Record<string, unknown>, B extends R2BucketLike = R2Bucket> {
  binding: (c: AppContext<Bindings>) => B | undefined;
  required?: boolean;
  store?: ObjectStoreOptions;
}
