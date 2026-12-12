import { defineConfig } from "@playwright/test";
import { createChromiumProject, isWorkerdOnlyRun, readPlaywrightServers } from "@y-core/forge/tooling/playwright";

const { maxClients } = readPlaywrightServers(process.env);

export default defineConfig({
  workers: maxClients,
  projects: isWorkerdOnlyRun(process.argv) ? [] : [createChromiumProject({}, { testMatch: "tests/**/*.browser.ts" })],
});
