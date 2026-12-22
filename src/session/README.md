---
title: Sessions and Cookies
description: "Forge's own cookie implementation and session lifecycle middleware over a curated re-export of the `@remix-run/session` surface."
audience: consumer
---

# `@y-core/forge/session`

Remember a visitor between requests, signed in or not, with a signed cookie and a store behind it. The session symbols re-export
`@remix-run/session`; the cookies and the middleware are forge's own.

```ts
import { createAnonymousSession, createSignedCookie, sessionCtx, createSessionMiddleware } from "@y-core/forge/session";
```

## Getting started

Register `createAnonymousSession` once at app level, signed under the `APP_KEY` root
([`src/crypto/keyring/README.md`][keyring-readme]):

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

app.use("*", createAnonymousSession<AppEnv>({ ring: (env) => importKeyRing(appKeys.get(env).appKey), storage: "cookie" }));
```

Read and change the session in a handler through `sessionCtx`. A change writes the `Set-Cookie` after the handler returns:

```ts
import { sessionCtx } from "@y-core/forge/session";

const session = sessionCtx.get(c); // sessionCtx.getOptional(c) where no session middleware may have run
session.set("userId", user.id);
session.get("userId");
session.unset("cart");
session.destroy(); // clears the session and its cookie
```

Mount `createAnonymousSession` rather than `createSessionMiddleware` on a Worker ([`AUTH_MOUNTING.md`][am-1] §1). Its result also fills the
`session` slot of `applyMiddlewareChain` ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h).

## Keeping large visitor state in KV

Give `createAnonymousSession` a `kv` resolver in place of `storage: "cookie"`. The cookie then carries only a signed session id:

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

app.use("*", createAnonymousSession<AppEnv>({ ring: (env) => importKeyRing(appKeys.get(env).appKey), kv: (env) => env.SESSIONS_KV }));
```

Use cookie storage for identity and small visitor state, and KV for visitor state too large for a cookie ([`SECURITY_HARDENING.md`][sh-9c]
§9c). A cookie's payload is signed, not encrypted, so store an opaque id in it rather than a user object. `createKVSessionStorage` builds the
same store for `createSessionMiddleware`, with a `prefix` and a `ttlSeconds` of at least 60.

## Rotating a signing secret

The ring holds the `APP_KEY` root's two keys: the active key signs and both verify. Build a signed cookie of your own from a resolver at module
scope, and give it exactly one of `maxAge`, `expires` or `lifetime`:

```ts
import { createKeyRingResolver, importKeyRing } from "@y-core/forge/crypto/keyring";
import { createSignedCookie } from "@y-core/forge/session";

const sessionRing = createKeyRingResolver<Env>((env) => importKeyRing(appKeys.get(env).appKey));

const cookie = createSignedCookie("__Host-session", { ring: await sessionRing(c), maxAge: 60 * 60 * 24 * 30 }); // inside a handler
```

Rotate with the steps in [`src/crypto/keyring/README.md`][keyring-rotate]. The middleware re-signs each cookie that names the old key on its next
request. Rotate again no sooner than the cookie's `maxAge`, or every holder of an old-key cookie starts a fresh session.

## Repairing attribute drift

A changed cookie attribute reaches only a client whose session changes. Set `reissue: true` for the deploy that changes one, then remove it:

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

app.use("*", createAnonymousSession<AppEnv>({ ring: (env) => importKeyRing(appKeys.get(env).appKey), storage: "cookie", reissue: true }));
```

While it is set, every response to a request with a session cookie carries a `Set-Cookie`, so no shared cache stores it.

## Backing sessions with your own store

Any `SessionStorage` backs `createSessionMiddleware`. `save` answers the cookie value, `""` when destroyed, or `null` for no cookie:

```ts
import { createSession, type SessionStorage } from "@y-core/forge/session";
import type { D1Database } from "@y-core/forge/storage/db";

type SessionData = NonNullable<Parameters<typeof createSession>[1]>;

function createD1SessionStorage(db: D1Database): SessionStorage {
  const remove = (id: string) => db.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
  return {
    async read(id) {
      if (!id) return createSession();
      const { results } = await db.prepare("SELECT data FROM sessions WHERE id = ?").bind(id).all<{ data: string }>();
      return createSession(id, results[0] ? (JSON.parse(results[0].data) as SessionData) : undefined);
    },
    async save(session) {
      if (session.deleteId) await remove(session.deleteId);
      if (session.destroyed) {
        await remove(session.id);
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

## Showing a message once

`session.flash(key, value)` stores a value that the next request reads once, such as a notice across a redirect. Without a session store,
use `createFlash` from `@y-core/forge/ui/server`, which keeps messages in a signed cookie of their own.

## Gotchas

- If you mount two session middlewares whose paths overlap, every request both match throws. Keep two kinds of state as two keys of one session.
- If you switch from hand-built storage to `createAnonymousSession`, keep the cookie name, its `__Host-` prefix and the key ring. A change
  signs every visitor out on the next request, with no error.
- If you import `createCookieSessionStorage` from `@remix-run/session/cookie-storage`, every sign-in logs the old session id. Import it from
  here.
- If you need a bound from sign-in, store the sign-in time and check it: a session expires counted from its last cookie write
  ([`SECURITY_HARDENING.md`][sh-9b] §9b).
- If you want a sliding window, change the session on each request or set `reissue: true`. Reading it re-arms nothing.
- If a sign-out has to hold everywhere at once, do not rely on a KV delete. Record the revocation in a strongly consistent store.
- If you serve several tenants, give each its own `env` object, because `createAnonymousSession` caches per `env`.
- `createMemorySessionStorage()` is for development only ([`STORAGE_BINDINGS.md`][sb-5a] §5a).

## See also

- [`docs/SECURITY_HARDENING.md`][sh-9] §9 — the decisions behind the cookie, its expiry, its storage and when it is written
- [`src/http/README.md`][http-readme] — `createUnsignedCookie`, for a value a client may rewrite
- [`src/form/README.md`][form-readme] — binding a CSRF token to the session id

[am-1]: ../../docs/AUTH_MOUNTING.md#1-the-mount-in-order
[form-readme]: ../form/README.md
[http-readme]: ../http/README.md
[keyring-readme]: ../crypto/keyring/README.md
[keyring-rotate]: ../crypto/keyring/README.md#rotating-the-roots-keys
[ram-3h]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot
[sb-5a]: ../../docs/STORAGE_BINDINGS.md#5a-absent-bindings-in-local-dev
[sh-9]: ../../docs/SECURITY_HARDENING.md#9-session-cookies-and-their-storage
[sh-9b]: ../../docs/SECURITY_HARDENING.md#9b-every-signed-cookie-expires
[sh-9c]: ../../docs/SECURITY_HARDENING.md#9c-choosing-where-session-data-lives
