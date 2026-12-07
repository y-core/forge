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

/** Why `.forge/settings.json` cannot be used: not readable as JSON, or holding settings `forge cf dev` refuses, each described without its value. @internal */
export type DevSettingsProblem = { kind: "unreadable" } | { kind: "invalid"; issues: readonly string[] };

/** How a judged verb reaches Cloudflare for its secrets pre-check, each defaulting to the process's own. */
export interface JudgedRemoteDeps {
  fetch?: typeof globalThis.fetch;
  env?: CfCredentialEnv;
}

export interface JudgedRun {
  env: string | undefined;
  config: string | undefined;
  check: boolean;
  secrets: string | undefined;
  verbOnly: readonly string[];
  root: string;
  remote: JudgedRemoteDeps;
}
