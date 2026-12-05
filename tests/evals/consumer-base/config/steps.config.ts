import { fileURLToPath } from "node:url";

import { cloudflareWorkerSteps, commentBudgetStep, defineSteps, mergeTiers } from "@y-core/forge/tooling/gate";
import { wardenAppSteps } from "@y-core/forge/warden/steps";

import pkg from "../package.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export default defineSteps({
  tiers: mergeTiers(
    mergeTiers(
      cloudflareWorkerSteps({ root: ROOT, workerConfig: "wrangler.jsonc", assetConfig: "config/assets.config.ts", db: true, warden: true }),
      wardenAppSteps({ root: ROOT, packageName: pkg.name }),
    ),
    { static: [commentBudgetStep({ root: ROOT, sources: ["src", "config"] })] },
  ),
});
