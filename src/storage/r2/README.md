---
title: R2 object store
description: "Store, serve and hand out signed links to objects in an R2 bucket, with every call answering a `Result`."
audience: consumer
---

# `@y-core/forge/storage/r2`

You store files a Worker receives or produces — uploads, reports, images — in an R2 bucket and serve them back without exposing the bucket. The
store validates each key, infers a safe content type, serves an object as a ready `Response`, and answers each call with a `Result`.

```ts
import { createObjectStore, createR2Backend } from "@y-core/forge/storage/r2";
```

---

## Getting started

Validate the binding once at app level and resolve the store in each handler, exactly as for KV
([`src/storage/kv/README.md`][kv-start]):

```ts
import { resolveObjectStore, validateR2Binding } from "@y-core/forge/storage/r2";

app.use("*", validateR2Binding("ASSETS"));

const assets = resolveObjectStore<Bindings>(c, { binding: (c) => c.env.ASSETS, store: { prefix: "uploads" } });
```

To run without the bucket in development, pass `required: false` as [`src/storage/kv/README.md`][kv-dev] shows for KV.

---

## Storing and serving files from R2

`createObjectStore` takes an `ObjectStorageBackend`, not a bucket; `createR2Backend` adapts one. Serving is built in, so a download route is two
calls. A `prefix` scopes every key; omit it for a store over the whole bucket, since an empty one throws rather than silently meaning the same.

```ts
import { createObjectStore, createR2Backend } from "@y-core/forge/storage/r2";

const assets = createObjectStore(createR2Backend(c.env.ASSETS), { prefix: "uploads" });

async function uploadAndServe() {
  const put = await assets.put("avatars/42.png", imageBytes, { contentType: "image/png" });
  if (!put.ok) return new Response("Upload failed", { status: 503 });

  const served = await assets.serveObject(c.request, "avatars/42.png", { cacheControl: "public, max-age=3600" });
  return served.ok ? served.data : new Response("Unavailable", { status: 503 });
}
```

A key that starts with `/` or carries a `.` or `..` segment is rejected, and reaches the caller as `{ ok: false, error }` like any other failure —
so an untrusted key goes to the store, never straight to the backend.

**When `contentType` is omitted, `put` infers it from the key's extension** — **except for the extensions a browser would execute**
(`ACTIVE_CONTENT_EXTENSIONS`), which infer `application/octet-stream` because a key is routinely a filename someone else chose
([`STORAGE_BINDINGS.md`][sb-3b] §3b). Pass an explicit `contentType` for an asset you trust, and it is used unchanged.

**Pass `sha256` to have R2 check the body before it stores it.** Give the digest you expect, as a hex string or as raw bytes; a body that does
not match is refused, nothing is written, and `put` returns `{ ok: false, error }`:

```ts
const put = await assets.put("reports/q3.pdf", pdfBytes, { contentType: "application/pdf", sha256: expectedDigestHex });
```

This covers a single `put` only. R2's multipart upload accepts no checksum for a part, and a completed multipart object carries no SHA-256.

**A stored active type is neutralized on the way out too.** `serveObject` serves any object whose stored `Content-Type` is active as
`Content-Disposition: attachment` under `Content-Security-Policy: sandbox`, unless you passed a `contentDisposition` of your own — so an app that
deliberately stored `image/svg+xml` still cannot have it rendered as a document on its own origin by a direct navigation. A stored JavaScript
type is sent as `application/octet-stream`, so no `<script src>` on the origin can run an upload. The rest of that posture,
and the statuses and headers `serveObject` produces, are [`STORAGE_BINDINGS.md`][sb-3b] §3b's.

The free `serveObject(backend, request, key, options?)` is the same machinery without the `Result` wrapper — a bare `Response`:

```ts
import { createR2Backend, serveObject } from "@y-core/forge/storage/r2";

const download = () => serveObject(createR2Backend(c.env.ASSETS), c.request, key, { contentDisposition: "attachment" });
```

---

## Reading, listing and deleting objects

`get` answers the object with its body, `head` answers its metadata alone, and each answers `null` for a key that holds nothing. `list` takes a
`prefix` relative to the store's own and strips the store's prefix from every key it returns. `delete` takes one key or an array of keys.

```ts
import { createObjectStore, createR2Backend } from "@y-core/forge/storage/r2";

const assets = createObjectStore(createR2Backend(c.env.ASSETS), { prefix: "uploads" });

const avatar = await assets.get("avatars/42.png"); // ObjectBody | null
if (avatar.ok && avatar.data) console.log(await avatar.data.text());

const meta = await assets.head("avatars/42.png"); // StoredObject | null, no body
const page = await assets.list({ prefix: "avatars/", limit: 100 }); // { objects, truncated, cursor? }
if (page.ok) await assets.delete(page.data.objects.map((object) => object.key));
```

The keys `list` returns are the keys you wrote, so they go straight back into `get` or `delete`. Every key passes the same check as `put`.

---

## Handing out a temporary download link

A signed URL delegates GET access to one object for a fixed window without exposing the bucket. The ring's keys are the `APP_KEY` root's,
read through `secret("APP_KEY")` in a config store, which refuses a missing or malformed key when it resolves
([`src/config/README.md`][config-secrets]).

```ts
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createSignedObjectUrl, MAX_SIGNED_URL_LIFETIME, createR2Backend, serveObject, verifySignedObjectUrl } from "@y-core/forge/storage/r2";
import { v } from "@y-core/forge/validation";

const { secret } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [MAX_SIGNED_URL_LIFETIME * 1000] }, { kind: "at-rest" }] },
});
const appKey = secret("APP_KEY");
const appKeys = createConfig({ appKey }, v.object({ appKey: appKey.schema }));

const ring = await importKeyRing(appKeys.get(c.env).appKey); // a secret binding — never a literal

const url = await createSignedObjectUrl(ring, new URL("/download", c.request.url).href, "avatars/42.png", { expiresInSeconds: 600 });

// On the receiving route:
async function receive() {
  const verdict = await verifySignedObjectUrl(ring, c.request.url);
  if (!verdict.ok) return new Response("Forbidden", { status: 403 }); // log verdict.error; do not echo it
  return serveObject(createR2Backend(c.env.ASSETS), c.request, verdict.data, { cacheControl: "private, no-store" });
}
```

**A link is bound to the path of the URL it was minted on**, so mint it on the URL of the route that verifies it: a link minted for one route is
refused as `"invalid-signature"` by another route sharing the ring. To accept one link on several paths, pass the same `scope` string to
`createSignedObjectUrl`, `verifySignedObjectUrl` and `createSignedObjectGuard`, and the link is bound to that name instead of its path. An empty
`scope` throws.

`expiresInSeconds` takes its default from [`signing.ts`](signing.ts) and shall be a whole number of seconds from 1 up to
`MAX_SIGNED_URL_LIFETIME`, or signing throws. The refusal reasons, what the HMAC covers, the order the checks run in, and why the reason belongs in
your logs rather than in the response are [`STORAGE_BINDINGS.md`][sb-3c] §3c's.

To guard a whole download route, mount `createSignedObjectGuard` in front of it. It verifies the request URL, refuses a bad link with a bare 403 and
logs the reason, and hands the handler the verified key through `signedObjectKey`. Pass `onRefuse` to answer a refusal another way.

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createR2Backend, serveObject, signedObjectKey, createSignedObjectGuard } from "@y-core/forge/storage/r2";

app.use("/download/*", createSignedObjectGuard<Bindings>({ ring: (env) => importKeyRing(appKeys.get(env).appKey) }));
// In the handler:
const download = () => serveObject(createR2Backend(c.env.ASSETS), c.request, signedObjectKey.get(c), { cacheControl: "private, no-store" });
```

**Signed URLs sign under the `APP_KEY` ring** ([`STORAGE_BINDINGS.md`][sb-3c] §3c), which CSRF shares; the `signed-url` subkey keeps a CSRF
signature from verifying as a URL, and both functions throw on the auth key ring.

---

## Rotating the signed-URL secret

A rotation writes a fresh key into the root's inactive slot and flips `APP_KEY_ACTIVE`; the steps are
[`src/crypto/keyring/README.md`][keyring-rotate]'s. Links minted after the deploy carry the new key's id, and links already handed out keep
verifying against the old key in the other slot.

**Rotate again only once `MAX_SIGNED_URL_LIFETIME` has passed since the deploy.** No link outlives that, so nothing still valid depends on the old
key, and the `ttl` guard in the declaration above lists it. Overwrite the old key sooner and every unexpired link it signed answers
`"unknown-key"`.

**A leaked key is retired at once: rotate twice without the wait**, so that it leaves both slots. Every link it signed dies with it — that is the
point, and the price. Re-issue the links you still need under the new key. The retention rule is [`STORAGE_BINDINGS.md`][sb-3c] §3c's.

---

## Testing against a fake bucket

`createFakeR2` from `@y-core/forge/testing` stands in for the bucket the way `createFakeKV` stands in for a namespace
([`src/storage/kv/README.md`][kv-test]):

```ts
import { createObjectStore, createR2Backend } from "@y-core/forge/storage/r2";
import { createFakeR2 } from "@y-core/forge/testing";

const store = createObjectStore(createR2Backend(createFakeR2({ "uploads/a.txt": "hello" })));
```

Seed it with the full stored key: a store with `prefix: "uploads"` keeps `a.txt` at `uploads/a.txt`.

---

## See also

- [`docs/STORAGE_BINDINGS.md`][sb] §3 — the rulings on the object store: serving, active content types and signed URLs
- [`src/crypto/keyring/README.md`][keyring-readme] — the key ring a signed URL signs under
- [`src/storage/README.md`][storage-readme] — the D1, KV and backup clients beside this one

[config-secrets]: ../../config/README.md#declaring-your-secrets
[keyring-readme]: ../../crypto/keyring/README.md
[keyring-rotate]: ../../crypto/keyring/README.md#rotating-the-roots-keys
[kv-dev]: ../kv/README.md#running-without-a-binding-in-development
[kv-start]: ../kv/README.md#getting-started
[kv-test]: ../kv/README.md#testing-against-a-fake-namespace
[sb]: ../../../docs/STORAGE_BINDINGS.md
[sb-3b]: ../../../docs/STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend
[sb-3c]: ../../../docs/STORAGE_BINDINGS.md#3c-signed-urls-for-secure-object-access
[storage-readme]: ../README.md
