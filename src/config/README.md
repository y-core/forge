---
title: Typed Environment Configuration
description: "Maps raw Worker bindings to a validated config object that resolves on first access and caches per env object."
audience: consumer
---

# `@y-core/forge/config`

Raw Worker bindings arrive as a flat bag of strings with no shape and no guarantees. This namespace maps that bag into a structured object,
validates the result and caches it. A malformed environment then fails at the edge with a path-qualified error, instead of surfacing as
`undefined` deep inside a handler.

Use it when a value comes from the environment and the rest of your code should see it typed.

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

A production app has two layers, and they have different owners.

| Layer | Owns | Written by |
| --- | --- | --- |
| Bindings and vars — `KVNamespace`, `R2Bucket`, secrets | `wrangler.jsonc` | generated, never by hand |
| App config — site settings, feature flags, service groups | this namespace | you |

**Layer 1 is generated because `wrangler.jsonc` is already the source of truth.** `forge cf gen env` emits `env.schema.ts` from it, and
`validateBindings(EnvSchema)` enforces the result on the first request. Wire the generator as a script and re-run it when bindings change:

```ts
// config/env.config.ts — hand-written policy, optional
import { defineEnvConfig } from "@y-core/forge/tooling/cf";

export default defineEnvConfig({
  optional: new Set(["RATE_LIMITER"]),
  refinements: { SESSION_SECRET: { minLength: 64 } },
});
```

Layer 2, the `Config` stores below, then consumes vars that are already validated. It does not check again that a binding exists.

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

**A blank value is an absent one.** An unset Workers secret and an empty `.dev.vars` entry both arrive as `""`, and both count as absent. `0` and
`false` are values, and stay present.

---

## Insisting an integration is configured

`optionalGroup` is for a feature that may be off. Use `requiredGroup` when the absence of the group removes a guard instead of a feature: a bot
check, a signing key or a webhook secret. If a consumer writes `...(config.turnstile ? { turnstile: … } : {})` against an optional group and the
group gates to `null`, the route is registered with no bot guard, and nothing reports it.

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

requiredGroup({ secretKey: v.pipe(v.string(), v.minLength(32)), siteKey: v.pipe(v.string(), v.trim(), v.minLength(1)) });
```

---

## Changing config in development

Forge has no switch that rewrites config. A dev-only change is app content, so it goes on the app's single `#app/relax` pair
([src/relax/README.md][relax-readme], [NAMESPACES.md][ns-5i] §5i): whether a Worker can apply it is a fact of how it was
built. Add a strict identity to `src/app/relax.strict.ts`:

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
reference**, which is how `createApp({ config })` and `applyAssets` reach the app's config without importing it.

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

**Resolution is cached per distinct `env` object, not once per process.** The cache is a `WeakMap` keyed on `env` identity: each distinct `env`
resolves once, and a different `env` resolves independently. There is no first-env-wins behaviour. The cache lives as long as the V8 isolate,
not as long as a request.

**`optionalGroup` strips undeclared keys.** A group is projected out of an `env` carrying many unrelated bindings, so only keys named in `entries`
reach the parsed config.

**A schema failure throws; it does not return a `Result`.**

---

## See also

- [`src/app/README.md`][app-readme] — `validateBindings` and `validateEnv`, which enforce layer 1 on the first request
- [`src/validation/README.md`][validation-readme] — the schema facade every config is parsed through
- [`docs/SOURCE_OF_TRUTH.md`][sot-2f] §2f — why this README, and not a `docs/` document, owns the rulings above

[app-readme]: ../app/README.md
[ns-5i]: ../../docs/NAMESPACES.md#5i-dev-only-relaxations--a-relax-module-never-a-boolean-on-a-production-option
[optional-group]: #turning-an-integration-off-until-configured
[relax-readme]: ../relax/README.md
[sot-2f]: ../../docs/SOURCE_OF_TRUTH.md#2f-the-prose-rows
[validation-readme]: ../validation/README.md
