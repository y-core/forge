---
title: Typed Environment Configuration
description: "Maps raw Worker bindings to a validated config object that resolves on first access and caches per env object."
audience: consumer
---

# `@y-core/forge/config`

Your Worker's bindings arrive as a flat bag of strings with no shape and no guarantees. This namespace maps that bag into a structured object,
validates it and caches it, so a malformed environment fails at the edge with a path-qualified error instead of surfacing as `undefined` deep
inside a handler. Use it when a value comes from the environment and the rest of your code should see it typed.

```ts
import { createConfig, defineSecrets, createEnvRef, createOptionalGroup, registerConfig, createRequiredGroup, resolveConfig, retrieveConfig } from "@y-core/forge/config";
```

---

## Getting started

Define a config once at module scope: an **env mapping** on the left, a schema on the right. Read it inside a handler from the Workers `env`.

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

export const emailConfig = createConfig(
  { apiKey: createEnvRef("RESEND_API_KEY"), fromAddress: createEnvRef("EMAIL_FROM") },
  v.object({ apiKey: v.string(), fromAddress: v.pipe(v.string(), v.email()) }),
);

// Inside a loader, action, or middleware:
const { apiKey, fromAddress } = emailConfig.get(c.env);
```

`createEnvRef("RESEND_API_KEY")` is a reference, not a read: it resolves to `rawEnv.RESEND_API_KEY` when `get` runs. A bare string in the mapping is
used verbatim, so a literal default can sit beside a binding.

---

## Choosing where a value belongs

Bindings, vars and secret names belong in `wrangler.jsonc`, and their schema is generated; site settings, feature flags and service groups belong
in a config store you write ([`BUILD_TOOLING.md`][bt-9] §9). A secret is also declared in code, and read through `secret()`
([Declaring your secrets](#declaring-your-secrets)). `forge cf gen env` emits `env.schema.ts` from `wrangler.jsonc`, and
`validateBindings(EnvSchema)` enforces it on the first request. Wire the generator as a script and re-run it when bindings change:

```ts
// config/env.config.ts — hand-written policy, optional
import { defineEnvConfig } from "@y-core/forge/tooling/cf";

export const envConfig = defineEnvConfig({
  optional: new Set(["RATE_LIMITER"]),
  refinements: { ANALYTICS_ID: { minLength: 8 } },
});
```

The `Config` stores below then read vars that are already validated.

### Catching a mistyped `createEnvRef()` name

**Once the generated module is in the program, every `createEnvRef("…")` name is checked against its `Env`.** The module merges `Env` into this
namespace. A name that is not a declared var or secret then fails the type check at the `createConfig` call, and the error names it:

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

createConfig({ origin: createEnvRef("SITE_ORIGN") }, v.object({ origin: v.string() }));
// error TS2322: Type 'EnvRef<"SITE_ORIGN">' is not assignable to type 'EnvMapping<"ANALYTICS_ID" | "SITE_ORIGIN">'.
```

A binding name such as a KV namespace is refused the same way: `createEnvRef()` reads a string, and a binding is not one. Until the generated module
is part of the program, any name is accepted.

### Reading a var set only in the dashboard

Keep a var that an operator sets in the Cloudflare dashboard out of `wrangler.jsonc`: its top-level `vars` overwrite that var on every deploy.
Declare the name in `optional` instead and regenerate, and `createEnvRef()` then accepts it. `forge cf gen env` refuses a name that is in both:

```ts
// config/env.config.ts
import { defineEnvConfig } from "@y-core/forge/tooling/cf";

export const envConfig = defineEnvConfig({ optional: new Set(["ANALYTICS_ID"]) });
```

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const analyticsConfig = createConfig({ siteId: createEnvRef("ANALYTICS_ID") }, v.object({ siteId: v.optional(v.string()) }));
```

The generated `Env` types it as an optional string. Write the schema so that it allows the value to be absent, or wrap it in
[`createOptionalGroup`][optional-group].

---

## Grouping related variables

Mappings nest, so a config can carry structure the environment does not.

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const siteConfig = createConfig(
  { site: { name: createEnvRef("SITE_NAME"), debug: createEnvRef("DEBUG") }, email: { from: createEnvRef("EMAIL_FROM") } },
  v.object({
    site: v.object({ name: v.string(), debug: v.pipe(v.string(), v.transform((s) => s === "true")) }),
    email: v.object({ from: v.pipe(v.string(), v.email()) }),
  }),
);

const { site, email } = siteConfig.get(c.env);
```

---

## Turning an integration off until configured

An analytics or email integration that is half-configured is worse than one that is off. `createOptionalGroup` collapses a whole block to `null`
when a required key is absent. The calling code then branches once on `null` instead of checking each field.

```ts
import { createOptionalGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const schema = v.object({
  analytics: createOptionalGroup({ siteId: v.string(), host: v.string() }, { required: ["siteId"], defaults: { host: "analytics.example.com" } }),
});

// SITE_ID set    → { siteId, host: "analytics.example.com" }
// SITE_ID absent → null
```

You choose which keys make the integration _viable_: `required` names those keys, `"all"` requires every key, and `defaults` fills the rest. A key
that is neither required nor defaulted is still validated. If such a key may be absent, declare it `v.optional(…)`. A `defaults` value is
validated against its entry schema like a value from the env, so a default that fails it fails the parse.

**A blank value is an absent one**: a key holding `""` counts as missing, and `0` and `false` stay present ([`BUILD_TOOLING.md`][bt-9a]
§9a).

---

## Insisting an integration is configured

Use `createRequiredGroup` when the absence of the group removes a guard instead of a feature: a bot check, a signing key or a webhook secret
([`BUILD_TOOLING.md`][bt-9a] §9a). If you write `...(config.turnstile ? { turnstile: … } : {})` against an optional group instead, a missing
key registers the route with no bot guard.

```ts
import { createRequiredGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const schema = v.object({
  turnstile: createRequiredGroup({ secretKey: v.string(), siteKey: v.string() }),
});

// TURNSTILE_SECRET_KEY absent → throws `Invalid environment: turnstile.secretKey: missing`
```

The error names the key, not only the group. It surfaces through the app's error boundary as a 500 on the **first** request and on every request
after it. `defaults` works as it does on `createOptionalGroup`. There is no `required` option, because every key is required.

Absence is defined the same way: a key that holds `""` is reported `missing`, and a `defaults` entry fills it:

```ts
import { createRequiredGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const turnstile = createRequiredGroup(
  { secretKey: v.pipe(v.string(), v.minLength(32)), siteKey: v.string() },
  { defaults: { siteKey: "1x00000000000000000000AA" } },
);

// TURNSTILE_SITE_KEY="" → siteKey resolves to the default, not to ""
```

---

## Declaring your secrets

Declare every secret your app reads once, with `defineSecrets`, in `src/app/secrets.ts`. Export the result as `secrets`, which forge's tooling and
gate read, and `secret` for your config stores:

```ts
// src/app/secrets.ts
import { AUTH_OTP_TTL_MS, AUTH_OTP_UNLOCK_TTL_MS } from "@y-core/forge/auth";
import { defineSecrets } from "@y-core/forge/config";
import { CSRF_MAX_AGE_MS_DEFAULT } from "@y-core/forge/form";
import { v } from "@y-core/forge/validation";

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [CSRF_MAX_AGE_MS_DEFAULT] }, { kind: "at-rest" }] },
  AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "ttl", ttlMs: [AUTH_OTP_TTL_MS, AUTH_OTP_UNLOCK_TTL_MS] }, { kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: { kind: "provided", source: "the Turnstile widget's settings in the Cloudflare dashboard", schema: v.string() },
});

export const { secret } = secrets;
```

A secret is one of two kinds:

- **A `root`** is a key forge's signing and sealing derive from. It is held in two slots, `APP_KEY_A` and `APP_KEY_B`, with the var
  `APP_KEY_ACTIVE` naming the active one. `domain`, `"app"` or `"auth"`, declares which ring the root is, for forge's rotation tooling to
  read; nothing at runtime reads it. The `ring` function you hand forge picks the import, `importKeyRing` for an app root or
  `importAuthKeyRing` for an auth root. `guards` lists what its next
  rotation waits on, every one of which must pass ([`src/crypto/keyring/README.md`][keyring-rotate]). List a lifetime in a `ttl` guard by
  importing the constant that sets it, never as a number you type. An `at-rest` guard's `swept` and a `pseudonym` guard's `reindexed` are each
  a `GuardAssertions` map from a deployed Worker's script name to the ISO-8601 instant, with a zone, at which your sweep or re-index finished
  there; leave it out until one has.
- **A `provided`** secret is a value somebody else issues, such as a third-party API key. `source` says where a developer gets it, and `schema`
  checks it. Where your app calls the provider while it runs locally, `host` names the provider's hostname, such as
  `challenges.cloudflare.com` for Turnstile, and `forge cf secret status` then prints the egress step that lets your workspace reach it
  ([`src/tooling/cf/README.md`][cf-first-run]). Set `optional: true` on one your app can run without, such as a code it retires once used:
  an unset or empty binding then resolves to `undefined` rather than throwing, and a value that is set still runs `schema`. The name stays out
  of a deployed block's `secrets.required`, so a deploy succeeds once the secret is deleted; `env.dev`, which nothing deploys, lists it, so
  `forge cf dev` binds a local value you set. `forge cf gen env` types it `v.optional`, `forge cf dev` starts without a local value for it, and
  `SecretFixtures` does not demand one.

`defineSecrets` throws on a malformed declaration, and the message names the secret and the problem. How long a `ttl` guard's lifetimes may run
against the root's `maxAgeMs` is [`CRYPTOGRAPHY.md`][c-7c] §7c's.

### Reading a secret in a config store

Put `secret("NAME")` in the mapping, and its `schema` in the schema at the same key:

```ts
import { createConfig } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { v } from "@y-core/forge/validation";
import { secret } from "./secrets";

const appKey = secret("APP_KEY");
const turnstileKey = secret("TURNSTILE_SECRET_KEY");
export const keys = createConfig({ appKey, turnstileKey }, v.object({ appKey: appKey.schema, turnstileKey: turnstileKey.schema }));

const ring = await importKeyRing(keys.get(c.env).appKey);
```

A provided secret resolves to its schema's output. **A root resolves to its two keys, the active one first, not to a ring**: `get` is
synchronous and a ring import is not, so pass the keys to `importKeyRing`, or to `importAuthKeyRing` for an `auth` root. `get` reads only the
Worker's env bindings. If a binding is absent or invalid, or a root's two slots are equal, it throws `Invalid environment:` naming the binding and
never its value, like any other schema failure.

### Keeping `wrangler.jsonc` in step with the declaration

Every environment in `wrangler.jsonc` lists the declared names under its own `secrets.required`, both slots of each root included and no
optional secret, and sets each root's selector in `vars`. `forge cf sync --commit` writes both ([`src/tooling/cf/README.md`][cf-secrets]),
and the forge gate fails a config that has drifted from the declaration ([`BUILD_TOOLING.md`][bt-2g] §2g).

### Giving tests a value for each secret

Keep test values in a committed `secrets.fixtures.ts` beside the declaration. `serveWorker`, `loadFixtureEnv` and `forge cf dev --tests` serve
them, so a test never reads a local value. Type the file from the declaration, so a missing name fails the type check:

```ts
// src/app/secrets.fixtures.ts — imported by tests and tooling only
import type { SecretFixtures } from "@y-core/forge/config";
import type { secrets } from "./secrets";

export const fixtures = {
  APP_KEY_A: "<64 hex characters>",
  APP_KEY_B: "<64 other hex characters>",
  AUTH_KEY_A: "<64 hex characters>",
  AUTH_KEY_B: "<64 other hex characters>",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
} satisfies SecretFixtures<typeof secrets.definitions>;
```

The fixture keeps Cloudflare's always-passes Turnstile testing secret, and you set the same value locally with `forge cf secret set`, which
accepts it despite the fixture ([`src/auth/README.md`][auth-turnstile]).

Check each value against its validator in a test. `checkSecretFixtures` names each name that fails, never its value:

```ts
import { checkSecretFixtures } from "@y-core/forge/config";
import { secrets } from "./secrets";
import { fixtures } from "./secrets.fixtures";

it("holds a valid fixture for every declared secret", () => {
  expect(checkSecretFixtures(secrets, fixtures).ok).toBe(true);
});
```

**Never import the fixtures from Worker code.** The gate fails a Worker module that does ([`BUILD_TOOLING.md`][bt-2g] §2g).

---

## Changing config in development

Put a dev-only change to config on your app's `#app/relax` pair ([`src/relax/README.md`][relax-readme]); `config` has no switch for it
([`BUILD_TOOLING.md`][bt-8a] §8a). Add a strict identity to `src/app/relax.strict.ts`:

```ts
// src/app/relax.strict.ts
export const patchConfig = <T>(config: T): T => config;
```

Give it a `typeof`-annotated twin in `src/app/relax.dev.ts`:

```ts
// src/app/relax.dev.ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";
import { patchConfig as strictPatchConfig } from "./relax.strict";

const devPatch = <T>(config: T): T => ({ ...config, apiUrl: "http://localhost:8787" });
export const patchConfig: typeof strictPatchConfig = whenArmed(isDevBuildArmed, devPatch, strictPatchConfig);
```

Then apply it as the last step of the schema:

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";
import { patchConfig } from "#app/relax";

const config = createConfig({ apiUrl: createEnvRef("API_URL") }, v.pipe(v.object({ apiUrl: v.string() }), v.transform(patchConfig)));
```

---

## Sharing a store without importing it

`registerConfig` and `retrieveConfig` associate a store with any host object. A module can then read config **by
reference**: it is a seam for your own modules, which read a store that another module registered.

```ts
import { registerConfig, resolveConfig, retrieveConfig } from "@y-core/forge/config";

registerConfig(hostObject, emailConfig);

// Elsewhere — no import of `emailConfig` needed.
const cfg = resolveConfig(retrieveConfig<EmailCfg>(hostObject), c.env);
```

If the store is missing, `resolveConfig` returns `undefined`, so it pairs with `retrieveConfig`, which may return `undefined`.
Entries are garbage-collected with their host, so there is no unregister. `createApp({ config })` registers its store on the app this way,
and the app resolves whichever store `retrieveConfig(app)` returns on each request.

---

## Testing against config

A store has no test seam: resolve it from a fixture `env`, so the test runs the same schema validation a deployed Worker does.

```ts
it("reads the API key", () => {
  const config = emailConfig.get({ RESEND_API_KEY: "test-key", EMAIL_FROM: "noreply@example.com" });
  expect(config.apiKey).toBe("test-key");
});
```

**Each `env` object resolves once and is then cached** (Gotchas), so a case that needs a different value passes a different `env` object.

---

## Gotchas

**Resolution is cached per distinct `env` object, not once per process** ([`BUILD_TOOLING.md`][bt-9] §9). The cache lives as long as the
isolate, not as long as a request.

**`createOptionalGroup` strips undeclared keys.** A group is projected out of an `env` carrying many unrelated bindings, so only keys named in
`entries` reach the parsed config.

**A schema failure throws; it does not return a `Result`** ([`FORGE_ERRORS.md`][fe-5e] §5e).

---

## See also

- [`src/app/README.md`][app-readme] — `validateBindings` and `validateEnv`, which enforce the generated binding schema on the first request
- [`src/validation/README.md`][validation-readme] — the schema facade every config is parsed through
- [`src/crypto/keyring/README.md`][keyring-rotate] — building a ring from a root's keys, and rotating them
- [`docs/BUILD_TOOLING.md`][bt-9] §9 — the two layers, how a store resolves, and when a group is required

[app-readme]: ../app/README.md
[auth-turnstile]: ../auth/README.md#challenging-bots-on-the-sign-in-and-sign-up-forms
[bt-2g]: ../../docs/BUILD_TOOLING.md#2g-createcloudflareworkersteps--the-fleet-preset
[bt-8a]: ../../docs/BUILD_TOOLING.md#8a-one-alias-pair-holds-every-relaxation
[bt-9]: ../../docs/BUILD_TOOLING.md#9-environment-configuration-in-two-layers
[bt-9a]: ../../docs/BUILD_TOOLING.md#9a-a-guards-configuration-is-a-required-group
[c-7c]: ../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[cf-first-run]: ../tooling/cf/README.md#first-run-after-cloning
[cf-secrets]: ../tooling/cf/README.md#keeping-secretsrequired-in-step-with-the-declaration
[fe-5e]: ../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[keyring-rotate]: ../crypto/keyring/README.md#rotating-the-roots-keys
[optional-group]: #turning-an-integration-off-until-configured
[relax-readme]: ../relax/README.md
[validation-readme]: ../validation/README.md
