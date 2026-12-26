---
title: Form Submission Handling
description: "Guarding and reading a form submission: a byte-capped body read, stateless CSRF tokens, and Turnstile verification."
audience: consumer
---

# `@y-core/forge/form`

Use this subpath to configure the app's CSRF policy, mint tokens into forms, and read or guard a form body outside `defineAction`.

```ts
import { issueCsrfToken, parseFormData, convertFormToObject, verifyTurnstile } from "@y-core/forge/form";
```

## Getting started

Put the CSRF policy on the middleware chain once; `defineAction` from [`@y-core/forge/app`](../app/README.md) then verifies every submission:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { CSRF_MAX_AGE_MS_DEFAULT } from "@y-core/forge/form";
import { v } from "@y-core/forge/validation";

const { secret } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [CSRF_MAX_AGE_MS_DEFAULT] }, { kind: "at-rest" }] },
});
const appKey = secret("APP_KEY");
const appKeys = createConfig({ appKey }, v.object({ appKey: appKey.schema }));
const csrfRing = (bindings: object) => importKeyRing(appKeys.get(bindings).appKey);

applyMiddlewareChain<AppEnv>(app, { securityHeaders: {}, csrf: { ring: csrfRing, subject: false } });
```

Validate the Turnstile keys with `TurnstileConfigSchema`. No schema declares the CSRF or Turnstile field: each guard drops its own.

## Rendering the token into a form

```tsx
import { csrfFieldCtx, csrfHeaderCtx, issueCsrfToken } from "@y-core/forge/form";
import { Form } from "@y-core/forge/ui/core";

async function contactPage(c) {
  const token = await issueCsrfToken(c, c.url.pathname);
  return <Form csrfToken={token} csrfField={csrfFieldCtx.getOptional(c)} csrfHeader={csrfHeaderCtx.getOptional(c)} hx-post='/contact' />;
}
```

`<Form>` writes the token into the `hx-headers` entry and, unless the form submits by GET or DELETE, into a hidden input. It cannot see the
policy, so pass the field and header the policy chose: with a renamed `tokenField`, a form left on the default field is refused on every submit made
without htmx.

## Minting a token for another path

A token is bound to the pathname your path resolves to, percent-encoded and without its query. A form that posts elsewhere mints for that path:
`await issueCsrfToken(c, "/api/contact")`. Verify one by hand against `c.url.pathname`. It throws on a request the policy does not cover, so
render shared chrome, such as a sign-out control, only on covered paths. It also throws in an `onRefuse` that answers a guard group's origin or
rate-limit refusal, which comes before the mint, so leave the control out there.

## Binding a token to the session

- `subject: "session"` binds each token to the session id; the chain then needs a `session` slot.
- A `subject` resolver of your own that returns nothing refuses the mutation as `unbound-subject`.
- `paths`, `exclude` and `unboundPaths` narrow the policy, free a path that proves itself another way, and mint subject-less tokens.
- A route that needs its own origin check or rate limit goes in a guard group, so they run before the verify.

## Wiring CSRF without the chain

Mount `createCsrfMintStage` with `app.use`, after the session middleware, never in a route's `middleware`:

```ts
import { createCsrfMintStage } from "@y-core/forge/form";
import { sessionCtx } from "@y-core/forge/session";

app.use("*", createCsrfMintStage<AppEnv>({ ring: csrfRing, subject: (c) => sessionCtx.get(c).id }));
```

On a `createRouter` router, which runs no verify, pass `verifiedInRoute: true` and call `verifyCsrfToken` in the route.

## Sending a token on a request with no form

An `hx-delete` or a passkey ceremony sends the token as a header. Read its name from the context, with `.getOptional`, since absence means the
policy did not cover the request:

```ts
import { CSRF_HEADER_DEFAULT, csrfHeaderCtx } from "@y-core/forge/form";

const header = csrfHeaderCtx.getOptional(c) ?? CSRF_HEADER_DEFAULT;
```

`csrfFieldCtx` carries the field name the same way.

## Answering a refusal yourself

The policy takes no hook: the chain's `onRefuse` answers it, with a `Refusal` whose `guard` is `"csrf"`. Answer with something an htmx target can
show, such as `createFragmentResponse("<p>Reload and try again.</p>", refusal.status)`. Statuses and log lines are
[`FORGE_ERRORS.md`](../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e's.

## Signing a token for a JSON API

A route the policy cannot cover signs and checks tokens itself, with the same `subject` on both calls:

```ts
import { createCsrfToken, verifyCsrfToken } from "@y-core/forge/form";

const token = await createCsrfToken(ring, "/api/orders", { subject: sessionId });

async function checkOrderToken(submitted: string): Promise<Response | undefined> {
  const result = await verifyCsrfToken(ring, submitted, "/api/orders", { subject: sessionId });
  if (!result.ok) return Response.json({ error: "forbidden" }, { status: 403 }); // log result.error, never send it
}
```

## Setting how long a token lives

`maxAgeMs` on the policy defaults to `CSRF_MAX_AGE_MS_DEFAULT`. What a lifetime under 20 hours costs under WCAG 2.2.1 is
[`INPUT_VALIDATION.md`](../../docs/INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes) §3a's.

## Rotating the CSRF secret

The CSRF key is the `APP_KEY` root; rotate it as [`src/crypto/keyring/README.md`](../crypto/keyring/README.md#rotating-the-roots-keys) shows.

## Reading a body outside `defineAction`

Read with `parseFormData` (capped at `FORM_MAX_BYTES_DEFAULT`; raise with `{ maxBytes }`), and drop the CSRF field the policy consumed:

```ts
import { csrfFieldCtx, convertFormToObject, parseFormData } from "@y-core/forge/form";
import { v } from "@y-core/forge/validation";

async function contactAction(c) {
  const consumed = csrfFieldCtx.getOptional(c);
  const body = convertFormToObject(await parseFormData(c), { drop: new Set(consumed === undefined ? [] : [consumed]) });
  const parsed = v.safeParse(ContactSchema, body, { abortEarly: true });
  return parsed.success ? new Response("Thanks") : new Response("Invalid", { status: 422 });
}
```

The result has no prototype: call `Object.hasOwn(body, name)`. A repeated key arrives as an array. In a forge app, a body that is no form answers
`400` and one over the cap `413`, as plain text; to answer them yourself, catch the error and read its `status`.

## Turning on Turnstile

`turnstile: { action }` on `defineAction` is the opt-in. Render the widget's site key from `readTurnstileKey(c, "siteKey")` in `@y-core/forge/app`.
Outside the pipeline, call `verifyTurnstile`; `expectedHostname` is required:

```ts
import { readTurnstileKey } from "@y-core/forge/app";
import { verifyTurnstile } from "@y-core/forge/form";

const result = await verifyTurnstile(formData, await readTurnstileKey(c, "secretKey"), {
  expectedHostname: c.url.hostname,
  expectedAction: "contact",
  signal: c.request.signal,
});
```

To submit forms locally with Cloudflare's testing secrets, run [`forge cf dev`](../tooling/cf/README.md#running-the-app-locally); any other build
throws on one.

## Gotchas

- If you raise a route's `maxBytes`, raise the policy's `maxBytes` to match, or a large submission throws a wiring error (`isFormCapConflict`).
- A cached token ages from its render and fails `subject-mismatch` under another session. Mint per request.
- The `ring` resolver runs once per `env` object, so a secret change takes effect in a fresh isolate.

## See also

- [`docs/INPUT_VALIDATION.md`](../../docs/INPUT_VALIDATION.md) — the CSRF policy, Turnstile, the byte cap and the schema contract
