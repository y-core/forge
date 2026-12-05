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
import { createConfig, env, optionalGroup, registerConfig, requiredGroup, resolveConfig, retrieveConfig } from "@y-core/forge/config";
```

---

## Getting started

Define a config once at module scope: an **env mapping** on the left, a schema on the right. Read it inside a handler from the Workers `env`.

```ts
import { createConfig, env } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

export const emailConfig = createConfig(
  { apiKey: env("RESEND_API_KEY"), fromAddress: env("EMAIL_FROM") },
  v.object({ apiKey: v.string(), fromAddress: v.pipe(v.string(), v.email()) }),
);

// Inside a loader, action, or middleware:
const { apiKey, fromAddress } = emailConfig.get(c.env);
```

`env("RESEND_API_KEY")` is a reference, not a read: it resolves to `rawEnv.RESEND_API_KEY` when `get` runs. A bare string in the mapping is used
verbatim, so a literal default can sit beside a binding.

---

## Choosing where a value belongs

Bindings, vars and secrets belong in `wrangler.jsonc`, and their schema is generated; site settings, feature flags and service groups belong in
a config store you write ([`BUILD_TOOLING.md`][bt-9] §9). `forge cf gen env` emits `env.schema.ts` from `wrangler.jsonc`, and
`validateBindings(EnvSchema)` enforces it on the first request. Wire the generator as a script and re-run it when bindings change:

```ts
// config/env.config.ts — hand-written policy, optional
import { defineEnvConfig } from "@y-core/forge/tooling/cf";

export default defineEnvConfig({
  optional: new Set(["RATE_LIMITER"]),
  refinements: { SESSION_SECRET: { minLength: 64 } },
});
```

The `Config` stores below then read vars that are already validated.

### Catching a mistyped `env()` name

**Once the generated module is in the program, every `env("…")` name is checked against its `Env`.** The module merges `Env` into this
namespace. A name that is not a declared var or secret then fails the type check at the `createConfig` call, and the error names it:

```ts
import { createConfig, env } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

createConfig({ origin: env("SITE_ORIGN") }, v.object({ origin: v.string() }));
// error TS2322: Type 'EnvRef<"SITE_ORIGN">' is not assignable to type 'EnvMapping<"ANALYTICS_ID" | "SITE_ORIGIN">'.
```

A binding name such as a KV namespace is refused the same way: `env()` reads a string, and a binding is not one. Until the generated module is
part of the program, any name is accepted.

### Reading a var set only in the dashboard

Keep a var that an operator sets in the Cloudflare dashboard out of `wrangler.jsonc`: its top-level `vars` overwrite that var on every deploy.
Declare the name in `optional` instead and regenerate, and `env()` then accepts it. `forge cf gen env` refuses a name that is in both:

```ts
// config/env.config.ts
import { defineEnvConfig } from "@y-core/forge/tooling/cf";

export default defineEnvConfig({ optional: new Set(["ANALYTICS_ID"]) });
```

```ts
import { createConfig, env } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const analyticsConfig = createConfig({ siteId: env("ANALYTICS_ID") }, v.object({ siteId: v.optional(v.string()) }));
```

The generated `Env` types it as an optional string. Write the schema so that it allows the value to be absent, or wrap it in
[`optionalGroup`][optional-group].

---

## Grouping related variables

Mappings nest, so a config can carry structure the environment does not.

```ts
import { createConfig, env } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const siteConfig = createConfig(
  { site: { name: env("SITE_NAME"), debug: env("DEBUG") }, email: { from: env("EMAIL_FROM") } },
  v.object({
    site: v.object({ name: v.string(), debug: v.pipe(v.string(), v.transform((s) => s === "true")) }),
    email: v.object({ from: v.pipe(v.string(), v.email()) }),
  }),
);

const { site, email } = siteConfig.get(c.env);
```

---

## Turning an integration off until configured

An analytics or email integration that is half-configured is worse than one that is off. `optionalGroup` collapses a whole block to `null` when a
required key is absent. The calling code then branches once on `null` instead of checking each field.

```ts
import { optionalGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const schema = v.object({
  analytics: optionalGroup({ siteId: v.string(), host: v.string() }, { required: ["siteId"], defaults: { host: "analytics.example.com" } }),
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

Use `requiredGroup` when the absence of the group removes a guard instead of a feature: a bot check, a signing key or a webhook secret
([`BUILD_TOOLING.md`][bt-9a] §9a). If you write `...(config.turnstile ? { turnstile: … } : {})` against an optional group instead, a missing
key registers the route with no bot guard.

```ts
import { requiredGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const schema = v.object({
  turnstile: requiredGroup({ secretKey: v.string(), siteKey: v.string() }),
});

// TURNSTILE_SECRET_KEY absent → throws `Invalid environment: turnstile.secretKey: missing`
```

The error names the key, not only the group. It surfaces through the app's error boundary as a 500 on the **first** request and on every request
after it. `defaults` works as it does on `optionalGroup`. There is no `required` option, because every key is required.

Absence is defined the same way: a key that holds `""` is reported `missing`, and a `defaults` entry fills it:

```ts
import { requiredGroup } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const turnstile = requiredGroup(
  { secretKey: v.pipe(v.string(), v.minLength(32)), siteKey: v.string() },
  { defaults: { siteKey: "1x00000000000000000000AA" } },
);

// TURNSTILE_SITE_KEY="" → siteKey resolves to the default, not to ""
```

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
import { createConfig, env } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";
import { patchConfig } from "#app/relax";

const config = createConfig({ apiUrl: env("API_URL") }, v.pipe(v.object({ apiUrl: v.string() }), v.transform(patchConfig)));
```

---

## Sharing a store without importing it

`registerConfig` and `retrieveConfig` associate a store with any host object through a module-private `WeakMap`. A module can then read config **by
reference**: it is a seam for your own modules, which read a store that another module registered.

```ts
import { registerConfig, resolveConfig, retrieveConfig } from "@y-core/forge/config";

registerConfig(hostObject, emailConfig);

// Elsewhere — no import of `emailConfig` needed.
const cfg = resolveConfig(retrieveConfig<EmailCfg>(hostObject), c.env);
```

If the store is missing, `resolveConfig` returns `{}` cast to the config type, so it pairs with `retrieveConfig`, which may return `undefined`.
Entries are garbage-collected with their host, so there is no unregister.

`InferConfig<E>` extracts the resolved type from a record carrying a `Config` field, for code that reads config off an env-shaped object.

---

## Testing against config

`seed` injects a fixed config and skips env resolution entirely; `reset` clears it.

```ts
beforeEach(() => emailConfig.reset());

it("uses the seeded value", () => {
  emailConfig.seed({ apiKey: "test-key", fromAddress: "noreply@example.com" });
  expect(emailConfig.get({}).apiKey).toBe("test-key");
});
```

**Cases that pass different `env` objects need no `reset()` between them**, because of the per-`env` cache in Gotchas. Call `reset()` to
clear a `seed()`, or to force re-resolution for the same `env`.

---

## Gotchas

**Resolution is cached per distinct `env` object, not once per process** ([`BUILD_TOOLING.md`][bt-9] §9). The cache lives as long as the
isolate, not as long as a request.

**`optionalGroup` strips undeclared keys.** A group is projected out of an `env` carrying many unrelated bindings, so only keys named in `entries`
reach the parsed config.

**A schema failure throws; it does not return a `Result`** ([`FORGE_ERRORS.md`][fe-5e] §5e).

---

## See also

- [`src/app/README.md`][app-readme] — `validateBindings` and `validateEnv`, which enforce the generated binding schema on the first request
- [`src/validation/README.md`][validation-readme] — the schema facade every config is parsed through
- [`docs/BUILD_TOOLING.md`][bt-9] §9 — the two layers, how a store resolves, and when a group is required

[app-readme]: ../app/README.md
[bt-8a]: ../../docs/BUILD_TOOLING.md#8a-one-alias-pair-holds-every-relaxation
[bt-9]: ../../docs/BUILD_TOOLING.md#9-environment-configuration-in-two-layers
[bt-9a]: ../../docs/BUILD_TOOLING.md#9a-a-guards-configuration-is-a-required-group
[fe-5e]: ../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[optional-group]: #turning-an-integration-off-until-configured
[relax-readme]: ../relax/README.md
[validation-readme]: ../validation/README.md
