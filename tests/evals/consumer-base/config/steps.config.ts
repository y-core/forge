import { fileURLToPath } from "node:url";

import { createCloudflareWorkerSteps, createCommentBudgetStep, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";
import { createWardenAppSteps } from "@y-core/forge/warden/steps";

import pkg from "../package.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export default defineStepsConfig({
  tiers: mergeTiers(
    mergeTiers(
      createCloudflareWorkerSteps({ root: ROOT, workerConfig: "wrangler.jsonc", assetConfig: "config/assets.config.ts", db: true, warden: true }),
      createWardenAppSteps({ root: ROOT, packageName: pkg.name }),
    ),
    { static: [createCommentBudgetStep({ root: ROOT, sources: ["src", "config"] })] },
  ),
});
