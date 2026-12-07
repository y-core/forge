import { defineConfig } from "@playwright/test";

import { createChromiumProject, createCrossEngineProjects, readPlaywrightServers, createWorkerdProject } from "./src/tooling/playwright/config.ts";

const { maxClients, compat } = readPlaywrightServers(process.env);
const BROWSER_SET = { testMatch: "src/**/*.browser.ts", fullyParallel: true };

export default defineConfig({
  testDir: ".",
  testIgnore: "**/.claude/**",
  globalSetup: "./tests/workerd/tmp.setup.ts",
  // A worker past the server's client limit queues at connect rather than running.
  workers: maxClients,
  reporter: "list",
  projects: [
    createChromiumProject({}, BROWSER_SET),
    ...createCrossEngineProjects(compat, {}, { ...BROWSER_SET, grep: /@cross-engine/, workers: 2 }),
    createWorkerdProject({ testDir: ".", testMatch: "tests/workerd/**/*.workerd.ts" }),
  ],
});
