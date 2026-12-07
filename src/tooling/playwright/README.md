---
title: The Fleet's Shared Playwright Pieces
description: "Reads the devctl Playwright servers off the environment and builds the Chromium, Firefox, WebKit and workerd projects the gate's rows select."
audience: consumer
---

# `@y-core/forge/tooling/playwright`

Your app's `playwright.config.ts` reads the same servers off the same variables as every other forge app's. It declares the same Chromium, Firefox,
WebKit and workerd projects, and it tells a workerd-only run apart by its argv. This subpath holds those pieces, so the project names stay the ones
`createBrowserStep`, `createCrossEngineStep` and `createWorkerdStep` pass to `--project`. What is your app's own stays in its config: the rest of
the `webServer`, setup projects, timeouts, viewport and reporters.

```ts
import { createChromiumProject, readPlaywrightServers } from "@y-core/forge/tooling/playwright";
```

## Getting started

```ts
import process from "node:process";

import { defineConfig } from "@playwright/test";
import {
  createChromiumProject,
  createCrossEngineProjects,
  readPlaywrightServers,
  readTestServer,
  isWorkerdOnlyRun,
  createWorkerdProject,
} from "@y-core/forge/tooling/playwright";

const { maxClients, compat } = readPlaywrightServers(process.env);
const { command, port, ...SITE_USE } = readTestServer();
const BROWSER_SET = { testDir: "tests/browser", testMatch: "**/*.browser.ts" };

export default defineConfig({
  // A worker past the server's client limit queues at connect rather than running.
  workers: maxClients,
  projects: [
    createChromiumProject(SITE_USE, BROWSER_SET),
    ...createCrossEngineProjects(compat, SITE_USE, BROWSER_SET),
    createWorkerdProject(),
  ],
  ...(isWorkerdOnlyRun(process.argv) ? {} : { webServer: { command: `bun run build:assets && ${command}`, port } }),
});
```

---

## Connecting to the Playwright servers

**`readPlaywrightServers(env)` throws when `PW_TEST_CONNECT_WS_ENDPOINT` is unset or empty, and when `PLAYWRIGHT_SERVER_MAX_CLIENTS` is not a
positive integer.** It returns that limit as `maxClients`. It also returns `compat`: the connection to `PLAYWRIGHT_COMPAT_WS_ENDPOINT`, carrying
`PW_TEST_CONNECT_EXPOSE_NETWORK` and `PW_TEST_CONNECT_HEADERS`. `compat` is `undefined` when the compat server is not named. When it is named, a
`PW_TEST_CONNECT_HEADERS` that is set but is not a JSON object of string values throws too. A project's `connectOptions` replaces Playwright's own
connection whole, which is why the compat connection restates both. An app whose specs share one dev server passes `workers: 1` itself instead of
`maxClients`.

---

## Choosing which browsers run

**`createChromiumProject(use, fields)`** is `Desktop Chrome` with `channel: "chromium"` — the full browser, never the default headless shell. The
headless shell resolves no CSS anchor positioning and answers a pointer leave differently. `use` lands on top of the device; `fields` adds
`testDir`, `testMatch`, `dependencies` and any other project field.

**`createCrossEngineProjects(compat, use, fields)`** is Firefox and WebKit on the compat connection, or `[]` when `compat` is `undefined`. The
connection is set last, so a `use` cannot point either engine back at the primary server.

---

## Running the workerd specs

**`createWorkerdProject(fields)`** runs `tests/workerd/**/*.workerd.ts`. A file's tests run one at a time in one worker and share
its Worker, and files run side by side.

**`isWorkerdOnlyRun(argv)`** returns `true` when `argv` names at least one `--project` and every one named — as `--project=workerd` or
`--project workerd` — is `workerd`. `webServer` is config-level in Playwright, so this is how a config skips a dev server that run has no use for.

---

## Starting the test server

**`readTestServer(root)` reads the server `forge cf dev --tests` starts**, as in [Getting started](#getting-started). It returns `command`
(`forge cf dev --tests`), the `port` the `webServer` probes, `baseURL` (`https://127.0.0.1:8788` by default) and `ignoreHTTPSErrors: true`, since
wrangler serves https with its own self-signed certificate. Spread `baseURL` and `ignoreHTTPSErrors` into a project's `use`. The values come from
forge's `tests` profile and the `tests` section of `.forge/settings.json` under `root`, which defaults to the working directory
([`src/tooling/cf/README.md`][cf-fixtures]). For a settings file `forge cf dev` would refuse, it throws with `forge cf dev`'s own refusal.

**The browser opens the profile's origin, and the `webServer` probes the port served on.** Where `tests.origin` names a proxy's or tunnel's
origin, `baseURL` is that origin, the one `forge cf dev --tests` passes as `SITE_ORIGIN`, so a check of the request's `Origin` against it
passes. `port` stays the `tests.port` wrangler listens on.

`forge cf dev --tests` serves the values in your committed `secrets.fixtures.ts` and reads nothing under `.forge/secrets/`, so a clean checkout runs
the browser set with no setup, and no spec runs on a developer's own value.

**A launch script that starts `wrangler dev` itself takes the same values from `loadFixtureEnv`**, exported by `@y-core/forge/tooling/cf`. It
returns `env`, holding every fixture and each root's selector from the config's top-level `vars`, and `args`, an `--env-file` pair naming an empty
file, so no `.dev.vars` or `.env` supplies a value:

```ts
// scripts/observe.ts, run by Bun
import { loadFixtureEnv } from "@y-core/forge/tooling/cf";

const { env, args } = await loadFixtureEnv("wrangler.jsonc");
Bun.spawnSync(["bunx", "wrangler", "dev", ...args], { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
```

`loadFixtureEnv` throws on a missing fixture or a selector the config does not set, naming the key and never a value. Unlike `forge cf dev`, the
launch script does not arm the build.

---

## Gotchas

**The subpath resolves to a prebuilt `config.node.mjs`.** Playwright transpiles TypeScript only outside `node_modules`, so the `import` condition
names the bundle that `bun run gen:bundles` writes. The `types` condition names the source. `@playwright/test` stays external — the app's own
install is the one the projects are built from — and so does `valibot`, a forge dependency `readTestServer` validates the settings with.

**Your `playwright.config.ts` cannot import `loadFixtureEnv`.** Node loads the config, and `@y-core/forge/tooling/cf` is TypeScript that Node does
not load from `node_modules`. Call it from a script Bun runs.

---

## See also

- [`docs/TEST_RUNNERS.md`][tr-1c] §1c and [§1f][tr-1f] — the browser set and the workerd set these projects run
- [`docs/NAMESPACES.md`][n-3c] §3c — why a Playwright config loads forge through a committed bundle
- [`src/tooling/gate/README.md`][gate-readme] — `createBrowserStep`, `createCrossEngineStep` and `createWorkerdStep`, the gate rows that select
  these projects

[cf-fixtures]: ../cf/README.md#serving-the-committed-fixtures
[gate-readme]: ../gate/README.md
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[tr-1c]: ../../../docs/TEST_RUNNERS.md#1c-the-browser-set
[tr-1f]: ../../../docs/TEST_RUNNERS.md#1f-the-workerd-set
