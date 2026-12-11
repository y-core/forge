import type { SecretFixtures } from "@y-core/forge/config";

import type { secrets } from "./secrets";

/** Test-only values: both slots of the key root, and the client secret the spec registers the app with; never a deployed key. */
export const fixtures = {
  APP_KEY_A: "5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c",
  APP_KEY_B: "c8e0a2b4d6f8c0e2a4b6d8f0c2e4a6b8d0f2c4e6a8b0d2f4c6e8a0b2d4f6c8e0",
  AUTH_CLIENT_SECRET: "bm90ZXMtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk",
} satisfies SecretFixtures<(typeof secrets)["definitions"]>;
