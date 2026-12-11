import type { SecretFixtures } from "../../../../../src/config/types";
import type { secrets } from "./secrets";

/** Test-only values for both slots of each key root, served by `serveWorker`; never a deployed key. */
/* dead-code-allow: unused-export — loadSecretFixtures loads it by path */
export const fixtures = {
  APP_KEY_A: "825eb4d777eacc5cf9e8d7a917165f1d9ed6cf5a3c4b4dc5cf9a6ae7a9439abf",
  APP_KEY_B: "14482daeeee37c9e3d7842c3dd17f8ef2362725d19b1671456ef91d54f0f9639",
  AUTH_KEY_A: "498ae1e30c13cb1eadbdfa827f713182718490d3456b82030e2fac5665e36035",
  AUTH_KEY_B: "a7157faa508c2be6758a1fed4f04c47399920a1000386bad40850783daae9cdf",
} satisfies SecretFixtures<(typeof secrets)["definitions"]>;
