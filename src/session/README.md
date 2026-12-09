---
title: Sessions and Cookies
description: "Forge's own cookie implementation and session lifecycle middleware over a curated re-export of the `@remix-run/session` surface."
audience: consumer
---

# `@y-core/forge/session`

When your app remembers something between requests, signed in or not, you need a signed cookie, a store behind it, and a `Set-Cookie` that is
not sent on every response, so the edge can still cache. This namespace gives you forge's hardened cookies and a middleware that reads the
session in and saves it out, writing a cookie only when it has to.

```ts
import { createAnonymousSession, createSignedCookie, sessionCtx, createSessionMiddleware } from "@y-core/forge/session";
```

The session symbols are a curated re-export of `@remix-run/session`; the cookies and the middleware are forge's own. For exhaustive upstream session
behavior, consult the `@remix-run/session` documentation.

---

## Getting started

Register `createAnonymousSession` once at app level. It builds the hardened cookie and the storage from `env` and joins them, so the same mount
serves a visitor who never signs in and one who does.

```ts
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT, createAnonymousSession } from "@y-core/forge/session";
import { v } from "@y-core/forge/validation";

const { secret } = defineSecrets({
  APP_KEY: {
    kind: "root",
    domain: "app",
    guards: [{ kind: "ttl", ttlMs: [ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT * 1000] }, { kind: "at-rest" }],
  },
});
const appKey = secret("APP_KEY");
const appKeys = createConfig({ appKey }, v.object({ appKey: appKey.schema }));

app.use(
  "*",
  createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey), // a weak secret throws
    storage: "cookie",
  }),
);
```

The session signs under the `APP_KEY` root, whose slots `APP_KEY_A` and `APP_KEY_B` each hold a key that `openssl rand -hex 32` generates
([`src/crypto/keyring/README.md`][keyring-readme]). `importKeyRing` throws on a key that fails [`SECURITY_HARDENING.md`][sh-8] §8.

**Mount `createAnonymousSession`, not `createSessionMiddleware`, on a Worker** ([`AUTH_MOUNTING.md`][am-1] §1 gives the reason).

Inside a handler, read the session through its typed accessor. Any mutation marks it dirty, which is what triggers a `Set-Cookie` after the handler
returns.

```ts
import { sessionCtx } from "@y-core/forge/session";

const session = sessionCtx.get(c); // throws if no session middleware ran

session.set("userId", user.id); // dirty → Set-Cookie written after the handler
session.get("userId");
session.unset("cart");
session.destroy(); // clears the session and queues cookie removal
```

`sessionCtx.getOptional(c)` returns `Session | undefined` where the middleware may not have run. Register the session middleware before any
handler that calls `sessionCtx.get`.

**The chain's `session` slot takes only what `createAnonymousSession` or `createSessionMiddleware` returns**, and throws on the first request where
the slot set no session ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h). Both return a `SessionMiddleware`, which carries the cookie's `maxAge`.

**A request passes through one session middleware** ([`AUTH_MOUNTING.md`][am-1] §1). A second `createSessionMiddleware` or `createAnonymousSession`
whose path also matches — one at `*` and another at `/admin/*`, say — throws on every request both match, rather than silently replacing the first
one's session. So does a handler that puts a different session into `sessionCtx`: the middleware refuses to save a session it did not set, and the
request answers through the error boundary with nothing persisted. Keep two kinds of state apart as two keys of the one session, or mount the
middlewares on paths no request shares.

---

## Keeping large visitor state in KV

Give `createAnonymousSession` a `kv` resolver in place of `storage: "cookie"`. The cookie then carries **only an opaque signed session id**; the
data lives server-side in KV under that id with a sliding TTL. A visit that sets nothing writes no KV record, so the signed cookie's
expiry, not the KV TTL, limits how long such an id lives.

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession, sessionCtx } from "@y-core/forge/session";

app.use(
  "*",
  createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    kv: (env) => env.SESSIONS_KV,
  }),
);

// In a handler — this is the entire persistence story:
const session = sessionCtx.get(c);
session.set("settings", validated.settings); // dirty → saved to KV, Set-Cookie (id only)
```

The cookie is signed, `httpOnly`, `Secure` and `SameSite=Lax` in every configuration ([`SECURITY_HARDENING.md`][sh-9a] §9a). It is named
`__Host-session` unless `cookieName` says otherwise; if you name it yourself, keep the `__Host-` prefix.

---

## Choosing a storage backend

|  | KV storage (`kv` given) | Cookie storage (`storage: "cookie"`) |
| --- | --- | --- |
| Data location | Server-side (Workers KV) | Serialized into the cookie |
| Size limit | KV value limits (MBs) | 4096 bytes, enforced — see below |
| Client data exposure | None — opaque id only | Data rides on every request |
| Revocation | Delete the KV key | Impossible until the cookie expires |
| Extra infrastructure | One KV namespace | None |

**Give exactly one of `kv` and `storage`**; `createAnonymousSession` throws at mount time otherwise.

**Use cookie storage for identity and small visitor state, and KV only for visitor state too large for a cookie.** Store an opaque id rather than
a user object in a cookie, and nothing a visitor may not read: the payload is signed, not encrypted. Why each backend fits where it does is
[`SECURITY_HARDENING.md`][sh-9c] §9c.

**A `Set-Cookie` over 4096 bytes throws where it is built**, naming the cookie and the size it measured ([`SECURITY_HARDENING.md`][sh-9a]
§9a).

`createKVSessionStorage` is also exported standalone for use with `createSessionMiddleware` directly, and takes a `prefix` and a `ttlSeconds`
option. `prefix` defaults to `session`, and an empty string is refused because it would key every session under a bare `:id`. A `ttlSeconds` below
60 throws at construction, here and in `createAnonymousSession`, because Workers KV refuses a shorter `expirationTtl` and every save would fail.

**A validly signed id with no KV record is restored as an empty session under the same id**, not replaced.

**If a sign-out has to hold everywhere at once, do not rely on a KV delete.** Another location can serve the old session for up to about 60
seconds after `destroy()` or `regenerateId(true)`. Record the revocation somewhere strongly consistent and check it
([`SECURITY_HARDENING.md`][sh-9c] §9c).

`createMemorySessionStorage()` is **development only** ([`STORAGE_BINDINGS.md`][sb-5a] §5a).

---

## Rotating a signing secret

**The ring holds the `APP_KEY` root's two keys.** The active key signs and both verify, so existing cookies keep working across a rotation. A
cookie value names the key that signed it, as `expiry.value.kid.signature`, and the cookie reports `rotating` whenever the ring holds more than one
key.

```ts
import { createKeyRingResolver, importKeyRing } from "@y-core/forge/crypto/keyring";
import { createSignedCookie } from "@y-core/forge/session";

const sessionRing = createKeyRingResolver<Env>((env) => importKeyRing(appKeys.get(env).appKey));

// inside a handler
const cookie = createSignedCookie("__Host-session", { ring: await sessionRing(c), maxAge: 60 * 60 * 24 * 30 });
```

**Pass exactly one of `maxAge`, `expires` or `lifetime`.** Every signed cookie expires, and leaving all three out is a type error and throws at
construction ([`SECURITY_HARDENING.md`][sh-9b] §9b). `lifetime`, in seconds, gives a browser-session cookie whose server-side expiry is still
signed.

Build the resolver at module scope, so the ring and the keys derived from it are imported once per `env`, not on every request.

**A rotation writes a fresh key into the inactive slot and flips `APP_KEY_ACTIVE`**; the steps are
[`src/crypto/keyring/README.md`][keyring-rotate]'s. From the deploy that carries the flip, the session middleware re-signs each cookie still naming
the old key on the next request that carries it. A session never used again is never upgraded.

**Rotate again no sooner than the cookie's `maxAge`**, which the root's `ttl` guard lists, as
`ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT` does in [Getting started](#getting-started). The next rotation overwrites the old key, and any cookie
still naming it fails to verify and its holder starts fresh: after a full `maxAge`, only a client inactive for the whole window.

**Pass `{ rotating: false }` only to stop re-issuing for a retired key you keep on the ring long-term.** With it, old cookies keep verifying and
are never upgraded, so the next rotation signs every remaining holder out ([`SECURITY_HARDENING.md`][sh-9d] §9d).

---

## Repairing attribute drift

A browser echoes only `name=value`; it never says which attributes the cookie it holds was set with. Tightening `sameSite`, adding `Secure`, or
changing `Path`/`maxAge` therefore reaches only clients whose session changes. This is not detectable, only declarable:

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

app.use(
  "*",
  createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    storage: "cookie",
    reissue: true,
  }),
);
```

Every request carrying a parseable, non-empty session cookie then gets a fresh `Set-Cookie`, so the new attributes land. It also re-arms `Max-Age`
and takes every such response out of shared caches, because the app rewrites `Cache-Control: public` to `private` on any response carrying a
`Set-Cookie`. **Set it for the deploy window that pushes the change, then take it back out.** A request carrying no session cookie still emits
nothing.

---

## Backing sessions with your own store

Any object implementing `SessionStorage` can back `createSessionMiddleware`; for KV, `createKVSessionStorage` is that object already. The
contract is two methods: `read(cookie)` returns a `Session` for the incoming value, or a fresh one when `cookie` is `null`; `save(session)`
deletes the record `session.deleteId` names, if any, and returns the cookie value to serialize, `""` when destroyed, or `null` to write no
cookie. The sketch below keeps sessions in a D1 table `sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL)`, and leaves expiry to you.

```ts
import { createSession, type SessionStorage } from "@y-core/forge/session";
import type { D1Database } from "@y-core/forge/storage/db";

type SessionData = NonNullable<Parameters<typeof createSession>[1]>;

function createD1SessionStorage(db: D1Database): SessionStorage {
  return {
    async read(id) {
      if (!id) return createSession();
      const { results } = await db.prepare("SELECT data FROM sessions WHERE id = ?").bind(id).all<{ data: string }>();
      return createSession(id, results[0] ? (JSON.parse(results[0].data) as SessionData) : undefined);
    },
    async save(session) {
      if (session.deleteId) await db.prepare("DELETE FROM sessions WHERE id = ?").bind(session.deleteId).run();
      if (session.destroyed) {
        await db.prepare("DELETE FROM sessions WHERE id = ?").bind(session.id).run();
        return "";
      }
      if (!session.dirty) return null;
      const data = JSON.stringify(session.data);
      await db.prepare("INSERT INTO sessions (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data").bind(session.id, data).run();
      return session.id;
    },
  };
}
```

**Delete the `deleteId` record in `save`.** `session.regenerateId(true)` gives the session a new id and leaves the old one in `deleteId`, and
`auth`'s sign-in, step-up and approval call it, and so does a sign-out under `keepVisitorData` ([`SECURITY_HARDENING.md`][sh-9c] §9c). A store that
loses the new id breaks sign-in.

---

## Storing a non-sensitive value

`createUnsignedCookie` lives in [`@y-core/forge/http`][http-readme], with the shared cookie attribute defaults `createSignedCookie` is built on
([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h). Use it for a theme or a locale, never for a value a client must not forge. `createSessionMiddleware`
takes only a `SignedCookie` ([`SECURITY_HARDENING.md`][sh-9a] §9a).

---

## Showing a message once

`session.flash(key, value)` stores a value readable on the next request and then cleared — the standard pattern for a notice across a redirect.
Flashing marks the session dirty, so the value is persisted, surfaced once, and removed on the following save.

**Use `session.flash` when a session store is mounted, and `createFlash` from `@y-core/forge/ui/server` when none is.** Under
`createSessionMiddleware` or `createAnonymousSession` the message rides the session the request already saves, so it costs no second cookie. Without
either, `createFlash` keeps messages in a signed cookie of their own, cleared on the request that reads them. Queue one with
`flasher.success(c, text)` or its `info`, `warning` and `error` siblings, and read them back with `flasher.get(c)`.

---

## Gotchas

**Import `createCookieSessionStorage` from `@y-core/forge/session`, not from `@remix-run/session/cookie-storage`.** The upstream storage has
no record to delete, so on every `regenerateId(true)`, which every `auth` sign-in calls, it logs the old session id with `console.warn`.
Forge's storage of the same name logs nothing.

**During a rotation, a cookie still naming the old key is re-issued on any request it makes**, including one that touches nothing in the
session ([`SECURITY_HARDENING.md`][sh-9d] §9d).

**A session ends at its signed expiry, counted from the last cookie written, not from sign-in.** If you need a bound from sign-in, store the
sign-in time in the session and check it yourself ([`SECURITY_HARDENING.md`][sh-9b] §9b).

**A sliding window needs a change each request.** Neither reading `session.id` nor re-serializing an unchanged session emits a cookie on its own, so
nothing re-arms `Max-Age` — and since the expiry is inside the signature, nothing re-arms the server's copy of it either. Use `session.set(…)` or
`reissue: true`.

**Reading `session.id` can itself mark the session dirty**, when the value the client presented would not reproduce that id, as on a first visit
([`SECURITY_HARDENING.md`][sh-9d] §9d). Over KV, a dirty session that holds no data writes no record, but its id is still issued as the cookie.
Under the CSRF policy, a `GET` reads the id only when the handler mints a token.

**`createAnonymousSession` caches its middleware on the `env` object**, so build a separate `env` object for each tenant
([`SECURITY_HARDENING.md`][sh-9d] §9d).

**The `ring` resolver is called once per `env` object, not per request.** The middleware it feeds is cached on that object's identity, as above,
so a rotated secret takes effect when a request arrives with a new `env` — after the deploy that changed it — not mid-life. Where `env` is not an
object there is nothing to cache on, and the resolver runs on every request.

---

## See also

- [`src/form/README.md`][form-readme] — the CSRF policy, and binding a token to the session id
- [`docs/SECURITY_HARDENING.md`][sh-9] §9 — the decisions behind the cookie, its expiry, its storage and when it is written
- [`docs/NAMESPACES.md`][n-5a] §5a — why sessions are not `security`'s

[am-1]: ../../docs/AUTH_MOUNTING.md#1-the-mount-in-order
[form-readme]: ../form/README.md
[http-readme]: ../http/README.md
[keyring-readme]: ../crypto/keyring/README.md
[keyring-rotate]: ../crypto/keyring/README.md#rotating-the-roots-keys
[n-5a]: ../../docs/NAMESPACES.md#5a-security--transport-layer-hardening-only
[ram-3h]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot
[sb-5a]: ../../docs/STORAGE_BINDINGS.md#5a-absent-bindings-in-local-dev
[sh-8]: ../../docs/SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[sh-9]: ../../docs/SECURITY_HARDENING.md#9-session-cookies-and-their-storage
[sh-9a]: ../../docs/SECURITY_HARDENING.md#9a-the-session-cookies-attributes-are-fixed
[sh-9b]: ../../docs/SECURITY_HARDENING.md#9b-every-signed-cookie-expires
[sh-9c]: ../../docs/SECURITY_HARDENING.md#9c-choosing-where-session-data-lives
[sh-9d]: ../../docs/SECURITY_HARDENING.md#9d-when-the-middleware-writes-a-cookie
