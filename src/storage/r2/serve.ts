import { ContentRange, ContentType, IfMatch, IfNoneMatch, IfRange, Range } from "../../http/headers";
import { isMediaTypeToken, mediaTypeEssence } from "../../http/media-type";
import { markEncodedBody } from "../../http/rebuild";
import { CONTENT_TYPE_DEFAULT, isActiveContentType, isJavaScriptEssence } from "./content-type";
import { UnsatisfiableRangeError } from "./errors";
import type { ObjectBody, ObjectStorageBackend, ServeOptions, StoreGetOptions, StoredObject } from "./types";

type ByteRange = { start?: number; end?: number };

const CONDITIONAL_HEADERS = ["If-Match", "If-Unmodified-Since", "If-None-Match", "If-Modified-Since"] as const;

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

function toAsciiFallbackFilename(filename: string): string {
  const approximated = filename
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7e]+/g, "_")
    .replace(/(["\\])/g, "\\$1");
  return approximated === "" ? "download" : approximated;
}

function deriveFilename(key: string): string {
  return key.split("/").pop() ?? key;
}

function formatContentDisposition(type: "inline" | "attachment", filename: string): string {
  // encodeURIComponent leaves a few non-attr-chars unescaped; encode them too for a strict ext-value.
  const encoded = encodeURIComponent(filename).replace(/['()*!]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${toAsciiFallbackFilename(filename)}"; filename*=UTF-8''${encoded}`;
}

function resolveServedContentType(stored: string | undefined): string {
  if (stored === undefined) return CONTENT_TYPE_DEFAULT;
  const essence = mediaTypeEssence(stored);
  if (essence === null || isJavaScriptEssence(essence)) return CONTENT_TYPE_DEFAULT;
  const charset = ContentType.from(stored).charset;
  return charset !== undefined && isMediaTypeToken(charset) ? `${essence}; charset=${charset}` : essence;
}

function setStored(h: Headers, name: string, value: string | undefined): void {
  // A stored value carrying a non-Latin-1 byte throws from `Headers.set`, so it is dropped rather than turned into a 500.
  if (value && PRINTABLE_ASCII.test(value)) h.set(name, value);
}

function setCacheControl(h: Headers, obj: StoredObject, opts: ServeOptions | undefined): void {
  if (opts?.cacheControl) h.set("Cache-Control", opts.cacheControl);
  else setStored(h, "Cache-Control", obj.cacheControl);
}

function buildHeaders(obj: StoredObject, opts?: ServeOptions): Headers {
  const h = new Headers();
  h.set("Content-Type", resolveServedContentType(obj.contentType));
  setStored(h, "Content-Encoding", obj.contentEncoding);
  setStored(h, "Content-Language", obj.contentLanguage);
  h.set("ETag", obj.httpEtag);
  h.set("Last-Modified", obj.uploaded.toUTCString());
  h.set("Accept-Ranges", "bytes");
  const active = obj.contentType !== undefined && isActiveContentType(obj.contentType);
  if (active) h.set("Content-Security-Policy", "sandbox");
  setCacheControl(h, obj, opts);
  if (opts?.contentDisposition) {
    h.set("Content-Disposition", formatContentDisposition(opts.contentDisposition, deriveFilename(obj.key)));
  } else if (active) {
    h.set("Content-Disposition", formatContentDisposition("attachment", deriveFilename(obj.key)));
  } else {
    setStored(h, "Content-Disposition", obj.contentDisposition);
  }
  return h;
}

function toSeconds(time: Date | number): number {
  return Math.floor((time instanceof Date ? time.getTime() : time) / 1000);
}

function parseHttpDate(header: string | null): number | undefined {
  if (header === null) return undefined;
  const parsed = Date.parse(header);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function buildValidatorHeaders(meta: StoredObject): Headers {
  return new Headers({ ETag: meta.httpEtag, "Last-Modified": meta.uploaded.toUTCString() });
}

function buildNotModifiedHeaders(meta: StoredObject, opts: ServeOptions | undefined): Headers {
  const h = buildValidatorHeaders(meta);
  setCacheControl(h, meta, opts);
  return h;
}

function answerPrecondition(headers: Headers, meta: StoredObject, opts: ServeOptions | undefined): Response | undefined {
  const ifMatch = headers.get("If-Match");
  if (ifMatch !== null && !IfMatch.from(ifMatch).matches(meta.httpEtag)) {
    return new Response("Precondition Failed", { status: 412, headers: buildValidatorHeaders(meta) });
  }
  const ifUnmodifiedSince = ifMatch === null ? parseHttpDate(headers.get("If-Unmodified-Since")) : undefined;
  if (ifUnmodifiedSince !== undefined && toSeconds(meta.uploaded) > toSeconds(ifUnmodifiedSince)) {
    return new Response("Precondition Failed", { status: 412, headers: buildValidatorHeaders(meta) });
  }
  const ifNoneMatch = IfNoneMatch.from(headers.get("If-None-Match"));
  const ifModifiedSince = ifNoneMatch.tags.length === 0 ? parseHttpDate(headers.get("If-Modified-Since")) : undefined;
  const notModified =
    ifNoneMatch.matches(meta.httpEtag) || (ifModifiedSince !== undefined && toSeconds(meta.uploaded) <= toSeconds(ifModifiedSince));
  return notModified ? new Response(null, { status: 304, headers: buildNotModifiedHeaders(meta, opts) }) : undefined;
}

function parseRequestedByteRange(headers: Headers, meta: StoredObject | null): ByteRange | undefined {
  const range = Range.from(headers.get("Range"));
  if (range.unit.toLowerCase() !== "bytes" || range.ranges.length !== 1) return undefined;
  if (meta !== null && !IfRange.from(headers.get("If-Range")).matches({ etag: meta.httpEtag, lastModified: meta.uploaded })) return undefined;
  return range.ranges[0];
}

function toStoreRange({ start, end }: ByteRange): NonNullable<StoreGetOptions["range"]> {
  if (start === undefined) return { suffix: end ?? 0 };
  if (end === undefined) return { offset: start };
  return { offset: start, length: Math.min(end - start + 1, Number.MAX_SAFE_INTEGER) };
}

function answerUnsatisfiableRange(size: number | undefined): Response {
  // RFC 9110 §14.4: an unsatisfied range names the complete length, so an unknown one sends no Content-Range rather than `bytes */*`.
  const headers: Record<string, string> = size === undefined ? {} : { "Content-Range": ContentRange.from({ unit: "bytes", size }).toString() };
  return new Response("Range Not Satisfiable", { status: 416, headers });
}

function answerBody(obj: ObjectBody, status: number, headers: Headers): Response {
  if (!obj.contentEncoding) return new Response(obj.body, { status, headers });
  // workerd compresses a body to the `Content-Encoding` it carries unless told the bytes already are, which a stored encoding says they are.
  return markEncodedBody(new Response(obj.body, { status, headers, encodeBody: "manual" } as ResponseInit));
}

function answerVersionChanged(): Response {
  return new Response("Service Unavailable", { status: 503, headers: { "Retry-After": "1" } });
}

const changedMarker = Symbol("changed");

async function serveRead(
  backend: ObjectStorageBackend,
  request: Request,
  key: string,
  options?: ServeOptions,
): Promise<Response | typeof changedMarker> {
  const requestHeaders = request.headers;
  // RFC 9110 §14.2 defines Range for GET alone; any other method, HEAD included, ignores it.
  const honorsRange = request.method === "GET";
  const needsValidators =
    CONDITIONAL_HEADERS.some((name) => requestHeaders.has(name)) || (honorsRange && requestHeaders.has("If-Range") && requestHeaders.has("Range"));

  let meta: StoredObject | null = null;
  if (needsValidators) {
    meta = await backend.head(key);
    if (!meta) return new Response(null, { status: 404 });
    const refusal = answerPrecondition(requestHeaders, meta, options);
    if (refusal) return refusal;
  }

  if (request.method === "HEAD") {
    const stored = meta ?? (await backend.head(key));
    if (!stored) return new Response(null, { status: 404 });
    const headers = buildHeaders(stored, options);
    headers.set("Content-Length", String(stored.size));
    return new Response(null, { status: 200, headers });
  }

  const byteRange = honorsRange ? parseRequestedByteRange(requestHeaders, meta) : undefined;
  const range = byteRange && new Range({ unit: "bytes", ranges: [byteRange] });
  if (range && !range.canSatisfy(meta?.size ?? Number.MAX_SAFE_INTEGER)) return answerUnsatisfiableRange(meta?.size);

  let obj: ObjectBody | null;
  try {
    obj = await backend.get(key, byteRange ? { range: toStoreRange(byteRange) } : undefined);
  } catch (thrown) {
    if (!(thrown instanceof UnsatisfiableRangeError)) throw thrown;
    return answerUnsatisfiableRange((meta ?? (await backend.head(key)))?.size);
  }
  if (!obj) return new Response(null, { status: 404 });
  if (meta !== null && obj.httpEtag !== meta.httpEtag) {
    await obj.body?.cancel();
    return changedMarker;
  }

  const headers = buildHeaders(obj, options);

  if (range) {
    if (!range.canSatisfy(obj.size)) {
      await obj.body?.cancel();
      return answerUnsatisfiableRange(obj.size);
    }
    const [served] = range.normalize(obj.size);
    if (served) {
      headers.set("Content-Range", ContentRange.from({ unit: "bytes", start: served.start, end: served.end, size: obj.size }).toString());
      headers.set("Content-Length", String(served.end - served.start + 1));
      return answerBody(obj, 206, headers);
    }
  }

  headers.set("Content-Length", String(obj.size));
  return answerBody(obj, 200, headers);
}

const SERVE_READS = 2;

async function serveOneVersion(backend: ObjectStorageBackend, request: Request, key: string, options?: ServeOptions): Promise<Response> {
  for (let read = 1; read <= SERVE_READS; read++) {
    const served = await serveRead(backend, request, key, options);
    if (served !== changedMarker) return served;
  }
  return answerVersionChanged();
}

/** Serves an object from a storage backend, honoring RFC 9110 preconditions and a single byte `Range`. @public */
export async function serveObject(backend: ObjectStorageBackend, request: Request, key: string, options?: ServeOptions): Promise<Response> {
  const res = await serveOneVersion(backend, request, key, options);
  res.headers.set("X-Content-Type-Options", "nosniff");
  return res;
}
