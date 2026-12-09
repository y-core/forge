---
title: Form Submission Handling
description: "Guarding and reading a form submission: a byte-capped body read, stateless CSRF tokens, and Turnstile verification."
audience: consumer
---

# `@y-core/forge/form`

When your route accepts a form, you cap its bytes before reading them, verify its token before trusting it, and hand a schema the whole body.
This namespace does all three, and each is a separate function, so your route composes only what it needs.

```ts
import { issueCsrfToken, parseFormData, convertFormToObject, verifyTurnstile } from "@y-core/forge/form";
```

**Most routes call almost none of it.** `defineAction` (`@y-core/forge/app`) runs the read, the bot guard and the parse itself, so a route names a
schema and the guard's options and writes no plumbing. This namespace holds the primitives that pipeline is built from. They stay public for the
handlers that sit outside it. CSRF is configured once for the whole app, as the `csrf` policy on `applyMiddlewareChain` (`@y-core/forge/app`), which
takes this namespace's `CsrfPolicyOptions`.

---

## Getting started

The CSRF policy goes on the middleware chain once, and the action declares its schema. Nothing else is wired by hand.

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { CSRF_MAX_AGE_MS_DEFAULT } from "@y-core/forge/form";
import { createFragmentResponse } from "@y-core/forge/http";
import { renderSuccess } from "@y-core/forge/render/htmx";
import { createFormMultilineText, createFormText, v } from "@y-core/forge/validation";

import { defineAction } from "./handlers"; // createHandlerFactory<Bindings, AppConfig>()
import { routes } from "./routes";

const { secret } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [CSRF_MAX_AGE_MS_DEFAULT] }, { kind: "at-rest" }] },
});
const appKey = secret("APP_KEY");
const appKeys = createConfig({ appKey }, v.object({ appKey: appKey.schema }));
const csrfRing = (bindings: object) => importKeyRing(appKeys.get(bindings).appKey);

applyMiddlewareChain<AppEnv>(app, {
  securityHeaders: {},
  csrf: {
    ring: csrfRing,
    subject: false, // path-only tokens; bind to a session wherever one exists — see below
  },
});

const ContactSchema = v.strictObject({
  name: v.pipe(createFormText(), v.minLength(2)),
  email: v.pipe(createFormText(), v.email()),
  message: v.pipe(createFormMultilineText(), v.minLength(10)),
});

const contactAction = defineAction(routes.contact, {
  schema: ContactSchema,
  turnstile: { action: "contact" },
  handle: async (data) => {
    await sendEmail(data);
    return createFragmentResponse(renderSuccess("Thanks — we'll be in touch."));
  },
});
```

Neither the CSRF field nor the Turnstile field appears in `ContactSchema`: a guard that consumed a field is what removes it before validation
([`INPUT_VALIDATION.md`][iv-1d] §1d). The CSRF ring's keys come from the `APP_KEY` root through `secret("APP_KEY")` in a config store, so a
bad key fails where the config resolves ([`INPUT_VALIDATION.md`][iv-5a] §5a). Validate the Turnstile keys with `TurnstileConfigSchema`
([`INPUT_VALIDATION.md`][iv-5] §5).

---

## Rendering the token into a form

A form that posts back to its own page renders `await issueCsrfToken(c, c.url.pathname)` into `<Form csrfToken={…}>` from `@y-core/forge/ui/core`,
which writes both the hidden `_csrf` input and the `hx-headers` entry htmx submits it on. A form htmx or the browser submits by GET or DELETE gets
the header alone, because those verbs put the form's fields in the URL. For a DELETE form that also works without JavaScript, see
[`ui/core`'s form section][ui-form].

```tsx
import { issueCsrfToken } from "@y-core/forge/form";
import { Form } from "@y-core/forge/ui/core";

async function contactPage(c) {
  return <Form csrfToken={await issueCsrfToken(c, c.url.pathname)} hx-post='/contact' />;
}
```

A token is bound to **the path passed to it**, so `c.url.pathname` is the right path only when the form posts back to the page it was rendered
on. Anything else needs a token minted for its own path — see [Minting a token for another path][mint-section] below.

---

## Binding a token to the session

`subject: false` above buys a path-only token, and a path-only token is valid for that path no matter who submits it. Where the app has sessions,
bind the token to the session id instead with `subject: "session"`. `csrfRing` is the resolver from [Getting started][getting-started]:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

applyMiddlewareChain<AppEnv>(app, {
  securityHeaders: {},
  session: createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    storage: "cookie",
  }),
  csrf: {
    ring: csrfRing,
    subject: "session",
  },
});
```

**The chain resolves `"session"` to the session id, and throws at registration when no session slot is supplied.** Where it mints and
verifies is the guard policy table's ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e). A `subject` resolver of your own that returns nothing, or
an empty string, is a refusal, not a fallback: the mutation answers `403` and one `[csrf]` warning names the likely cause. The warning goes to
`console.warn`, once per policy, because `form` takes no `logging` dependency; the refusal itself reaches your logger as every refusal does. On a
`GET` the subject is read at the first mint, so a page that renders no form never reads the session id. The fixation risk path-only binding
leaves open, and why `subject` has no default, are [`INPUT_VALIDATION.md`][iv-3a] §3a's. `subject: false` is the only policy-wide opt-out;
`unboundPaths`, below, leaves named paths unbound.

---

## Choosing which paths the policy covers

The policy covers every path unless you say otherwise. `paths` narrows it, and `exclude` carves out a path that takes a mutation with no
token, such as a webhook that proves itself with a signature instead. Which endpoints need it is the guard policy table's
([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e):

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

applyMiddlewareChain<AppEnv>(app, {
  securityHeaders: {},
  session: createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    storage: "cookie",
  }),
  csrf: {
    ring: csrfRing,
    subject: "session",
    exclude: ["/hooks/*"],
  },
});
```

Nothing is minted on an excluded path either, so `issueCsrfToken` throws in a handler there.

**`unboundPaths` names paths whose tokens carry no subject**, for a form that works without a session, such as a contact form beside a
bound sign-out control. The token's target path decides, at mint and at verify, so one page can carry both. A malformed pattern throws at
registration:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

applyMiddlewareChain<AppEnv>(app, {
  securityHeaders: {},
  session: createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    storage: "cookie",
  }),
  csrf: {
    ring: csrfRing,
    subject: "session",
    unboundPaths: ["/", "/api/contact"],
  },
});
```

**An app has one policy**, `applyMiddlewareChain`'s own option and never a `MiddlewareContribution`'s
([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f).

**A route with its own origin check or rate limit goes in a guard group**, the chain's `guards`, not in its own `middleware` array. The group
verifies the token after those checks; a route's own middleware runs after the token was already verified.

---

## Wiring CSRF without the chain

An app that registers its middleware with `app.use` itself mounts `createCsrfMintStage` after its session middleware. `subject: "session"` is the
chain's to resolve, and `createCsrfMintStage` throws on it, so pass a resolver that reads the session:

```ts
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createCsrfMintStage } from "@y-core/forge/form";
import { createAnonymousSession, sessionCtx } from "@y-core/forge/session";

app.use(
  "*",
  createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    storage: "cookie",
  }),
);
app.use(
  "*",
  createCsrfMintStage<AppEnv>({
    ring: csrfRing,
    subject: (c) => sessionCtx.get(c).id,
  }),
);
```

Forge's router verifies the token after your last `app.use` registration and before any route middleware, so an origin check or rate limit
registered with `app.use` runs before it. That verify belongs to the app's router, so mount the stage with `app.use`: in a route's own
`middleware` it throws on a mutation. Without the chain no trust in Cloudflare headers is published, so such a rate limit needs a `key`.

---

## Minting on a router you build yourself

A router built with `createRouter` runs no CSRF verify, so `createCsrfMintStage` on it throws on every mutation unless you pass
`verifiedInRoute: true` and check the token in the route. The stage still publishes the minter, so `issueCsrfToken` works on the router's `GET`
routes:

```ts
import { CSRF_FIELD_DEFAULT, createCsrfMintStage, parseFormData, verifyCsrfToken } from "@y-core/forge/form";
import { createRouter, post } from "@y-core/forge/router";

const router = createRouter({ middleware: [createCsrfMintStage({ ring: () => ring, subject: false, verifiedInRoute: true })] });

router.map(post("/orders"), async (c) => {
  const token = (await parseFormData(c)).get(CSRF_FIELD_DEFAULT);
  const verdict = await verifyCsrfToken(ring, typeof token === "string" ? token : "", c.url.pathname);
  if (!verdict.ok) return new Response("Forbidden", { status: 403 });
  return new Response("saved");
});
```

---

## Minting a token for another path

When the form posts somewhere other than the page it renders on, mint a token for the path it posts to. `issueCsrfToken` uses the minter the CSRF
policy put on the context, under the policy's own `subject`:

```ts
import { issueCsrfToken } from "@y-core/forge/form";

const token = await issueCsrfToken(c, "/api/contact"); // throws if the CSRF policy does not cover this request
```

**`issueCsrfToken` throws on a request that the policy does not cover**, so shared chrome such as a sign-out control renders only on paths outside
its `exclude`. The token's target path decides its subject, so a token minted on an unbound page for a bound path is still bound
([`INPUT_VALIDATION.md`][iv-3a] §3a). For the auth navbar, `renderAuthNav` (`@y-core/forge/auth/web`) mints its sign-out token this way.

---

## Sending a token on a request with no form

An `hx-delete`, or a passkey ceremony, sends no body, so the token travels as a header. The CSRF policy publishes the header name it checks on
`csrfHeaderCtx`:

```ts
import { CSRF_HEADER_DEFAULT, csrfHeaderCtx } from "@y-core/forge/form";

const header = csrfHeaderCtx.getOptional(c) ?? CSRF_HEADER_DEFAULT;
```

Pass that name to `<Form>`'s `csrfHeader` prop where the app renamed it. A renamed header nobody propagated is a `403` with nothing on the page
explaining it.

`csrfFieldCtx` is the same idea for the form field, and is what the `defineAction` pipeline reads to know which field to drop.

**Read both with `.getOptional`**: absence says the policy did not cover this request, so nothing was consumed and nothing should be dropped for it
([`ROUTING_AND_MIDDLEWARE.md`][ram-2b] §2b).

---

## Answering a refusal yourself

An htmx target swaps whatever a refusal answers, so a bare `Forbidden` lands in the page as a word. The policy takes no hook of its own: a CSRF
refusal is answered by the refusal hook, `onRefuse`, declared once on the chain and overridable per guard group. Pass one that answers with
something the target can show:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createFragmentResponse } from "@y-core/forge/http";
import { createAnonymousSession } from "@y-core/forge/session";

applyMiddlewareChain<AppEnv>(app, {
  securityHeaders: {},
  session: createAnonymousSession<AppEnv>({
    ring: (env) => importKeyRing(appKeys.get(env).appKey),
    storage: "cookie",
  }),
  csrf: {
    ring: csrfRing,
    subject: "session",
  },
  onRefuse: (_c, refusal) => createFragmentResponse("<p>That did not go through. Reload the page and try again.</p>", refusal.status),
});
```

The hook receives a `Refusal` whose `guard` is `"csrf"`. Its statuses, which hook answers it and its log line are the guard policy table's
([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

**`"unbound-subject"` means a `subject` resolver of your own returned nothing**, usually because of registration order — see
[Binding a token to the session][binding-section]. **`"no-policy"` means the app's chain has no `csrf` policy**, so the router refuses every
mutation; pass a policy, or `csrf: false` ([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f). Every other `403` reason is a `CsrfResult` code. An
oversized body refuses `413` with `too-large`, and an unreadable one `400` with `unreadable-body`.

---

## Signing a token for a JSON API

A route that the chain's policy cannot cover, such as a JSON API that carries its token in its own field, signs and checks tokens itself
([`INPUT_VALIDATION.md`][iv-3d] §3d). `createCsrfToken` signs a token for one path, and `verifyCsrfToken` answers a `CsrfResult`:

```ts
import { createCsrfToken, verifyCsrfToken } from "@y-core/forge/form";

const token = await createCsrfToken(ring, "/api/orders", { subject: sessionId });

async function checkOrderToken(submitted: string): Promise<Response | undefined> {
  const result = await verifyCsrfToken(ring, submitted, "/api/orders", { subject: sessionId });
  if (!result.ok) return Response.json({ error: "forbidden" }, { status: 403 }); // log result.error, never send it
}
```

Pass the same `subject` to both, or verification fails with `subject-mismatch`. The signature is checked before any claim, so a forged token
reads `invalid-signature`, never `expired` or `path-mismatch`, and a respelt one (padded, whitespace in it) reads `invalid-format`. The reason
in `result.error` is for your log, never the response
([`FORGE_ERRORS.md`][fe-1c] §1c).

---

## How long a token lives

A token verifies for the policy's `maxAgeMs`, which defaults to `CSRF_MAX_AGE_MS_DEFAULT` (`src/form/config.ts`). `verifyCsrfToken` takes
the same default.

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false, maxAgeMs: 4 * 60 * 60 * 1000 }, // 4 hours
});
```

A `maxAgeMs` that is not a whole number of at least one millisecond throws at registration. Why the default is what it is, and what an app that
sets `maxAgeMs` below 20 hours takes on under WCAG 2.2.1, are [`INPUT_VALIDATION.md`][iv-3a] §3a's.

---

## Rotating the CSRF secret

**The CSRF key is the `APP_KEY` root: two slots, of which the active one signs and both verify.** A token minted before a rotation keeps
verifying, because the previous key stays in the other slot, and the token carries the id of the key that signed it.

The next rotation overwrites that key, so list the token lifetime in the root's `ttl` guard ([`INPUT_VALIDATION.md`][iv-3b] §3b), as the
declaration in [Getting started](#getting-started) does with `CSRF_MAX_AGE_MS_DEFAULT`. How to rotate the root is
[`src/crypto/keyring/README.md`][keyring-rotate]'s, and each key is held to [`SECURITY_HARDENING.md`][sh-8] §8's strength rule.

**Tokens are signed under a subkey of their own.** The CSRF policy derives a `csrf` subkey from the ring, so a token signature never verifies as
anything else signed under the same ring. It refuses the auth key ring, which `importKeyRing` did not build.

---

## Reading a body outside `defineAction`

A handler that cannot use the pipeline reads the body with `parseFormData` and converts it with `convertFormToObject`. The parse is memoized against
the `Request`, so the CSRF check and the handler share one read of the stream.

```ts
import { csrfFieldCtx, convertFormToObject, parseFormData } from "@y-core/forge/form";
import { describeValidationIssue, v } from "@y-core/forge/validation";

async function contactAction(c) {
  const formData = await parseFormData(c);

  const consumed = csrfFieldCtx.getOptional(c);
  const body = convertFormToObject(formData, { drop: new Set(consumed === undefined ? [] : [consumed]) });

  const parsed = v.safeParse(ContactSchema, body, { abortEarly: true });
  if (!parsed.success) {
    return new Response(parsed.issues.map(describeValidationIssue).join(", "), { status: 422 });
  }
  return new Response("Thanks — we'll be in touch.");
}
```

**Under the CSRF policy, that `drop` is not optional.** Without it a strict schema refuses `_csrf` and the route rejects every legitimate request.
Read the name from `csrfFieldCtx`, which carries the policy's `tokenField` ([`INPUT_VALIDATION.md`][iv-3a] §3a).

`convertFormToObject` carries **every** entry through: an absent field stays absent rather than becoming `""`, a repeated key arrives as an array
rather than last-wins, a `File` survives, and the result has no prototype. Call `Object.hasOwn(body, name)` instead: `body.hasOwnProperty` is
`undefined`, and calling it throws. Text normalization is the schema's job, via `createFormText()`, `createFormMultilineText()` and
`createFormDigits()` ([`INPUT_VALIDATION.md`][iv-1d] §1d).

`parseFormData` caps the body at `FORM_MAX_BYTES_DEFAULT` and takes `{ maxBytes }` to raise it; an oversized body rejects with an `Error`
carrying `{ status: 413 }`.

---

## Turning on Turnstile

`turnstile: { action }` on `defineAction` is the whole opt-in: the token is pinned to `action`, which the form's widget renders as `data-action`,
the secret comes from `TURNSTILE_SECRET_KEY`, the token is pinned to the request's own hostname, and `CF-Connecting-IP` goes to siteverify when
the chain sets `trustCfHeaders: true` and the request carries one. `secretKey` replaces the secret, and `verify` merges the hostname, cdata
or remote address over the defaults, as in `verify: () => ({ expectedHostname })`. Render the widget's site key from
`readTurnstileKey(c, "siteKey")`, exported by `@y-core/forge/app`, so the page and the check read one place. A missing or blank key answers 500
naming it.

---

## Verifying a CAPTCHA outside the pipeline

`verifyTurnstile(formData, secretKey, options)` calls Cloudflare's siteverify API and answers a `GuardResult` — `{ ok: true }`, or `{ ok: false,
error }` naming why.

```ts
import { readTurnstileKey } from "@y-core/forge/app";
import { verifyTurnstile } from "@y-core/forge/form";

async function checkHuman(c, formData: FormData): Promise<Response | undefined> {
  const result = await verifyTurnstile(formData, await readTurnstileKey(c, "secretKey"), {
    expectedHostname: c.url.hostname,
    expectedAction: "contact",
    remoteIp: c.request.headers.get("CF-Connecting-IP") ?? undefined,
    signal: c.request.signal,
  });

  if (!result.ok) return new Response("Verification failed", { status: 403 });
}
```

The choice you are making in that options bag is **how tightly the token is pinned**. `expectedHostname` is required and is the anti-replay pin: a
token solved on an attacker's page carries their hostname and is refused. `expectedAction` and `expectedCData` narrow it further, to one form and to
one server-supplied payload, and each is worth setting when a site has more than one widget. Omitting `expectedHostname` fails closed — the network
call is never made. `timeoutMs` bounds how long a submission waits on Cloudflare; `remoteIp` and `tokenField` are wiring rather than
policy, the latter matching whatever field the widget writes.

`signal` is caller cancellation, and an abort on it **rejects** rather than resolving to a result. `defineAction` threads `c.request.signal` in by
default, and a `verify()` returning its own `signal` wins over that.

To submit forms locally against Cloudflare's published testing secrets, run the app with [`forge cf dev`][cf-dev] and set one of those secrets
as the secret key. Under it the hostname, action and cdata checks are skipped for a testing secret, and for nothing else. Every other build
throws on a testing secret before calling siteverify, naming the fix: a real secret key, or an armed build through `forge cf dev`
([`INPUT_VALIDATION.md`][iv-4a] §4a).

---

## Gotchas

**If you raise a route's `maxBytes`, raise the CSRF policy's `maxBytes` to at least the same value.** The policy parses the body first, so
otherwise every large submission throws a wiring error that `isFormCapConflict` identifies, not a `413` ([`INPUT_VALIDATION.md`][iv-2c] §2c).

**A token is bound to a path, so a token minted for `c.url.pathname` is wrong the moment the form posts elsewhere** — verification fails with
`path-mismatch`. A token also carries the timestamp and subject of the render that minted it, so one cached across requests ages from that render
and fails `subject-mismatch` under another session ([`INPUT_VALIDATION.md`][iv-3c] §3c).

**The `ring` resolver runs once per distinct `env` object, not once per request.** The ring is cached against it, so a secret change is picked up
when a fresh isolate starts rather than mid-life.

**`createCsrfMintStage` throws on a mutation where no verify runs after it.** On a router built with `createRouter`, pass `verifiedInRoute: true`
and call `verifyCsrfToken` in the route. In a route's own `middleware`, which runs after the app's verify, move the stage to `app.use` or use the
chain's `csrf` policy.

**Return no `CsrfResult.error` or `TurnstileResult.error` to a client.** Log it and branch on it; the policy and `defineAction` already answer
without it ([`FORGE_ERRORS.md`][fe-1c] §1c, [`INPUT_VALIDATION.md`][iv-4b] §4b).

**Pass the Turnstile secret as `secretKey`, never the site key**, and read both from bindings, the secret key through
`secret("TURNSTILE_SECRET_KEY")` ([`INPUT_VALIDATION.md`][iv-4a] §4a, [`SECURITY_HARDENING.md`][sh-8] §8). For tests, Cloudflare's always-pass
keys are `TURNSTILE_TEST_KEYS` in `@y-core/forge/testing/form`; a test that verifies outside an armed build uses ordinary keys and stubs siteverify,
since a testing secret throws there.

---

## See also

- [`docs/INPUT_VALIDATION.md`][iv] — the rulings this README defers to: the CSRF policy, Turnstile, the byte cap, and the schema contract
- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f — why an app has one CSRF policy and no inline verifier
- [`src/session/README.md`][session-readme] — the sessions whose id `subject: "session"` binds a token to
- [`src/app/README.md`][app-readme] — `defineAction` and its options, which is the path most routes take instead of this one
- [`src/security/README.md`][security-readme] — the origin and Fetch Metadata checks, which are transport-layer and live there

[app-readme]: ../app/README.md
[binding-section]: #binding-a-token-to-the-session
[cf-dev]: ../tooling/cf/README.md#running-the-app-locally
[fe-1c]: ../../docs/FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases
[getting-started]: #getting-started
[iv]: ../../docs/INPUT_VALIDATION.md
[iv-1d]: ../../docs/INPUT_VALIDATION.md#1d-defineaction--the-schema-contract
[iv-2c]: ../../docs/INPUT_VALIDATION.md#2c-parseformdata--body-read-with-size-limit
[iv-3a]: ../../docs/INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes
[iv-3b]: ../../docs/INPUT_VALIDATION.md#3b-the-csrf-key-ring--import-and-rotation
[iv-3c]: ../../docs/INPUT_VALIDATION.md#3c-issuecsrftoken--token-minting-for-form-injection
[iv-3d]: ../../docs/INPUT_VALIDATION.md#3d-createcsrftoken-and-verifycsrftoken--lower-level-api
[iv-4a]: ../../docs/INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha
[iv-4b]: ../../docs/INPUT_VALIDATION.md#4b-guard-refusal-shape-and-its-residual-oracle
[iv-5]: ../../docs/INPUT_VALIDATION.md#5-config-schemas-for-csrf-and-turnstile
[iv-5a]: ../../docs/INPUT_VALIDATION.md#5a-the-csrf-key-is-checked-where-config-resolves
[keyring-rotate]: ../crypto/keyring/README.md#rotating-the-roots-keys
[mint-section]: #minting-a-token-for-another-path
[ram-2b]: ../../docs/ROUTING_AND_MIDDLEWARE.md#2b-action-only-routes-with-defineaction
[ram-3e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-3f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
[security-readme]: ../security/README.md
[session-readme]: ../session/README.md
[sh-8]: ../../docs/SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[ui-form]: ../ui/README.md#build-a-form
