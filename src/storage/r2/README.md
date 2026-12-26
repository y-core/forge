---
title: R2 object store
description: "Store, serve and hand out signed links to objects in an R2 bucket, with every call answering a `Result`."
audience: consumer
---

# `@y-core/forge/storage/r2`

Use this subpath to store files in an R2 bucket, serve them as a `Response`, and hand out signed download links, with each call answering a
`Result`.

```ts
import { createObjectStore, createR2Backend } from "@y-core/forge/storage/r2";
```

## Getting started

Validate the binding at app level and resolve the store in each handler, as for KV ([`src/storage/kv/README.md`](../kv/README.md#getting-started)):

```ts
import { resolveObjectStore, validateR2Binding } from "@y-core/forge/storage/r2";

app.use("*", validateR2Binding("ASSETS"));

const assets = resolveObjectStore<Bindings>(c, { binding: (c) => c.env.ASSETS, store: { prefix: "uploads" } });
```

To run without the bucket in development, pass `required: false`
([`src/storage/kv/README.md`](../kv/README.md#running-without-a-binding-in-development)).

## Storing and serving files from R2

`createObjectStore` takes an `ObjectStorageBackend`; `createR2Backend` adapts a bucket. Omit `prefix` for a store over the whole bucket.

```ts
import { createObjectStore, createR2Backend } from "@y-core/forge/storage/r2";

const assets = createObjectStore(createR2Backend(c.env.ASSETS), { prefix: "uploads" });

async function uploadAndServe() {
  const put = await assets.put("avatars/42.png", imageBytes, { contentType: "image/png", sha256: expectedDigestHex }); // sha256 optional
  if (!put.ok) return new Response("Upload failed", { status: 503 });

  const served = await assets.serveObject(c.request, "avatars/42.png", { cacheControl: "public, max-age=3600" });
  return served.ok ? served.data : new Response("Unavailable", { status: 503 });
}
```

- Pass an untrusted key to the store, never straight to the backend: the store refuses a leading `/` and `.` or `..` segments.
- Without `contentType`, `put` infers it from the extension, except that an extension a browser would execute (`ACTIVE_CONTENT_EXTENSIONS`) stores
  `application/octet-stream`. Pass `contentType` for an asset you trust.
- `sha256` makes R2 refuse a body that does not match. It covers a single `put`, not a multipart upload.
- `serveObject` serves a stored active type as a sandboxed attachment
  ([`STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend) §3b).

The free `serveObject(backend, request, key, options?)` answers a bare `Response` from a backend, without a store.

## Reading, listing and deleting objects

`get` and `head` answer `null` for a key that holds no object. `list` takes a prefix relative to the store's, and returns keys you can pass straight
back.

```ts
const avatar = await assets.get("avatars/42.png"); // ObjectBody | null
if (avatar.ok && avatar.data) console.log(await avatar.data.text());

const meta = await assets.head("avatars/42.png"); // StoredObject | null, no body
const page = await assets.list({ prefix: "avatars/", limit: 100 }); // { objects, truncated, cursor? }
if (page.ok) await assets.delete(page.data.objects.map((object) => object.key));
```

`delete` takes any number of keys and sends them to R2 1,000 at a time. If it answers an error, some keys may be gone already; call it again with
the same keys.

## Handing out a temporary download link

A signed URL grants GET access to one object for a fixed window. It signs under the `APP_KEY` ring; list `MAX_SIGNED_URL_LIFETIME * 1000` in the
root's `ttl` guard ([`src/config/README.md`](../../config/README.md#declaring-your-secrets)):

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createR2Backend, createSignedObjectUrl, serveObject, verifySignedObjectUrl } from "@y-core/forge/storage/r2";

const ring = await importKeyRing(appKeys.get(c.env).appKey);

const url = await createSignedObjectUrl(ring, new URL("/download", c.request.url).href, "avatars/42.png", { expiresInSeconds: 600 });

// On the receiving route:
async function receive() {
  const verdict = await verifySignedObjectUrl(ring, c.request.url);
  if (!verdict.ok) return new Response("Forbidden", { status: 403 }); // log verdict.error; do not echo it
  return serveObject(createR2Backend(c.env.ASSETS), c.request, verdict.data, { cacheControl: "private, no-store" });
}
```

Mint the link on the URL of the route that verifies it: a link is bound to that path. To accept one link on several paths, pass the same `scope` to
`createSignedObjectUrl`, `verifySignedObjectUrl` and `createSignedObjectGuard`. `expiresInSeconds` is a whole number up to
`MAX_SIGNED_URL_LIFETIME`. What the HMAC covers is
[`STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#3c-signed-urls-for-secure-object-access) §3c's.

To guard a whole download route, mount `createSignedObjectGuard`. It admits GET and HEAD only, so any other method gets a 405. It refuses a bad link
with a bare 403, logs the reason, and hands the handler the key through `signedObjectKey`. Pass `onRefuse` to answer another way.

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createR2Backend, serveObject, signedObjectKey, createSignedObjectGuard } from "@y-core/forge/storage/r2";

app.use("/download/*", createSignedObjectGuard<Bindings>({ ring: (env) => importKeyRing(appKeys.get(env).appKey) }));
// In the handler:
const download = () => serveObject(createR2Backend(c.env.ASSETS), c.request, signedObjectKey.get(c), { cacheControl: "private, no-store" });
```

## Rotating the signed-URL secret

Rotate the `APP_KEY` root as [`src/crypto/keyring/README.md`](../../crypto/keyring/README.md#rotating-the-roots-keys) shows. Links already handed
out keep verifying against the old key in the other slot. After a leak, rotate twice without the wait, so the key leaves both slots, and re-issue
the links you still need.

## Gotchas

- In a test, `createFakeR2` from `@y-core/forge/testing` stands in for the bucket. Seed it under the full stored key, prefix included
  ([`src/testing/README.md`](../../testing/README.md#standing-in-for-a-workers-binding)).

## See also

- [`docs/STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#3-storager2--object-store) §3 — serving, active content types and signed URLs
