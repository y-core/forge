import { defineReleaseConfig } from "../src/tooling/release/release";

export const releaseConfig = defineReleaseConfig({ gateCommand: ["bun", "run", "verify:scheduled"] });
