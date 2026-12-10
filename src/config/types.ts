import type { v } from "../validation/validation";

/** Reference to a named env var, produced by {@link createEnvRef} and resolved during mapping. @public */
export type EnvRef<K extends string = string> = { readonly __env: K };

/** A config mapping node: a literal string, an {@link EnvRef}, a {@link SecretRef}, or a nested record of mappings. @public */
export type EnvMapping<K extends string = string> =
  | string
  | EnvRef<K>
  | SecretRef
  | { readonly [key: string]: EnvMapping<K> | undefined; readonly __env?: never; readonly __secret?: never };

/** The Worker's env surface, which the module `forge cf gen env` writes merges into, so `createConfig` refuses an undeclared `createEnvRef()` name. @public */
export interface DeclaredEnv extends Record<never, never> {}

/** The names of `E`'s vars and secrets, never its bindings, or any string when `E` declares nothing. @internal */
export type EnvVarName<E> = [keyof E] extends [never]
  ? string
  : Extract<{ [K in keyof E]-?: NonNullable<E[K]> extends string | number | boolean ? K : never }[keyof E], string>;

/** A name `createEnvRef()` may reference in a config mapping: a var or secret of {@link DeclaredEnv}, or any string while nothing declares one. @public */
export type DeclaredEnvName = EnvVarName<DeclaredEnv>;

/** Describes how to build a config: env mapping and validation schema. @public */
export interface ConfigDescriptor<ConfigData, Keys extends string = string> {
  map: EnvMapping<Keys>;
  schema: v.BaseSchema<unknown, ConfigData, v.BaseIssue<unknown>>;
}

/** Which ring a key root is, `app` or `auth`, declared for forge's rotation tooling; the app's own code picks `importKeyRing` or `importAuthKeyRing`. @public */
export type KeyDomain = "app" | "auth";

/** Per deployed Worker script name, the ISO-8601 instant (with a zone) at which the app finished what a rotation guard waits on there. @public */
export type GuardAssertions = { readonly [scriptName: string]: string };

/** What a key root's rotation waits on: the TTLs of what it signs, the at-rest sweep, or a declared re-index of its pseudonyms. @public */
export type RootGuard =
  | { readonly kind: "ttl"; readonly ttlMs: readonly [number, ...number[]] }
  | { readonly kind: "at-rest"; readonly swept?: GuardAssertions }
  | { readonly kind: "pseudonym"; readonly reindexed?: GuardAssertions };

/** A slotted key root, held as `{NAME}_A` and `{NAME}_B` with the plain var `{NAME}_ACTIVE` selecting the active slot. @public */
export interface RootSecretDefinition {
  readonly kind: "root";
  readonly domain: KeyDomain;
  readonly guards: readonly [RootGuard, ...RootGuard[]];
  readonly maxAgeMs?: number;
}

/** A secret a provider issues, with one line saying where it comes from and the schema its value must pass. @public */
export interface ProvidedSecretDefinition<T = string> {
  readonly kind: "provided";
  readonly source: string;
  readonly schema: v.GenericSchema<string, T>;
  /** The hostname the app reaches the provider on at dev time, which `forge cf secret status` names in the egress step it prints. */
  readonly host?: string;
  /** Whether the secret may be absent: kept out of `secrets.required`, and an unset or `""` binding resolves to `undefined`. */
  readonly optional?: true;
}

/** One declared secret: a key root or a provided value. @public */
export type SecretDefinition = RootSecretDefinition | ProvidedSecretDefinition<unknown>;

/** Every secret an app declares, by binding name. @public */
export type SecretDefinitions = { readonly [name: string]: SecretDefinition };

/** A key root's two hex keys, the active slot first — what `importKeyRing` or `importAuthKeyRing` takes. @public */
export type RootSlots = readonly [active: string, inactive: string];

/** The value a declared secret resolves to: a root's {@link RootSlots}, or a provided secret's schema output. @public */
export type SecretValue<D extends SecretDefinition> = D extends RootSecretDefinition
  ? RootSlots
  : D extends ProvidedSecretDefinition<infer T>
    ? D extends { readonly optional: true }
      ? T | undefined
      : T
    : never;

/** Reference to a declared secret in a config mapping, carrying the schema its resolved value is listed under. @public */
export interface SecretRef<K extends string = string, T = unknown> {
  readonly __secret: K;
  readonly definition: SecretDefinition;
  readonly schema: v.GenericSchema<T, T>;
}

/** The env binding names a declaration holds: both slots of each root and each provided name. @public */
export type SecretBindingName<D extends SecretDefinitions> = {
  [K in keyof D & string]: D[K] extends RootSecretDefinition ? `${K}_A` | `${K}_B` : K;
}[keyof D & string];

type OptionalSecretName<D extends SecretDefinitions> = { [K in keyof D & string]: D[K] extends { readonly optional: true } ? K : never }[keyof D &
  string];

/** The env surface a declaration implies: each secret binding, an optional one possibly absent, and each root's `{NAME}_ACTIVE` selector var. @public */
export type SecretsEnv<D extends SecretDefinitions> = { readonly [N in Exclude<SecretBindingName<D>, OptionalSecretName<D>>]: string } & {
  readonly [N in OptionalSecretName<D>]?: string;
} & { readonly [K in keyof D & string as D[K] extends RootSecretDefinition ? `${K}_ACTIVE` : never]: "A" | "B" };

/** A test fixture value for every secret binding a declaration holds, so a missing one fails typecheck; an optional secret's may be left out. @public */
export type SecretFixtures<D extends SecretDefinitions> = { readonly [N in Exclude<SecretBindingName<D>, OptionalSecretName<D>>]: string } & {
  readonly [N in OptionalSecretName<D>]?: string;
};

/** What `defineSecrets` returns: the declarations, and `secret` building a {@link SecretRef} for a declared name. @public */
export interface DeclaredSecrets<D extends SecretDefinitions = SecretDefinitions> {
  readonly definitions: D;
  readonly secret: <K extends keyof D & string>(name: K) => SecretRef<K, SecretValue<D[K]>>;
}

/** The names a declaration puts in a wrangler environment, `required` secrets and root `selectors` vars, and the `optional` secrets it leaves out of `secrets.required`. @public */
export interface SecretBindingNames {
  readonly required: readonly string[];
  readonly optional: readonly string[];
  readonly selectors: readonly string[];
}

/** Whether one secret binding's local value is set and passes its check: a slot as a distinct hex key, a provided value its schema. @public */
export type SecretValueState = "ok" | "missing" | "invalid";
