import { fileURLToPath } from "node:url";

import { createCloudflareWorkerSteps, createCommentBudgetStep, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";
import { createWardenAppSteps } from "@y-core/forge/warden/steps";

import pkg from "../package.json" with { type: "json" };

const appRoot = fileURLToPath(new URL("..", import.meta.url));

export const stepsConfig = defineStepsConfig({
  tiers: mergeTiers(
    mergeTiers(
      createCloudflareWorkerSteps({
        root: appRoot,
        workerConfig: "wrangler.jsonc",
        assetConfig: "config/assets.config.ts",
        db: true,
        warden: true,
      }),
      createWardenAppSteps({ root: appRoot, packageName: pkg.name }),
    ),
    { static: [createCommentBudgetStep({ root: appRoot, sources: ["src", "config"] })] },
  ),
});
