export type {
  ConfigContext,
  ConfigDescriptor,
  DeclaredEnv,
  DeclaredEnvName,
  DeclaredSecrets,
  EnvMapping,
  EnvRef,
  GuardAssertions,
  InferConfig,
  KeyDomain,
  ProvidedSecretDefinition,
  RootGuard,
  RootSecretDefinition,
  RootSlots,
  SecretBindingName,
  SecretBindingNames,
  SecretDefinition,
  SecretDefinitions,
  SecretFixtures,
  SecretRef,
  SecretsEnv,
  SecretValue,
  SecretValueState,
} from "./types";
export { Config, createConfig, env, optionalGroup, requiredGroup, resolveConfig } from "./config";
export { registerConfig, retrieveConfig } from "./registry";
export { checkSecretFixtures, defineSecrets, SECRET_ROOT_MAX_AGE_MS, secretBindingNames, secretValueStates } from "./secrets";
