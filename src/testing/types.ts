import type { Middleware, RequestContext } from "@remix-run/fetch-router";
import type { RequestHandler } from "@remix-run/fetch-router";
import type { Route } from "@remix-run/fetch-router/routes";

import type {
  AuthBackChannelDeletionsInput,
  AuthBackChannelErrorCode,
  AuthBackChannelRevokeInput,
  AuthBackChannelSession,
  AuthBackChannelSessionInput,
  AuthBackChannelTokenInput,
  AuthBackChannelUserExistsInput,
} from "../auth/clients/types";
import type { AuthClientInput } from "../auth/issuer/types";
import type { AuthBackChannelBinding, AuthUserDeletion } from "../auth/relying/types";
import type { LogChannel, Logger, LogRecord } from "../logging/types";
import type { RouteParams } from "../router/types";
/** One enrolled factor on a `createFakeAuthD1` user. @public */
export interface FakeAuthFactor {
  readonly kind: string;
  /** Canonical UUID; defaults to one derived from the row's position. */
  readonly id?: string;
  readonly secret?: Uint8Array | null;
  readonly lastCounter?: number | null;
  /** Consecutive failed verifications standing against this enrollment; defaults to `0`. */
  readonly failedAttempts?: number;
  /** `null` leaves the enrollment unconfirmed — what a factor begun but never completed looks like. */
  readonly confirmedAt?: number | null;
}

/** One account `createFakeAuthD1` answers the auth stores with. @public */
export interface FakeAuthUser {
  /** Canonical UUID — the store binds it as the 16 `BLOB` bytes, which this does for you. */
  readonly id: string;
  readonly email: string;
  /** Defaults to `email` lowercased, which is what the flows write. */
  readonly emailKey?: string;
  readonly emailVerifiedAt?: number | null;
  readonly webauthnId?: Uint8Array | null;
  readonly isAdmin?: boolean;
  readonly deactivatedAt?: number | null;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly factors?: readonly FakeAuthFactor[];
}

/** @public */
export interface TestContextOptions<Bindings = Record<string, unknown>, ConfigData = unknown> {
  /** Workers bindings exposed as `c.env`; defaults to `{}`. */
  env?: Bindings;
  /** Resolved app config exposed as `c.config` and via `ConfigKey`. */
  config?: ConfigData;
  /** Execution context exposed as `c.executionCtx`; defaults to `createFakeExecutionContext()`. */
  executionCtx?: ExecutionContext;
  /** Request logger installed on the context; defaults to `nullLogger`. */
  logger?: Logger;
}

/** An `ExecutionContext` paired with the drain that settles the deferred work it retained. @public */
export interface CollectedExecutionContext {
  /** Passed as `app.fetch`'s third argument. */
  executionCtx: ExecutionContext;
  /** The live list of promises `waitUntil` has been handed and `drain` has not yet settled. */
  pending: readonly Promise<unknown>[];
  /** Settles every promise handed to `waitUntil` so far, then rejects with the first failure if any failed. */
  drain: () => Promise<void>;
}

/** A logger and the channel behind it, with every record either has written. @public */
export interface CapturedLogs {
  logger: Logger;
  channel: LogChannel;
  /** Each record as the channel received it, after redaction. */
  records: readonly LogRecord[];
}

/** @public */
export interface FakeKVOptions {
  /** Millisecond clock the expiry of every write is resolved and judged against; defaults to `Date.now`. */
  now?: () => number;
}

/** @public */
export interface FakeR2Options {
  /** Accepts every `ReadableStream` as a `put` value, which the fake otherwise refuses because it cannot tell a stream of known length from one R2 refuses; defaults to `false`. */
  streamsHaveKnownLength?: boolean;
}

/** @public */
export interface FakeRateLimitOptions {
  limit: number;
  period: 10 | 60;
  now?: () => number;
}

/** @public */
export interface FakeCacheStorageOptions {
  /** Answers every request `addAll` makes; omitted, the network is unreachable and `addAll` rejects. */
  fetch?: (request: Request) => Promise<Response>;
  /** Origin a relative cache URL resolves against; defaults to `http://test`, as `buildRequest` does. */
  baseUrl?: string;
}

/** @public */
export interface FakeD1Options {
  /** Consulted before every executed statement; returning an `Error` makes that operation reject. */
  failOn?: (sql: string, params: unknown[]) => Error | null;
  /** Rows a `run()` or a batched statement reports written; `null` declines the statement, and an absent answer is zero — what a guarded statement reports when it changes nothing. */
  rowsWritten?: (sql: string, params: unknown[]) => number | null;
}

/** A route action for the test helper, whose context carries the params `P` declares: a bare handler or a `{ middleware, handler }` object. @public */
export type TestAction<P extends string = string> =
  // eslint-disable-next-line typescript/no-explicit-any -- the method plays no part in the params
  | RequestHandler<RequestContext<RouteParams<Route<any, P>>>>
  // eslint-disable-next-line typescript/no-explicit-any -- the method plays no part in the params
  | { middleware: readonly Middleware[]; handler: RequestHandler<RequestContext<RouteParams<Route<any, P>>>> };

/** The codes an authenticator app would show either side of one step boundary. @public */
export interface TotpCodes {
  /** The step before the clock reading, which a server's one-step drift window still accepts. */
  previous: string;
  current: string;
}

/** What a `createFakeAuthBackChannel` method answers instead of serving the call: a refusal code, or `"hang"` for a call that never settles. @public */
export type FakeAuthBackChannelFault = AuthBackChannelErrorCode | "hang";

/** @public */
export interface FakeAuthBackChannelOptions {
  /** The client id every call must carry. */
  clientId: string;
  /** The client secret every call must carry: the base64url of 32 bytes, as `forge auth client add` mints. */
  clientSecret: string;
  /** The secret a rotation replaces, accepted alongside `clientSecret`. */
  previousClientSecret?: string | undefined;
  /** The redirect URIs a code may be redeemed for; omitted, any. */
  redirectUris?: readonly string[] | undefined;
  /** Defaults to `01920000-0000-7000-8000-00000000000a`, `ada@example.com`. */
  user?: AuthBackChannelSession["user"] | undefined;
  /** Defaults to `member`. */
  role?: string | undefined;
  /** Defaults to the clock reading at construction. */
  stepUpAt?: number | null | undefined;
  /** Defaults to `passkey`. */
  stepUpKind?: AuthBackChannelSession["session"]["stepUpKind"] | undefined;
  /** The user ids `userExists` holds; defaults to the user's. */
  accounts?: readonly string[] | undefined;
  /** The deletion feed; defaults to empty. */
  tombstones?: readonly AuthUserDeletion[] | undefined;
  /** Millisecond clock; defaults to `Date.now`. */
  now?: (() => number) | undefined;
}

/** What a `createFakeAuthBackChannel` answers from, read on every call and free to change between calls. @public */
export interface FakeAuthBackChannelState {
  user: AuthBackChannelSession["user"];
  role: string;
  stepUpAt: number | null;
  stepUpKind: AuthBackChannelSession["session"]["stepUpKind"];
  /** The deletion feed, in any order; its least `seq` is the `oldest` the feed answers. A tombstone of `user` ends every child session. */
  tombstones: AuthUserDeletion[];
  /** The user ids `userExists` holds, less any with a tombstone. */
  readonly accounts: Set<string>;
  /** The `S256` challenge each code was issued for, by code; a code with none redeems with any well-formed verifier. */
  readonly codeChallenges: Map<string, string>;
  /** Per method, what it answers in place of serving the call; `undefined` serves it. */
  readonly faults: { [M in keyof AuthBackChannelBinding]?: FakeAuthBackChannelFault | undefined };
}

/** One call a `createFakeAuthBackChannel` received, with its input as sent and its `tokenHash` as base64url, or `null` for a call carrying none. @public */
export type FakeAuthBackChannelCall =
  | { readonly method: "token"; readonly tokenHash: string | null; readonly input: AuthBackChannelTokenInput }
  | { readonly method: "resolve"; readonly tokenHash: string | null; readonly input: AuthBackChannelSessionInput }
  | { readonly method: "revoke"; readonly tokenHash: string | null; readonly input: AuthBackChannelRevokeInput }
  | { readonly method: "deletions"; readonly tokenHash: string | null; readonly input: AuthBackChannelDeletionsInput }
  | { readonly method: "userExists"; readonly tokenHash: string | null; readonly input: AuthBackChannelUserExistsInput };

/** A stand-in for the auth host's back channel: the binding, the state it answers from, every call it received and the child sessions it holds by token hash. @public */
export interface FakeAuthBackChannel {
  binding: AuthBackChannelBinding;
  state: FakeAuthBackChannelState;
  calls: readonly FakeAuthBackChannelCall[];
  /** The base64url token hashes of the child sessions it holds. */
  sessions: Set<string>;
}

/** A client registration as `AuthClientInput` without the hash, taking the plaintext `secret` to hash, or generating one when absent. @public */
export interface TestAuthClientInput extends Omit<AuthClientInput, "secretHash"> {
  readonly secret?: string | undefined;
}

/** A registered client's id and the plaintext secret whose hash the store holds. @public */
export interface TestAuthClient {
  readonly id: string;
  readonly secret: string;
}

/** An RFC 7636 code verifier and the `S256` challenge derived from it. @public */
export interface TestPkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

/** An Ed25519 private JWK and the keyid a Web Bot Auth label names it by. @public */
export interface WebBotAuthSigningKey {
  readonly privateJwk: JsonWebKey;
  readonly keyid: string;
}

/** A Web Bot Auth signing key with the public JWK a `lookupKey` answers for it. @public */
export interface WebBotAuthTestKey extends WebBotAuthSigningKey {
  readonly publicJwk: JsonWebKey;
}

/** Options for `signWebBotAuth`: the label, its key, the agent it names and its validity window. @public */
export interface SignWebBotAuthOptions {
  readonly label: string;
  readonly key: WebBotAuthSigningKey;
  /** The Signature-Agent URL, sent as given. */
  readonly agent: string;
  /** Seconds since the epoch. */
  readonly created: number;
  /** Seconds since the epoch. */
  readonly expires: number;
}

/** The part of a harness the generation probe reads: each served Worker's bindings, by served name. @internal */
export interface GenerationProbeTarget {
  getWorker(name: string): { getEnv(): Promise<Record<string, unknown>> };
}

/** How long the generation probe waits for every Worker, how often it reads them, and the clock it does both by: `Date.now` and a `setTimeout` promise where unset. @internal */
export interface GenerationProbeOptions {
  timeoutMs?: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** A wrangler config as `experimental_readRawConfig` reads it. @internal */
export type RawConfig = Record<string, unknown> & {
  dev?: Record<string, unknown>;
  define?: Record<string, string>;
  env?: Record<string, RawConfig>;
};

/** The environment a served Worker is read from, where not the top level. @internal */
export interface ServedEnvironment {
  env?: string;
}
