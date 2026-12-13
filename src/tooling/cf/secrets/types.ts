import type { RootGuard, SecretDefinitions, SecretValueState } from "../../../config/types";
import type { CfApiClientError } from "../api/types";
import type { CfCredentialEnv } from "../types";

/** One way a wrangler config disagrees with the app's secrets declaration, in the block whose key prefix it names. @public */
export type SecretsConfigProblem =
  | { readonly kind: "no-secrets-block"; readonly prefix: string }
  | { readonly kind: "unrequired" | "undeclared" | "optional-required" | "var-shadows-secret"; readonly prefix: string; readonly name: string }
  | { readonly kind: "missing-slot"; readonly prefix: string; readonly root: string; readonly slot: string }
  | { readonly kind: "bad-selector"; readonly prefix: string; readonly selector: string };

/** A file beside a wrangler config that holds, or may hold, a secret value outside `.forge/secrets`. @public */
export type StraySecretFile =
  | { readonly file: string; readonly key: null; readonly reason: "dev-vars" | "secrets-local-json" | "env-unreadable" }
  | { readonly file: string; readonly key: string; readonly reason: "env-holds-slot" | "env-holds-secret" | "env-holds-var" };

/** Why a local secrets file under `.forge/secrets` cannot be used as it stands, naming the file and the key at fault. @internal */
export type LocalSecretsProblem =
  | { readonly kind: "loose-permissions"; readonly path: string; readonly mode: number }
  | { readonly kind: "undeclared-provided"; readonly path: string; readonly key: string }
  | { readonly kind: "malformed"; readonly path: string; readonly key: string | null }
  | { readonly kind: "tracked" | "unignored"; readonly path: string }
  | { readonly kind: "git-failed"; readonly path: string; readonly reason: string };

/** Why `adoptGeneratedSlot` wrote nothing: the slot holds a key, the key equals its sibling, or a local file is at fault. @internal */
export type LocalAdoptRefusal =
  | { readonly kind: "present"; readonly path: string }
  | { readonly kind: "equals-sibling"; readonly sibling: string }
  | { readonly kind: "problems"; readonly problems: readonly LocalSecretsProblem[] };

/** What `syncGenerated` left in `generated.json`: every slot value, and the names it generated and pruned. @internal */
export interface GeneratedSync {
  readonly values: Readonly<Record<string, string>>;
  readonly generated: readonly string[];
  readonly pruned: readonly string[];
}

/** One status row's state: a value's own, or why a root slot or a file needs a step. @public */
export type SecretStatusState =
  | SecretValueState
  | "generated-on-first-run"
  | "optional-absent"
  | "unbound"
  | "loose-permissions"
  | "undeclared"
  | "stray"
  | "unverified"
  | "stale"
  | "drift"
  | "tracked"
  | "unignored"
  | "git-failed";

/** The secret names the block `forge cf dev` serves lists in `secrets.required`, and whether that block is `env.dev` or `env.test`, which nothing deploys. @internal */
export interface ServedSecrets {
  readonly required: ReadonlySet<string>;
  readonly local: boolean;
}

/** One row of `forge cf secret status`: a secret binding or a file, its state and the steps that would make it ready. @public */
export interface SecretStatusRow {
  readonly name: string;
  readonly kind: "root" | "provided" | "file" | "deployed" | "config";
  readonly root: string | null;
  readonly state: SecretStatusState;
  readonly next: readonly string[];
}

/** Every status row for a local or a deployed target, the ordered steps a deployed one needs, how many rows remain and how many of those only a person can settle. @public */
export interface SecretStatusReport {
  readonly target:
    | { readonly kind: "local" }
    | { readonly kind: "remote"; readonly env: string | null; readonly scriptName: string; readonly workerExists: boolean };
  readonly rows: readonly SecretStatusRow[];
  readonly steps: readonly string[];
  readonly remaining: number;
  readonly blocking: number;
}

/** One deployed Worker whose secrets a reconcile reads and writes. @public */
export interface SecretsTarget {
  readonly env: string | null;
  /** The key prefix of its config block: `""` for the top level, `env.<name>.` otherwise. */
  readonly prefix: string;
  readonly scriptName: string;
  readonly compatibilityDate: string | undefined;
  readonly accountId: string | undefined;
}

/** Why `resolveSecretsTargets` names no deployed Worker: the config does not declare the environment, or it is `dev` or `test`, which only `forge cf dev` serves. @internal */
export type SecretsTargetError = "undeclared-environment" | "local-environment";

/** One row of a deployed Worker's secrets plan: a root and its missing slots, a provided secret and whether it is set and may be absent, or a deployed name no declaration holds. @public */
export type SecretsPlanRow =
  | { readonly kind: "root"; readonly name: string; readonly missing: readonly string[] }
  | { readonly kind: "provided"; readonly name: string; readonly present: boolean; readonly optional: boolean }
  | { readonly kind: "stale"; readonly name: string };

/** What a reconcile of one deployed Worker found, and the slots it would generate and the stale names it would delete. @public */
export interface SecretsPlan {
  readonly target: SecretsTarget;
  readonly workerExists: boolean;
  readonly rows: readonly SecretsPlanRow[];
  readonly generate: readonly string[];
  readonly remove: readonly string[];
}

/** Why a write of a deployed Worker's secrets failed. @internal */
export type SecretsWriteFailure =
  | { readonly kind: "over-limit"; readonly count: number }
  | { readonly kind: "version-not-deployed"; readonly code: number }
  | { readonly kind: "api"; readonly step: "draft" | "subdomain" | "write"; readonly error: CfApiClientError };

/** What the `forge cf sync` secrets handler reconciles against. @public */
export interface SecretsHandlerOptions {
  readonly definitions: SecretDefinitions | undefined;
  readonly env: string | null | undefined;
  /** Where `IS_SANDBOX` is read, the process's own by default: under `IS_SANDBOX=1`, `--commit` writes no deployed secret. */
  readonly processEnv?: CfCredentialEnv;
  readonly prune?: readonly string[];
}

/** What `forge cf secret` reaches the world through, each defaulting to the process's own. @public */
export interface SecretCommandDeps {
  readonly cwd?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly env?: CfCredentialEnv;
  readonly input?: typeof process.stdin;
  readonly output?: typeof process.stderr;
  readonly now?: () => number;
}

/** One deployment's `{ROOT}_ACTIVE`, newest first: one slot, a gradual split across both, none bound, or its version deleted. @internal */
export interface SelectorSample {
  readonly createdOn: string;
  readonly selector: "A" | "B" | "mixed" | "absent" | "deleted";
}

/** When a deployed Worker's selector last changed: at a known deployment, never in its readable history, or at or before a deployment whose predecessors are deleted. @internal */
export type SelectorFlip =
  | { readonly kind: "flipped"; readonly at: string }
  | { readonly kind: "never"; readonly since: string }
  | { readonly kind: "before"; readonly at: string };

/** How long a root's active slot has been live, and whether that is only a lower bound. @internal */
export interface RootAge {
  readonly ms: number;
  readonly lowerBound: boolean;
}

/** One root as the serving deployment binds it. @internal */
export interface DeployedRootState {
  readonly root: string;
  readonly selector: "A" | "B";
  readonly flip: SelectorFlip;
}

/** Why a deployed Worker's roots cannot be read for rotation. @internal */
export type DeployedRootRefusal =
  | { readonly kind: "not-deployed" }
  | { readonly kind: "gradual"; readonly versions: number }
  | { readonly kind: "no-selector"; readonly selector: string }
  | { readonly kind: "missing-slot"; readonly slot: string }
  | { readonly kind: "undated"; readonly deployment: string; readonly createdOn: string }
  | { readonly kind: "api"; readonly error: CfApiClientError };

/** One guard's verdict for a rotation: met, met because `--force` waived a ttl, or unmet with what is missing. @internal */
export type GuardVerdict =
  | { readonly kind: RootGuard["kind"]; readonly met: true; readonly waived: boolean; readonly detail: string }
  | { readonly kind: RootGuard["kind"]; readonly met: false; readonly forceable: boolean; readonly detail: string };

/** The flags `forge cf secret rotate` takes. @internal */
export interface RotateFlags {
  readonly config?: string | undefined;
  readonly secrets?: string | undefined;
  readonly env?: string | undefined;
  readonly remote: boolean;
  readonly force: boolean;
  readonly check: boolean;
}

/** What a launch script hands `wrangler dev`: the fixture values for its environment, and its arguments: the empty `--env-file`, then `--env test` where the config declares `env.test`. @public */
export interface FixtureEnv {
  readonly env: Readonly<Record<string, string>>;
  readonly args: readonly ["--env-file", string] | readonly ["--env-file", string, "--env", string];
}
