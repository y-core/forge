---
title: The Fleet's Shared Playwright Pieces
description: "Reads the devctl Playwright servers off the environment and builds the Chromium, Firefox, WebKit and workerd projects the gate's rows select."
audience: consumer
---

# `@y-core/forge/tooling/playwright`

Your app's `playwright.config.ts` reads the same servers off the same variables as every other forge app's. It declares the same Chromium, Firefox,
WebKit and workerd projects, and it tells a run of one project apart by its argv. This subpath holds those pieces, so the project names stay the
ones `createBrowserStep`, `createCrossEngineStep` and `createWorkerdStep` pass to `--project`. What is your app's own stays in its config: the rest
of the `webServer`, setup projects, timeouts, viewport and reporters.

```ts
import { createChromiumProject, enableLocalOrigins, readPlaywrightServers } from "@y-core/forge/tooling/playwright";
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
const { command, port, ...siteUse } = readTestServer();
const BROWSER_SET = { testDir: "tests/browser", testMatch: "**/*.browser.ts" };

export default defineConfig({
  // A worker past the server's client limit queues at connect rather than running.
  workers: maxClients,
  projects: [
    createChromiumProject(siteUse, BROWSER_SET),
    ...createCrossEngineProjects(compat, siteUse, BROWSER_SET),
    createWorkerdProject(),
  ],
  ...(isWorkerdOnlyRun(process.argv) ? {} : { webServer: { command: `bun run build:assets && ${command}`, port } }),
});
```

---

## Connecting to the Playwright servers

**`readPlaywrightServers(env)` reads the primary server's client limit and the compat server's connection off the devctl variables.** A
project's `connectOptions` replaces Playwright's own connection whole, so the compat connection restates the exposed network and the headers the
primary one carries. An app whose specs share one dev server passes `workers: 1` itself instead of `maxClients`.

**With `FORGE_PLAYWRIGHT_PROBE` set to `1`, `readPlaywrightServers` and `enableLocalOrigins` never throw for a missing variable.** Both return
placeholder connections and a compat server. `enableLocalOrigins` installs no lookup and claims no registry, though it still checks its origins.
The gate sets the flag while it reads the config's projects, so any other variable your config requires must also be optional under it.
`isPlaywrightProbe(env)` reads the flag, so a config can skip its own required variable while the gate reads it:

```ts
import process from "node:process";

import { isPlaywrightProbe } from "@y-core/forge/tooling/playwright";

const probe = isPlaywrightProbe(process.env);
const apiToken = probe ? "" : process.env.API_TOKEN;
if (apiToken === undefined) throw new Error("API_TOKEN is required");
```

**Importing this subpath loads `node:domain`.** Playwright loads the config in every worker before any browser connects. When `wrangler` loads
`node:domain` later, as `serveWorker` does, the tunnel's first request closes the browser. Any remote browser that exposes a network through
`connectOptions` or `PW_TEST_CONNECT_EXPOSE_NETWORK` has that tunnel. If your remote browser exposes a network and your config imports nothing
else from this subpath, import it anyway: `import "@y-core/forge/tooling/playwright";`.

---

## Choosing which browsers run

**Chromium runs as the full browser, never the default headless shell**, which resolves no CSS anchor positioning and answers a pointer leave
differently. Firefox and WebKit run on the compat server, and only when one is named; a project's own `use` cannot point either back at the
primary server.

---

## Running one project alone

**`createWorkerdProject`** runs the workerd set ([`docs/TEST_RUNNERS.md`][tr-1f] §1f). `webServer` is config-level in Playwright, so
`isWorkerdOnlyRun(process.argv)` is how a config skips a dev server a run of only that set has no use for. It reads every name a `--project`
takes, so `--project workerd chromium` still starts the server.

**`isProjectOnlyRun(process.argv, name)` is the same test for any project of your app's own**, such as an `integration` project whose run starts
other servers than the browser set. It reads each `--project` value as Playwright does: whole, so `--project=a,b` names one project called `a,b`,
and case-insensitively, so `--project=Integration` selects `integration`. A value holding `*` is a pattern Playwright matches against every
project's name, and argv alone cannot tell which other projects it selects, so a run naming one answers `false` and starts the server:

```ts
import process from "node:process";

import { defineConfig } from "@playwright/test";
import { isProjectOnlyRun, readTestServer } from "@y-core/forge/tooling/playwright";

const { command, port } = readTestServer();
const integrationServer = { command: "bun run scripts/integration-server.ts", port: 8800 };

export default defineConfig({
  webServer: isProjectOnlyRun(process.argv, "integration") ? integrationServer : { command, port },
});
```

---

## Starting the test server

**`readTestServer(root)` reads the server `forge cf dev --tests` starts**, as in [Getting started](#getting-started). It returns `command`
(`forge cf dev --tests`, run by the root's own forge), the `port` the `webServer` probes, `baseURL` (`https://127.0.0.1:8788` by default) and
`ignoreHTTPSErrors: true`, since wrangler serves https with its own self-signed certificate. Spread `baseURL` and `ignoreHTTPSErrors` into a
project's `use`. The values come from forge's `tests` profile and the `tests` section of `.forge/settings.json` under `root`, which defaults to the
working directory ([`src/tooling/cf/README.md`][cf-fixtures]). For a settings file `forge cf dev` would refuse, it throws with `forge cf dev`'s own
refusal.

**`command` runs the root's own `node_modules/.bin/forge`**, the link `bun i` makes and `dev:forge` keeps, never the forge `bun run` put first
on `PATH`. It names it by its absolute path, quoted for the shell `webServer` runs it in, so a root whose path holds a space still runs. The
server still runs in the root, where `forge cf dev` reads the wrangler config, so for a root other than the config's, also pass it as the
`webServer`'s or `LocalOrigin`'s `cwd`. Pass one absolute path to both: `readTestServer` resolves a relative root against the working directory,
while Playwright resolves `cwd` against the config file's directory, so one relative string names two directories when a run starts elsewhere,
as with `playwright test -c apps/site/playwright.config.ts`. Append `--origin … --port …` to serve one origin of a multi-Worker run.

**The browser opens the profile's origin, and the `webServer` probes the port served on.** Where `tests.origin` names a proxy's or tunnel's
origin, `baseURL` is that origin, the one `forge cf dev --tests` passes as `SITE_ORIGIN`, so a check of the request's `Origin` against it
passes. `port` stays the `tests.port` wrangler listens on.

`forge cf dev --tests` serves the committed `env.test` of your wrangler config with the values in your committed `secrets.fixtures.ts`, and reads
nothing under `.forge/secrets/`, so a clean checkout runs the browser set with no setup, and no spec runs on a developer's own value. Declare each
var a spec needs under `env.test.vars`: the `tests` section of `.forge/settings.json` takes no `env` or `vars`, and the server takes no `--var`
([`src/tooling/cf/README.md`][cf-fixtures]). The server starts on a state directory cleared first, so seed it after it starts, from a
`globalSetup` that runs `forge db … --tests`.

**A launch script that starts `wrangler dev` itself takes the same values from `loadFixtureEnv`**, exported by `@y-core/forge/tooling/cf`. It
returns `env`, holding every fixture and each root's selector from the config's `env.test.vars`, or its top-level `vars` where it declares no
`env.test`, and `args`: an `--env-file` pair naming an empty file, so no `.dev.vars` or `.env` supplies a value, then `--env test` where the
config declares `env.test`, so `wrangler dev` serves the block the selectors came from:

```ts
// scripts/observe.ts, run by Bun
import { loadFixtureEnv } from "@y-core/forge/tooling/cf";

const { env, args } = await loadFixtureEnv("wrangler.jsonc");
Bun.spawnSync(["bunx", "wrangler", "dev", ...args], { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
```

`loadFixtureEnv` throws on a missing fixture or a selector the config does not set, naming the key and never a value. Unlike `forge cf dev`, the
launch script does not arm the build.

---

## Serving several Workers on their own hosts

**`enableLocalOrigins(env, origins, { registry })` lets the remote browser reach several Workers served in this container, each on its own
`*.localhost` host.** Two Workers that each set a `__Host-` cookie need two hosts, since cookies ignore ports, and a passkey RP ID cannot be an IP.
Each origin is a serialized `https://` origin on a `*.localhost` host, never bare `localhost`, with an explicit port, and no two share a host or a
port; anything else throws, naming the origin. It returns `connectOptions` for the Chromium project and `compat` for the cross-engine ones, each
exposing `<loopback>` so the browser tunnels loopback traffic back here, and a `webServer` entry per origin. It also resolves `localhost` and every
`*.localhost` name to loopback in this process, where Playwright's tunnel resolves them:

```ts
import process from "node:process";
import { fileURLToPath } from "node:url";

import { defineConfig } from "@playwright/test";
import {
  createChromiumProject,
  createCrossEngineProjects,
  enableLocalOrigins,
  readPlaywrightServers,
  readTestServer,
} from "@y-core/forge/tooling/playwright";

const { maxClients } = readPlaywrightServers(process.env);
const appRoot = fileURLToPath(new URL(".", import.meta.url));
const authRoot = fileURLToPath(new URL("../auth", import.meta.url));
const app = readTestServer(appRoot).command;
const auth = readTestServer(authRoot).command;
const local = enableLocalOrigins(
  process.env,
  [
    { origin: "https://app.localhost:8788", command: `${app} --origin https://app.localhost:8788 --port 8788` },
    { origin: "https://auth.localhost:8790", command: `${auth} --origin https://auth.localhost:8790 --port 8790`, cwd: authRoot },
  ],
  { registry: true },
);
const siteUse = { baseURL: "https://app.localhost:8788", ignoreHTTPSErrors: true };

export default defineConfig({
  workers: maxClients,
  projects: [
    createChromiumProject({ ...siteUse, connectOptions: local.connectOptions }),
    ...createCrossEngineProjects(local.compat, siteUse),
  ],
  webServer: local.webServer,
});
```

`forge cf dev --tests --origin … --port …` serves each Worker on the port its origin names and passes that origin as `SITE_ORIGIN`
([`src/tooling/cf/README.md`][cf-run-override]).

**Each origin may carry an `env` for its server, and `{ registry: true }` gives every server one `WRANGLER_REGISTRY_PATH` of the run's own**, so
Workers that find each other over wrangler's dev registry never dial a stale entry from a killed run. The directory lives under the system temp
directory. The runner names it in `FORGE_PLAYWRIGHT_REGISTRY`, which its workers inherit, and removes it when it exits. Setting
`WRANGLER_REGISTRY_PATH` in an origin's `env` while `registry` is on throws, naming the origin.

---

## Gotchas

**Call `enableLocalOrigins` at the config's top level, never in `globalSetup`.** Playwright loads the config in every worker process, and the
tunnel resolves names in the worker. `globalSetup` runs in another process, so a lookup it installs never reaches the tunnel.

**The projects are built from your app's own `@playwright/test`.** The subpath resolves to a prebuilt `config.node.mjs`
([`NAMESPACES.md`][n-3c] §3c) that leaves `@playwright/test` external.

**Your `playwright.config.ts` cannot import `loadFixtureEnv`.** Node loads the config, and `@y-core/forge/tooling/cf` is TypeScript that Node does
not load from `node_modules`. Call it from a script Bun runs.

---

## See also

- [`docs/TEST_RUNNERS.md`][tr-1c] §1c and [§1f][tr-1f] — the browser set and the workerd set these projects run
- [`docs/NAMESPACES.md`][n-3c] §3c — why a Playwright config loads forge through a committed bundle
- [`src/tooling/gate/README.md`][gate-readme] — `createBrowserStep`, `createCrossEngineStep` and `createWorkerdStep`, the gate rows that select
  these projects
- [`docs/TEST_RUNNERS.md`][tr-1h] §1h — several Workers on `*.localhost` hosts, and the canon ruling on their spelling

[cf-fixtures]: ../cf/README.md#serving-the-committed-fixtures
[cf-run-override]: ../cf/README.md#overriding-the-address-for-one-run
[gate-readme]: ../gate/README.md
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[tr-1c]: ../../../docs/TEST_RUNNERS.md#1c-the-browser-set
[tr-1f]: ../../../docs/TEST_RUNNERS.md#1f-the-workerd-set
[tr-1h]: ../../../docs/TEST_RUNNERS.md#1h-several-workers-on-localhost-hosts
