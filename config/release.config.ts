/** The gate `forge release` runs before it commits and tags the release on `main` (BUILD_TOOLING §2a). */

import { defineReleaseConfig } from "../src/tooling/release/release";

export default defineReleaseConfig({ gateCommand: ["bun", "run", "verify:scheduled"] });
