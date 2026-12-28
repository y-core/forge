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
import type { AuthClient, AuthClientSessionStore, AuthClientStore, AuthClientWithSession, AuthCodeStore, AuthUserTombstoneStore } from "../types";

/** What `createAuthBackChannelService` builds the back channel over. @public */
export interface AuthBackChannelOptions<Bindings = Record<string, unknown>> {
  /** The one client every store a call reads is built over. */
  readonly db: (env: Bindings) => D1Client;
  readonly services: AuthRequestServicesResolver<Bindings>;
  /** The clock a resolve and a redeemed code's child session are judged against; the code's own expiry is held against `Date.now`. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** Where a store failure is logged. Defaults to a logger named `auth/issuer`. */
  readonly logger?: ((env: Bindings) => Logger) | undefined;
}

/** What the host's `WorkerEntrypoint` hands each call: its `env`, and the `waitUntil` a log flush is deferred to. @public */
export interface AuthBackChannelCall<Bindings = Record<string, unknown>> {
  readonly env: Bindings;
  readonly waitUntil: (work: Promise<unknown>) => void;
}

/** The back channel's calls, each delegated to by one method of the host's `WorkerEntrypoint`. @public */
export interface AuthBackChannelService<Bindings = Record<string, unknown>> {
  /** Redeems a code with its verifier and redirect URI, and writes the app's child session under the code's parent. */
  token(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelSession>>;
  /** The child the hash names, only when this client holds it and its parent is live; `null` otherwise. */
  resolve(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelSession | null>>;
  /** Deletes the child the hash names when this client holds it, answering whether one went; with `scope: "parent"`, deletes its parent and every child of it, recording the security event. */
  revoke(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelRevoked>>;
  /** The tombstones after `after`, oldest first, with the cursor to pull from next, the oldest `seq` still held and whether the feed still continues the cursor. */
  deletions(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelDeletions>>;
  /** Whether the account the id names exists on the auth host. */
  userExists(input: unknown, call: AuthBackChannelCall<Bindings>): Promise<AuthBackChannelResult<AuthBackChannelUserExists>>;
}

/** The class an entrypoint extends: `WorkerEntrypoint` from `cloudflare:workers`, constructed with the call's context and `env`. @public */
export type AuthBackChannelEntrypointBase<Bindings = Record<string, unknown>> = abstract new (ctx: ExecutionContext, env: Bindings) => object;

/** The entrypoint's RPC methods: one per back-channel call, each taking the call's input alone. @public */
export type AuthBackChannelEntrypointMethods<Bindings = Record<string, unknown>> = {
  readonly [Call in keyof AuthBackChannelService<Bindings>]: (input: unknown) => ReturnType<AuthBackChannelService<Bindings>[Call]>;
};

/** The class `createAuthBackChannelEntrypoint` builds, which the auth host exports under the name its apps bind to. @public */
export type AuthBackChannelEntrypoint<Bindings = Record<string, unknown>> = new (
  ctx: ExecutionContext,
  env: Bindings,
) => AuthBackChannelEntrypointMethods<Bindings>;

/** The stores one back-channel call reads. @internal */
export interface AuthBackChannelStores {
  readonly clients: Pick<AuthClientStore, "findById">;
  readonly codes: AuthCodeStore;
  readonly clientSessions: AuthClientSessionStore;
  /** The client and the child session `resolve` answers, in one round trip. */
  readonly readClientWithSession: (input: {
    readonly clientId: string;
    readonly tokenHash: Uint8Array<ArrayBuffer>;
    readonly at: number;
  }) => Promise<AuthStoreResult<AuthClientWithSession>>;
  readonly tombstones: Pick<AuthUserTombstoneStore, "listAfter" | "locate">;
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
