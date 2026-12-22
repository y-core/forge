---
title: Typed Environment Configuration
description: "Maps raw Worker bindings to a validated config object that resolves on first access and caches per env object."
audience: consumer
---

# `@y-core/forge/config`

Use this subpath to map a Worker's env bindings onto a typed, validated config object, and to declare the app's secrets.

```ts
import { createConfig, createEnvRef, defineSecrets } from "@y-core/forge/config";
```

## Getting started

Define a config once at module scope, with an env mapping and a schema, and read it from the Workers `env`:

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

export const emailConfig = createConfig(
  { apiKey: createEnvRef("RESEND_API_KEY"), fromAddress: createEnvRef("EMAIL_FROM") },
  v.object({ apiKey: v.string(), fromAddress: v.pipe(v.string(), v.email()) }),
);

const { apiKey, fromAddress } = emailConfig.get(c.env); // in a loader, action, or middleware
```

`createEnvRef("NAME")` resolves when `get` runs. A bare string in the mapping is used as written, so a literal default can sit beside a binding.
Mappings nest, so a config can group values the environment keeps flat.

## Choosing where a value belongs

Bindings, vars and secret names go in `wrangler.jsonc`, and `forge cf gen env` generates their schema. Site settings, feature flags and service
groups go in a config store you write ([`BUILD_TOOLING.md`](../../docs/BUILD_TOOLING.md#9-environment-configuration-in-two-layers) §9). Tune the
generator in `config/env.config.ts`:

```ts
// config/env.config.ts — hand-written policy, optional
import { defineEnvConfig } from "@y-core/forge/tooling/cf";

export const envConfig = defineEnvConfig({ optional: new Set(["RATE_LIMITER", "ANALYTICS_ID"]), refinements: { ANALYTICS_ID: { minLength: 8 } } });
```

Once the generated module is in the program, a `createEnvRef` name that is not a declared var or secret fails the type check at `createConfig`.

To read a var set only in the Cloudflare dashboard, keep it out of `wrangler.jsonc`, whose `vars` overwrite it on every deploy. List it in
`optional` instead, as `ANALYTICS_ID` above, and write a schema that allows it to be absent.

## Turning an integration off until configured

`createOptionalGroup` collapses a block to `null` when a required key is absent, so the caller branches once:

```ts
import { createOptionalGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const schema = v.object({
  analytics: createOptionalGroup({ siteId: v.string(), host: v.string() }, { required: ["siteId"], defaults: { host: "analytics.example.com" } }),
}); // SITE_ID absent → analytics is null
```

`required` names the keys that make the integration viable, or `"all"`. `defaults` fills the rest. Declare any other key that may be absent
`v.optional(…)`. A key holding `""` counts as absent.

## Insisting an integration is configured

Use `createRequiredGroup(entries, { defaults })` when a missing group would remove a guard, such as a bot check or a webhook secret
([`BUILD_TOOLING.md`](../../docs/BUILD_TOOLING.md#9a-a-guards-configuration-is-a-required-group) §9a).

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

- A `root` is a key forge derives signing and sealing keys from. It lives in two slots, `APP_KEY_A` and `APP_KEY_B`, and the var `APP_KEY_ACTIVE`
  names the active one. `guards` lists what its next rotation waits on
  ([`src/crypto/keyring/README.md`](../crypto/keyring/README.md#rotating-the-roots-keys)). Import each `ttl` lifetime from the constant that sets
  it. Leave `swept` and `reindexed` out until a sweep or re-index has finished; each maps a Worker's script name to an ISO-8601 instant.
- A `provided` secret is a value someone else issues. `source` says where to get it, and `schema` checks it. `host` names the provider's hostname,
  so `forge cf secret status` prints the egress step your workspace needs
  ([`src/tooling/cf/README.md`](../tooling/cf/README.md#first-run-after-cloning)). `optional: true` lets the app run without it: an unset value
  resolves to `undefined`, and the name stays out of a deployed block's `secrets.required`.

How long a `ttl` lifetime may be against the root's `maxAgeMs` is
[`CRYPTOGRAPHY.md`](../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard) §7c's.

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

A root resolves to its two keys, active first, not to a ring. Pass them to `importKeyRing`, or to `importAuthKeyRing` for an `auth` root.

### Keeping `wrangler.jsonc` in step with the declaration

Run `forge cf sync --commit` to write each environment's `secrets.required` and each root's selector var
([`src/tooling/cf/README.md`](../tooling/cf/README.md#keeping-secretsrequired-in-step-with-the-declaration)).

### Giving tests a value for each secret

Keep test values in a committed `secrets.fixtures.ts` beside the declaration. `serveWorker`, `loadFixtureEnv` and `forge cf dev --tests` serve them.
Type the file from the declaration, so a missing name fails the type check:

```ts
// src/app/secrets.fixtures.ts — imported by tests and tooling only
import type { SecretFixtures } from "@y-core/forge/config";
import type { secrets } from "./secrets";

export const fixtures = {
  APP_KEY_A: "<64 hex characters>", APP_KEY_B: "<64 other hex characters>",
  AUTH_KEY_A: "<64 hex characters>", AUTH_KEY_B: "<64 other hex characters>",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
} satisfies SecretFixtures<typeof secrets.definitions>;
```

Check the values in a test: `expect(checkSecretFixtures(secrets, fixtures).ok).toBe(true)`.

## Changing config in development

Put a dev-only change on your app's `#app/relax` pair ([`src/relax/README.md`](../relax/README.md)), exporting `patchConfig`, and apply it as the
schema's last step:

```ts
import { createConfig, createEnvRef } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";
import { patchConfig } from "#app/relax";

const config = createConfig({ apiUrl: createEnvRef("API_URL") }, v.pipe(v.object({ apiUrl: v.string() }), v.transform(patchConfig)));
```

## Sharing a store without importing it

`registerConfig(hostObject, store)` associates a store with a host object; elsewhere, `resolveConfig(retrieveConfig<Cfg>(hostObject), c.env)` reads
it, or `undefined`. `createApp({ config })` registers its store this way.

## Gotchas

- Resolution is cached per `env` object for the isolate's life. In a test, call `store.get({ … })` with a fresh fixture `env` per value.
- `createOptionalGroup` strips undeclared keys, so only keys named in its entries reach the parsed config.

## See also

- [`docs/BUILD_TOOLING.md`](../../docs/BUILD_TOOLING.md#9-environment-configuration-in-two-layers) §9 — the two layers, and when a group is required
