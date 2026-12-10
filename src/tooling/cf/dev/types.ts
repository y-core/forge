import type { CfCredentialEnv } from "../types";

/** The profiles `forge cf dev` serves: `dev`, and `tests` under `--tests`. @internal */
export type DevProfileName = "dev" | "tests";

/** One section of `.forge/settings.json`, overriding a profile's defaults key by key. @internal */
export interface DevSettingsSection {
  readonly env?: string | undefined;
  readonly port?: number | undefined;
  readonly ip?: string | undefined;
  readonly liveReload?: boolean | undefined;
  readonly persistTo?: string | undefined;
  readonly with?: readonly string[] | undefined;
  readonly vars?: Readonly<Record<string, string>> | undefined;
  /** The public https origin the browser uses, as normalized `URL.origin`; the served `https://ip:port` when absent. */
  readonly origin?: string | undefined;
}

/** `.forge/settings.json` as read: an optional section per profile. @internal */
export interface DevSettings {
  readonly dev?: DevSettingsSection | undefined;
  readonly tests?: DevSettingsSection | undefined;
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

/** A port a flag gives a profile, over its settings section and the default. @internal */
export type DevPortFlags = Readonly<Partial<Record<DevProfileName, number>>>;

/** Where a profile's port came from: a flag, `.forge/settings.json` or forge's default. @internal */
export type DevPortSource = "flag" | "file" | "default";

/** Why `.forge/settings.json` cannot be used: not readable as JSON, holding settings `forge cf dev` refuses, or giving both profiles one port. @internal */
export type DevSettingsProblem =
  | { kind: "unreadable" }
  | { kind: "invalid"; issues: readonly string[] }
  | { kind: "port-clash"; port: number; dev: DevPortSource; tests: DevPortSource };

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
