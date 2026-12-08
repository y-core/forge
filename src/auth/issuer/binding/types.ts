import type { Logger } from "../../../logging/types";
import type { D1Client } from "../../../storage/db/types";
import type {
  AuthBackChannelDeletions,
  AuthBackChannelResult,
  AuthBackChannelRevoked,
  AuthBackChannelSession,
  AuthBackChannelUserExists,
} from "../../clients/types";
import type { AuthStoreResult, UserStore } from "../../types";
import type { AuthRequestServicesResolver } from "../../web/types";
import type { AuthClient, AuthClientSessionStore, AuthClientStore, AuthCodeStore, AuthUserTombstoneStore } from "../types";

/** What `createAuthBackChannelService` builds the back channel over. @public */
export interface AuthBackChannelOptions<Bindings = Record<string, unknown>> {
  /** The one client every store a call reads is built over. */
  readonly db: (env: Bindings) => D1Client;
  readonly services: AuthRequestServicesResolver<Bindings>;
  /** The clock a redemption and a resolve are made against. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** Where a store failure is logged. Defaults to a logger named `auth/issuer`. */
  readonly logger?: ((env: Bindings) => Logger) | undefined;
}

/** What the host's `WorkerEntrypoint` hands each call: its `env`, and the `waitUntil` a log flush is deferred to. @public */
export interface AuthBackChannelCall<Bindings = Record<string, unknown>> {
  readonly env: Bindings;
  readonly waitUntil: (work: Promise<unknown>) => void;
}

// Each input is `unknown` because it arrived over RPC from a Worker deployed apart: it is read through the
// call's schema before anything else, whatever type the app was built against.
/** The back channel's calls, each delegated to by one method of the host's `WorkerEntrypoint` and answering a result, never a throw. @public */
export interface AuthBackChannelService<Bindings = Record<string, unknown>> {
  /** Redeems a code with its verifier and redirect URI, and writes the app's child session under the code's parent. */
  token(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelSession>>;
  /** The child the hash names, only when this client holds it and its parent is live; `null` otherwise. */
  resolve(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelSession | null>>;
  /** Deletes the child the hash names when this client holds it, answering whether one went. */
  revoke(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelRevoked>>;
  /** The tombstones after `after`, oldest first, with the cursor to pull from next. */
  deletions(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelDeletions>>;
  /** Whether the account the id names exists on the auth host. */
  userExists(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelUserExists>>;
}

/** The stores one back-channel call reads. @internal */
export interface AuthBackChannelStores {
  readonly clients: Pick<AuthClientStore, "findById">;
  readonly codes: AuthCodeStore;
  readonly clientSessions: AuthClientSessionStore;
  readonly tombstones: AuthUserTombstoneStore;
  readonly users: Pick<UserStore, "findById">;
}

/** The authenticated client, its stores and the instant one back-channel call is answered at. @internal */
export interface AuthBackChannelHeld {
  readonly client: AuthClient;
  readonly stores: AuthBackChannelStores;
  readonly at: number;
}

/** How a back channel is assembled: its stores, its clock and where a store failure is logged. @internal */
export interface AuthBackChannelAssembly<Bindings> {
  readonly stores: (env: Bindings) => AuthBackChannelStores;
  readonly now: () => number;
  readonly logger: (env: Bindings) => Logger;
}

/** One back-channel call over its parsed input: its result, or the store failure the service logs and answers `unavailable` for. @internal */
export type AuthBackChannelEndpoint<Input, Output> = (
  input: Input,
  held: AuthBackChannelHeld,
) => Promise<AuthStoreResult<AuthBackChannelResult<Output>>>;
