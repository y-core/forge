import { defineConfig } from "@playwright/test";

import {
  createChromiumProject,
  createCrossEngineProjects,
  enableLocalOrigins,
  readPlaywrightServers,
  createWorkerdProject,
  isWorkerdOnlyRun,
} from "./src/tooling/playwright/config.ts";

const { maxClients } = readPlaywrightServers(process.env);
const local = enableLocalOrigins(process.env);
const BROWSER_SET = { testMatch: "src/**/*.browser.ts", fullyParallel: true };

// Measured: the fastest limits for the push rows that passed three times in a row under 85% of the memory limit.
const ENGINE_WORKERS = 2;
const WORKERD_WORKERS = 3;

export default defineConfig({
  testDir: ".",
  testIgnore: "**/.claude/**",
  globalSetup: "./tests/workerd/tmp.setup.ts",
  workers: Math.max(maxClients, ENGINE_WORKERS + ENGINE_WORKERS + WORKERD_WORKERS),
  reporter: "list",
  projects: [
    // A worker past the server's client limit queues at connect rather than running.
    createChromiumProject({ connectOptions: local.connectOptions }, { ...BROWSER_SET, workers: maxClients }),
    ...createCrossEngineProjects(local.compat, {}, { ...BROWSER_SET, grep: /@cross-engine/, workers: ENGINE_WORKERS }),
    createWorkerdProject({
      testDir: ".",
      testMatch: "tests/workerd/**/*.workerd.ts",
      workers: isWorkerdOnlyRun(process.argv) ? maxClients : WORKERD_WORKERS,
    }),
  ],
});
