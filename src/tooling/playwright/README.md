---
title: The Fleet's Shared Playwright Pieces
description: "Reads the devctl Playwright servers off the environment and builds the Chromium, Firefox, WebKit and workerd projects the gate's rows select."
audience: consumer
---

# `@y-core/forge/tooling/playwright`

Your app's `playwright.config.ts` reads the same servers off the same variables as every other forge app's. It declares the same Chromium,
Firefox, WebKit and workerd projects, and it tells a workerd-only run apart by its argv. This subpath holds those pieces, so the project names stay
the ones `browserStep`, `crossEngineStep` and `workerdStep` pass to `--project`. What is your app's own stays in its config: the `webServer`, setup
projects, timeouts, viewport and reporters.

```ts
import { chromiumProject, playwrightServers } from "@y-core/forge/tooling/playwright";
```

## Getting started

```ts
import { defineConfig } from "@playwright/test";
import {
  chromiumProject,
  crossEngineProjects,
  playwrightServers,
  runsOnlyWorkerd,
  workerdProject,
} from "@y-core/forge/tooling/playwright";

const { maxClients, compat } = playwrightServers(process.env);
const SITE_USE = { baseURL: "https://127.0.0.1:8788", ignoreHTTPSErrors: true };
const BROWSER_SET = { testDir: "tests/browser", testMatch: "**/*.browser.ts" };

export default defineConfig({
  // A worker past the server's client limit queues at connect rather than running.
  workers: maxClients,
  projects: [
    chromiumProject(SITE_USE, BROWSER_SET),
    ...crossEngineProjects(compat, SITE_USE, BROWSER_SET),
    workerdProject(),
  ],
  ...(runsOnlyWorkerd(process.argv) ? {} : { webServer: { command: "bun run dev", port: 8788 } }),
});
```

---

## Connecting to the Playwright servers

**`playwrightServers(env)` throws when `PW_TEST_CONNECT_WS_ENDPOINT` is unset or empty, and when `PLAYWRIGHT_SERVER_MAX_CLIENTS` is not a positive
integer.** It returns that limit as `maxClients`. It also returns `compat`: the connection to `PLAYWRIGHT_COMPAT_WS_ENDPOINT`, carrying
`PW_TEST_CONNECT_EXPOSE_NETWORK` and `PW_TEST_CONNECT_HEADERS`. `compat` is `undefined` when the compat server is not named. When it is named, a
`PW_TEST_CONNECT_HEADERS` that is set but is not a JSON object of string values throws too. A project's `connectOptions` replaces Playwright's own
connection whole, which is why the compat connection restates both. An app whose specs share one dev server passes `workers: 1` itself instead of
`maxClients`.

---

## Choosing which browsers run

**`chromiumProject(use, fields)`** is `Desktop Chrome` with `channel: "chromium"` — the full browser, never the default headless shell. The headless
shell resolves no CSS anchor positioning and answers a pointer leave differently. `use` lands on top of the device; `fields` adds `testDir`,
`testMatch`, `dependencies` and any other project field.

**`crossEngineProjects(compat, use, fields)`** is Firefox and WebKit on the compat connection, or `[]` when `compat` is `undefined`. The connection
is set last, so a `use` cannot point either engine back at the primary server.

---

## Running the workerd specs

**`workerdProject(fields)`** runs `tests/workerd/**/*.workerd.ts`. A file's tests run one at a time in one worker and share
its Worker, and files run side by side.

**`runsOnlyWorkerd(argv)`** returns `true` when `argv` names at least one `--project` and every one named — as `--project=workerd` or
`--project workerd` — is `workerd`. `webServer` is config-level in Playwright, so this is how a config skips a dev server that run has no use for.

---

## Gotchas

**The subpath resolves to a prebuilt `config.node.mjs`.** Playwright transpiles TypeScript only outside `node_modules`, so the `import` condition
names the bundle that `bun run gen:bundles` writes. The `types` condition names the source. `@playwright/test` stays external — the app's own
install is the one the projects are built from.

---

## See also

- [`docs/TEST_RUNNERS.md`][tr-1c] §1c and [§1f][tr-1f] — the browser set and the workerd set these projects run
- [`docs/NAMESPACES.md`][n-3c] §3c — why a Playwright config loads forge through a committed bundle
- [`src/tooling/gate/README.md`][gate-readme] — `browserStep`, `crossEngineStep` and `workerdStep`, the gate rows that select these projects

[gate-readme]: ../gate/README.md
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[tr-1c]: ../../../docs/TEST_RUNNERS.md#1c-the-browser-set
[tr-1f]: ../../../docs/TEST_RUNNERS.md#1f-the-workerd-set
