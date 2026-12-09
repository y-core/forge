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
}

/** What `forge auth client add` registers. @internal */
export interface ClientRegistration {
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
}
