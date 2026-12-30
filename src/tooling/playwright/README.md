---
title: The Fleet's Shared Playwright Pieces
description: "Reads the devctl Playwright servers off the environment and builds the Chromium, Firefox, WebKit and workerd projects the gate's rows select."
audience: consumer
---

# `@y-core/forge/tooling/playwright`

Use this subpath in your app's `playwright.config.ts` to read the devctl Playwright servers and declare the projects that the gate's
`createBrowserStep`, `createCrossEngineStep`, `createWorkerdStep` and `createPlaywrightSetStep` select. Timeouts, viewport, reporters, worker limits
and setup projects stay in your config.

```ts
import { createChromiumProject, enableLocalOrigins, readPlaywrightServers } from "@y-core/forge/tooling/playwright";
```

## Getting started

```ts
import process from "node:process";

import { defineConfig } from "@playwright/test";
import { createChromiumProject, createCrossEngineProjects, createWorkerdProject, isWorkerdOnlyRun } from "@y-core/forge/tooling/playwright";
import { readPlaywrightServers, readTestServer } from "@y-core/forge/tooling/playwright";

const { maxClients, compat } = readPlaywrightServers(process.env);
const { command, port, reuseExistingServer, ...siteUse } = readTestServer();
const BROWSER_SET = { testDir: "tests/browser", testMatch: "**/*.browser.ts" };

export default defineConfig({
  // A worker past the server's client limit queues at connect rather than running.
  workers: maxClients,
  projects: [
    createChromiumProject(siteUse, BROWSER_SET),
    ...createCrossEngineProjects(compat, siteUse, BROWSER_SET),
    createWorkerdProject(),
  ],
  ...(isWorkerdOnlyRun(process.argv) ? {} : { webServer: { command: `bun run build:assets && ${command}`, port, reuseExistingServer } }),
});
```

## Connecting to the Playwright servers

`readPlaywrightServers(env)` reads the primary server's client limit and the compat server's connection. An app whose specs share one dev
server passes `workers: 1` instead of `maxClients`.

The gate loads your config with `FORGE_PLAYWRIGHT_PROBE=1` set, and `readPlaywrightServers` and `enableLocalOrigins` then return placeholders
instead of throwing. Skip any variable your own config requires while `isPlaywrightProbe(process.env)` is true.

## Running one project alone

`webServer` is config-level in Playwright, so `isWorkerdOnlyRun(process.argv)` skips a dev server that a run of only the workerd set
([`TEST_RUNNERS.md`][tr-1f] §1f) does not need. `isProjectOnlyRun(process.argv, "integration")` is the same test for a project of your own,
such as one that starts other servers than the browser set.

## Starting the test server

`readTestServer(root)` returns the `command` that runs `forge cf dev --tests` from the root's own `node_modules/.bin/forge`. It also returns
the `port` the `webServer` probes, `reuseExistingServer: false` for the `webServer`, and the `baseURL` and `ignoreHTTPSErrors` to spread into a
project's `use`. The values come from forge's `tests` profile, the `tests` section of `.forge/settings.json`
([`src/tooling/cf/README.md`][cf-fixtures]) and the wrangler config's `dev` block beside `root`. It throws where `forge cf dev --tests` would
refuse, such as a `tests` port the `dev` profile holds. To serve one origin of a multi-Worker run, pass `{ origin, port }` as the second
argument: `command` carries them as `--origin` and `--port`, and the port is checked as `forge cf dev --tests` checks it.

Pass `reuseExistingServer` through as it is ([`TESTING.md`][t-6d] §6d).

For a root other than the config's directory, pass the same absolute path to `readTestServer` and as the `webServer`'s or `LocalOrigin`'s
`cwd`. A relative path resolves against different directories in the two places. For an in-app fixture with no install of its own, also pass
`{ forgeRoot }` naming the app's root: `command` runs that root's `forge`, while the config and settings are still read beside the fixture.

Declare each var a spec needs under `env.test.vars` of your wrangler config. The server starts on a cleared state directory, so seed it from a
`globalSetup` that runs `forge db … --tests`.

A launch script that starts `wrangler dev` itself takes the same values from `loadFixtureEnv` in `@y-core/forge/tooling/cf`:

```ts
// scripts/observe.ts, run by Bun
import { loadFixtureEnv } from "@y-core/forge/tooling/cf";

const { env, args } = await loadFixtureEnv("wrangler.jsonc");
Bun.spawnSync(["bunx", "wrangler", "dev", ...args], { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
```

Unlike `forge cf dev`, the launch script does not arm the build.

## Serving several Workers on their own hosts

`enableLocalOrigins(env, origins, { registry })` lets the remote browser reach several Workers served in this container, each on its own
`*.localhost` host. Use it when two Workers each set a `__Host-` cookie, or a passkey needs a host name. It returns `connectOptions` for the
Chromium project, `compat` for the cross-engine ones, and a `webServer` entry per origin:

```ts
import process from "node:process";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";
import { createChromiumProject, createCrossEngineProjects, enableLocalOrigins } from "@y-core/forge/tooling/playwright";
import { readPlaywrightServers, readTestServer } from "@y-core/forge/tooling/playwright";

const { maxClients } = readPlaywrightServers(process.env);
const appRoot = fileURLToPath(new URL(".", import.meta.url));
const authRoot = fileURLToPath(new URL("../auth", import.meta.url));
const app = { origin: "https://app.localhost:8788", port: 8788 };
const auth = { origin: "https://auth.localhost:8790", port: 8790 };
const origins = [
  { origin: app.origin, command: readTestServer(appRoot, app).command },
  { origin: auth.origin, command: readTestServer(authRoot, auth).command, cwd: authRoot },
];
const local = enableLocalOrigins(process.env, origins, { registry: true });
const siteUse = { baseURL: app.origin, ignoreHTTPSErrors: true };

export default defineConfig({
  workers: maxClients,
  projects: [
    createChromiumProject({ ...siteUse, connectOptions: local.connectOptions }),
    ...createCrossEngineProjects(local.compat, siteUse),
  ],
  webServer: local.webServer,
});
```

`{ registry: true }` gives every server one wrangler dev registry of the run's own, so Workers that find each other through it never dial a
stale entry ([`src/tooling/cf/README.md`][cf-run-override]).

## Gotchas

- Call `enableLocalOrigins` at the config's top level, never in `globalSetup`, which runs in a process the browser tunnel never reads.
- Importing this subpath loads `node:domain`, which keeps a later `wrangler` load from closing the browser. If your remote browser exposes a
  network and your config imports nothing else from here, import it anyway: `import "@y-core/forge/tooling/playwright";`.
- Your `playwright.config.ts` cannot import `loadFixtureEnv`, because node does not load `@y-core/forge/tooling/cf` from `node_modules`. Call it
  from a script Bun runs.

## See also

- [`TEST_RUNNERS.md`][tr-1c] §1c, [§1f][tr-1f] and [§1h][tr-1h] — the browser set, the workerd set and several Workers on `*.localhost`
- [`src/tooling/gate/README.md`][gate-readme] — the gate rows that select these projects

[t-6d]: ../../../warden/canon/apps/TESTING.md#6d-port-slots-declare-a-port-and-address
[cf-fixtures]: ../cf/README.md#serving-the-committed-fixtures
[cf-run-override]: ../cf/README.md#overriding-the-address-for-one-run
[gate-readme]: ../gate/README.md
[tr-1c]: ../../../docs/TEST_RUNNERS.md#1c-the-browser-set
[tr-1f]: ../../../docs/TEST_RUNNERS.md#1f-the-workerd-set
[tr-1h]: ../../../docs/TEST_RUNNERS.md#1h-several-workers-on-localhost-hosts
