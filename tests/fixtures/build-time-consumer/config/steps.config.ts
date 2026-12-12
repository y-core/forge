import { createCloudflareWorkerSteps, defineStepsConfig } from "@y-core/forge/tooling/gate";

export const stepsConfig = defineStepsConfig({ tiers: createCloudflareWorkerSteps({ db: true }) });
