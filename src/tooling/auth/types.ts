/** Runs statements against one database in one round trip, answering each statement's rows in order. @internal */
export type StatementRunner = (statements: readonly string[]) => Promise<Record<string, unknown>[][]>;

/** Where a client's secret is set: the relying app's root, the wrangler environment whose deployed Worker takes it, and the provided secret's name. @internal */
export interface ClientSecretDelivery {
  readonly appRoot: string;
  /** Set on the deployed Worker rather than in the app's `.forge/secrets/provided.json`. */
  readonly remote: boolean;
  readonly appEnv: string | undefined;
  readonly secretName: string;
}

/** A client as `forge auth client` reports it: never a secret or a hash of one. @internal */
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

/** What `add` registers: the client's slug, display name and both URI lists. @internal */
export interface ClientRegistration {
  readonly slug: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly postLogoutUris: readonly string[];
}
