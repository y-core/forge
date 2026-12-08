import { defineReleaseConfig } from "../src/tooling/release/release";

export default defineReleaseConfig({ gateCommand: ["bun", "run", "verify:scheduled"] });
