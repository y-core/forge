import type { CfCredentialEnv } from "../types";

/** The profiles `forge cf dev` serves: `dev`, and `tests` under `--tests`, serving `env.test`. @public */
export type DevProfileName = "dev" | "tests";

interface ProfileSettingsSection {
  readonly liveReload?: boolean | undefined;
  readonly persistTo?: string | undefined;
  readonly with?: readonly string[] | undefined;
  /** The public https origin the browser uses, as normalized `URL.origin`; the served `https://ip:port` when absent. */
  readonly origin?: string | undefined;
}

interface TestsSettingsSection extends ProfileSettingsSection {
  readonly port?: number | undefined;
  readonly ip?: string | undefined;
}

interface DevSettingsSection extends ProfileSettingsSection {
  readonly env?: string | undefined;
  readonly vars?: Readonly<Record<string, string>> | undefined;
}

/** `.forge/settings.json` as read: an optional section per profile, the dev profile's address held by the wrangler config's `dev` block instead. @internal */
export interface DevSettings {
  readonly dev?: DevSettingsSection | undefined;
  readonly tests?: TestsSettingsSection | undefined;
}

/** The dev profile's address as the wrangler config's top-level `dev` block states it, checked, each key absent when the block omits it. @internal */
export interface DevBlock {
  readonly ip?: string;
  readonly port?: number;
}

/** What `forge cf dev` serves a profile with: forge's defaults under the developer's settings, and the public origin passed as `SITE_ORIGIN`. @internal */
export interface DevProfile {
  readonly name: DevProfileName;
  readonly env: string;
  readonly ip: string;
  readonly port: number;
  readonly liveReload: boolean;
  readonly interactive: boolean;
  readonly persistTo: string;
  readonly clearState: boolean;
  readonly with: readonly string[];
  readonly vars: Readonly<Record<string, string>>;
  readonly origin: string;
}

/** Which profile `buildDevProfile` reads, `dev` by default, the wrangler config it reads it against, found as `forge cf dev` finds it by default, and the secrets declaration `--secrets` would name. @public */
export interface DevProfileOptions {
  readonly profile?: DevProfileName;
  readonly config?: string;
  readonly secrets?: string;
}

/** What `forge cf dev` serves a profile with, for a launcher beside it: the Worker's vars, the listening address and the public origin. @public */
export interface ServedDevProfile {
  /** The served environment's `vars`, under the dev profile's `vars` from `.forge/settings.json`, under `SITE_ORIGIN` set to `origin`. */
  readonly vars: Readonly<Record<string, unknown>>;
  readonly ip: string;
  readonly origin: string;
}

/** `forge cf dev`'s `--ip`, `--port` and `--origin` as parsed, each absent when not given. @internal */
export interface DevOverrideFlags {
  readonly ip: string | undefined;
  readonly port: string | undefined;
  readonly origin: string | undefined;
}

/** The served profile's address for one run, from the flags, each key absent when its flag is. @internal */
export interface DevOverride {
  readonly ip?: string;
  readonly port?: number;
  readonly origin?: string;
}

/** Where a profile's port came from: a flag, the wrangler config's `dev` block, `.forge/settings.json` or forge's default. @internal */
export type DevPortSource = "flag" | "block" | "file" | "default";

/** Both profiles on one port, and where each took it from. @internal */
export interface DevPortClash {
  readonly port: number;
  readonly dev: DevPortSource;
  readonly tests: DevPortSource;
}

/** Why `.forge/settings.json` cannot be used: not readable as JSON, or holding settings `forge cf dev` refuses. @internal */
export type DevSettingsProblem = { kind: "unreadable" } | { kind: "invalid"; issues: readonly string[] };

/** How a judged verb reaches Cloudflare for its secrets pre-check, each defaulting to the process's own. @internal */
export interface JudgedRemoteDeps {
  fetch?: typeof globalThis.fetch;
  env?: CfCredentialEnv;
}

/** What a judged deploy verb runs with: the environment, config, secrets module, wrangler's own arguments and remote access. @internal */
export interface JudgedRun {
  env: string | undefined;
  config: string | undefined;
  check: boolean;
  secrets: string | undefined;
  /** Whether to refuse while the deployed Worker lacks a declared secret; false only where a sync the run has not yet made would settle it. */
  judgesSecrets: boolean;
  verbOnly: readonly string[];
  root: string;
  remote: JudgedRemoteDeps;
}

/** Where one wrangler build is kept while forge judges and uploads it, the metafile and upload form outside its `outdir`. @internal */
export interface BuiltBundle {
  readonly dir: string;
  readonly outdir: string;
  readonly metafile: string;
  readonly form: string;
}

/** The wrangler settings that decide what an unbundled upload attaches from the built files. @internal */
export interface UploadSettings {
  readonly rules: unknown;
  readonly findAdditionalModules: unknown;
  readonly uploadSourceMaps: unknown;
}

/** A build that passed judgment, and the wrangler arguments that upload it. @internal */
export interface JudgedBuild {
  readonly root: string;
  readonly built: BuiltBundle;
  readonly argv: readonly string[];
}

/** What judging a deploy left: a kept build, or the exit code of a wrangler that could not build one. @internal */
export type JudgedOutcome = { readonly kind: "judged"; readonly build: JudgedBuild } | { readonly kind: "unbuilt"; readonly code: number };

/** Who holds a tests state lock: the machine, its pid namespace where the platform names one, and the process. @internal */
export interface StateLockHolder {
  readonly host: string;
  readonly pidNamespace: string | null;
  readonly pid: number;
}

/** How `forge cf dev --tests` holds its state directory, each defaulting to the process's own. @internal */
export interface StateLockDeps {
  readonly now?: () => number;
  readonly holder?: () => StateLockHolder;
  readonly isRunning?: (pid: number) => boolean;
  readonly heartbeat?: (path: string) => () => void;
  readonly trapSignals?: () => () => void;
}

/** One assignment in an env file, `line` 1-based. @internal */
export interface EnvFileEntry {
  key: string;
  value: string;
  line: number;
}
