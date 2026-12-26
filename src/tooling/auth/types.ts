import type { AuthClientAccess, AuthClientUris } from "../../auth/issuer/types";
import type { SecretInputStream } from "../cli/types";

/** Runs statements against one database in one round trip, answering each statement's rows in order. @internal */
export type StatementRunner = (statements: readonly string[]) => Promise<Record<string, unknown>[][]>;

/** Where `forge auth` sets a client's fresh secret. @internal */
export interface ClientSecretDelivery {
  readonly appRoot: string;
  /** Set on the deployed Worker rather than in the app's `.forge/secrets/provided.json`. */
  readonly remote: boolean;
  readonly appEnv: string | undefined;
  readonly secretName: string;
}

/** A client as `forge auth client` reports it. @internal */
export interface ClientReport {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
  readonly disabled: boolean;
  /** Whether a previous secret is still accepted beside the current one. */
  readonly previousSecretValid: boolean;
  readonly access: AuthClientAccess;
  readonly roles: readonly string[];
}

/** What `forge auth client add` registers. @internal */
export interface ClientRegistration {
  /** The client id to register under, given only under `--tests`; a fresh one when undefined. */
  readonly id: string | undefined;
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
  /** `open` or `invite`, as typed, checked by `assertClientAccess`. */
  readonly policy: string;
  /** The role an open client grants on first sign-in; named only with `open`. */
  readonly defaultRole: string | undefined;
  /** The roles the client knows; none accepts any. */
  readonly roles: readonly string[];
}

/** What `forge auth client update` replaces: the URI lists as a pair, the access, the roles, or any of them together. @internal */
export interface ClientUpdate {
  readonly slug: string;
  readonly uris: AuthClientUris | undefined;
  /** `open` or `invite`, as typed, checked by `assertClientAccess`. */
  readonly policy: string | undefined;
  /** The role an open client grants on first sign-in; named only with `--policy open`. */
  readonly defaultRole: string | undefined;
  /** The roles the client knows from now on, none to accept any; the list is kept when undefined. */
  readonly roles: readonly string[] | undefined;
}

/** What `forge auth user add --tests` creates. @internal */
export interface UserRegistration {
  readonly email: string;
  readonly admin: boolean;
  /** The authenticator app's base32 secret, as piped in; no app is enrolled when undefined. */
  readonly totpSecret: string | undefined;
  /** The secrets declaration, relative to the config's directory, whose `auth` root seals the TOTP secret. */
  readonly secretsModule: string | undefined;
}

/** An account as `forge auth user add` reports it, holding no secret. @internal */
export interface UserReport {
  readonly id: string;
  readonly email: string;
  readonly admin: boolean;
  /** Whether a confirmed authenticator app was enrolled. */
  readonly totp: boolean;
}

/** What `forge auth client grant` admits and reports: an account, by email, to a client, by slug, in a role. @internal */
export interface ClientGrant {
  readonly slug: string;
  readonly email: string;
  readonly role: string;
}

/** What `forge auth client grant` did: granted the role, or invited the address because its account has not verified it. @internal */
export interface ClientGrantReport {
  readonly status: "granted" | "invited";
  readonly grant: ClientGrant;
}

/** The streams `forge auth` reads a piped secret from and prompts on, the process's own when absent. @internal */
export interface AuthCommandDeps {
  readonly input?: SecretInputStream;
  readonly output?: { write(data: string): unknown };
}
