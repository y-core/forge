import { isUnsatisfiableRange, UnsatisfiableRangeError } from "./errors";
import type {
  ListObjectsResult,
  ObjectBody,
  ObjectStorageBackend,
  R2BucketLike,
  R2ObjectBodyLike,
  R2ObjectLike,
  StoredObject,
  StorePutOptions,
} from "./types";

const R2_DELETE_KEYS_MAX = 1000;

function toStoredObject(obj: R2ObjectLike): StoredObject {
  return {
    key: obj.key,
    size: obj.size,
    etag: obj.etag,
    httpEtag: obj.httpEtag,
    uploaded: obj.uploaded,
    ...(obj.httpMetadata?.contentType ? { contentType: obj.httpMetadata.contentType } : {}),
    ...(obj.httpMetadata?.contentEncoding ? { contentEncoding: obj.httpMetadata.contentEncoding } : {}),
    ...(obj.httpMetadata?.contentDisposition ? { contentDisposition: obj.httpMetadata.contentDisposition } : {}),
    ...(obj.httpMetadata?.contentLanguage ? { contentLanguage: obj.httpMetadata.contentLanguage } : {}),
    ...(obj.httpMetadata?.cacheControl ? { cacheControl: obj.httpMetadata.cacheControl } : {}),
    ...(obj.customMetadata ? { metadata: obj.customMetadata } : {}),
  };
}

function toObjectBody(obj: R2ObjectBodyLike): ObjectBody {
  return {
    ...toStoredObject(obj),
    get body() {
      return obj.body;
    },
    get bodyUsed() {
      return obj.bodyUsed;
    },
    arrayBuffer: () => obj.arrayBuffer(),
    text: () => obj.text(),
    blob: () => obj.blob(),
  };
}

/** Creates an ObjectStorageBackend backed by a Cloudflare R2 bucket. @public */
export function createR2Backend(bucket: R2BucketLike): ObjectStorageBackend {
  return {
    name: "r2",

    async put(key, value, options?: StorePutOptions): Promise<StoredObject> {
      const obj = await bucket.put(key, value, {
        httpMetadata: {
          ...(options?.contentType ? { contentType: options.contentType } : {}),
          ...(options?.contentEncoding ? { contentEncoding: options.contentEncoding } : {}),
          ...(options?.contentDisposition ? { contentDisposition: options.contentDisposition } : {}),
          ...(options?.contentLanguage ? { contentLanguage: options.contentLanguage } : {}),
          ...(options?.cacheControl ? { cacheControl: options.cacheControl } : {}),
        },
        ...(options?.metadata ? { customMetadata: options.metadata } : {}),
        ...(options?.sha256 !== undefined ? { sha256: options.sha256 } : {}),
      });
      return toStoredObject(obj);
    },

    async get(key, options?): Promise<ObjectBody | null> {
      let obj: R2ObjectBodyLike | null;
      try {
        obj = await bucket.get(key, options);
      } catch (thrown) {
        if (isUnsatisfiableRange(thrown)) throw new UnsatisfiableRangeError(key, { cause: thrown });
        throw thrown;
      }
      return obj ? toObjectBody(obj) : null;
    },

    async head(key): Promise<StoredObject | null> {
      const obj = await bucket.head(key);
      return obj ? toStoredObject(obj) : null;
    },

    async delete(key): Promise<void> {
      if (!Array.isArray(key) || key.length <= R2_DELETE_KEYS_MAX) return bucket.delete(key);
      // One batch at a time, so a failure leaves only whole batches deleted and the same call can be made again.
      for (let start = 0; start < key.length; start += R2_DELETE_KEYS_MAX) {
        await bucket.delete(key.slice(start, start + R2_DELETE_KEYS_MAX));
      }
    },

    async list(options?): Promise<ListObjectsResult> {
      // Without `include`, R2 returns a list lossier than a `head` of the same key under the
      // default `r2_list_honor_include` flag — the metadata is simply absent.
      const res = await bucket.list({ ...options, include: ["httpMetadata", "customMetadata"] });
      return {
        objects: res.objects.map(toStoredObject),
        truncated: res.truncated,
        ...(res.cursor !== undefined ? { cursor: res.cursor } : {}),
        ...(res.delimitedPrefixes !== undefined ? { delimitedPrefixes: res.delimitedPrefixes } : {}),
      };
    },
  };
}
