import type { SecretFixtures } from "@y-core/forge/config";

import type { secrets } from "./secrets";

/** Test-only values for both slots of each key root; never a deployed key. */
export const fixtures = {
  APP_KEY_A: "3f0c2a8e5b7d4c1a9e6f8b2d7c5a3e1f4b6d8a0c2e4f6a8b0d2c4e6f8a0b2c4d",
  APP_KEY_B: "b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a4c6e8b0d2f4a6c8e0b2d4",
  AUTH_KEY_A: "9d1e3f5a7b9c1d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e",
  AUTH_KEY_B: "e7c5a3f1d9b7e5c3a1f9d7b5e3c1a9f7d5b3e1c9a7f5d3b1e9c7a5f3d1b9e7c5",
} satisfies SecretFixtures<(typeof secrets)["definitions"]>;
