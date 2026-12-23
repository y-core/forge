import {
  createCredentialsSchema,
  createDeletionsInputSchema,
  createRevokeInputSchema,
  createSessionInputSchema,
  createTokenInputSchema,
  createUserExistsInputSchema,
  isDeletionFeedReset,
} from "../auth/clients/back-channel";
import { derivePkceChallenge, PKCE_METHOD, verifyPkceProof } from "../auth/clients/pkce";
import { CLIENT_SECRET_BYTES, hashClientSecret, verifyClientSecret } from "../auth/clients/secret";
import type { AuthBackChannelResult, AuthBackChannelSession, ClientSecretSlots } from "../auth/clients/types";
import type { AuthBackChannelBinding } from "../auth/relying/types";
import { pageLimit } from "../auth/stores/rows";
import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../crypto/primitives/base64";
import { err, ok } from "../result/result";
import { v } from "../validation/validation";
import type { FakeAuthBackChannel, FakeAuthBackChannelCall, FakeAuthBackChannelOptions, FakeAuthBackChannelState } from "./types";

const DEFAULT_USER = { id: "01920000-0000-7000-8000-00000000000a", email: "ada@example.com" };
const SESSION_EXPIRES_AT = 4_102_444_800_000;

function assertClientSecret(field: string, secret: string): void {
  if (base64urlDecodeCanonicalOrNull(secret)?.byteLength === CLIENT_SECRET_BYTES) return;
  throw new TypeError(
    `createFakeAuthBackChannel: ${field} is not a client secret — ${CLIENT_SECRET_BYTES} bytes as canonical base64url, as forge auth client add mints`,
  );
}

async function hashSlots(options: FakeAuthBackChannelOptions): Promise<ClientSecretSlots> {
  const previous = options.previousClientSecret;
  return {
    secretHash: await hashClientSecret(options.clientSecret),
    previousSecretHash: previous === undefined ? null : await hashClientSecret(previous),
  };
}

function encodeTokenHash(input: object): string | null {
  return "tokenHash" in input && input.tokenHash instanceof Uint8Array ? base64urlEncode(input.tokenHash) : null;
}

/** A stand-in for the auth host's back channel that checks credentials and input as the host does, answering from a mutable `state`. @public */
export function createFakeAuthBackChannel(options: FakeAuthBackChannelOptions): FakeAuthBackChannel {
  assertClientSecret("clientSecret", options.clientSecret);
  if (options.previousClientSecret !== undefined) assertClientSecret("previousClientSecret", options.previousClientSecret);
  const now = options.now ?? Date.now;
  let slots: Promise<ClientSecretSlots> | undefined;
  const startedAt = now();
  const user = options.user ?? DEFAULT_USER;
  const state: FakeAuthBackChannelState = {
    user,
    role: options.role ?? "member",
    stepUpAt: options.stepUpAt === undefined ? startedAt : options.stepUpAt,
    stepUpKind: options.stepUpKind ?? "passkey",
    tombstones: [...(options.tombstones ?? [])],
    accounts: new Set(options.accounts ?? [user.id]),
    codeChallenges: new Map(),
    faults: {},
  };
  const sessions = new Set<string>();
  const calls: FakeAuthBackChannelCall[] = [];
  const spent = new Set<string>();

  async function authenticate(input: unknown): Promise<boolean> {
    const credentials = v.safeParse(createCredentialsSchema(), input);
    if (!credentials.success || credentials.output.clientId !== options.clientId) return false;
    slots ??= hashSlots(options);
    return (await verifyClientSecret(credentials.output.clientSecret, await slots)).ok;
  }

  async function serve<Input, Output>(
    method: keyof AuthBackChannelBinding,
    input: unknown,
    schema: v.GenericSchema<unknown, Input>,
    body: (parsed: Input) => AuthBackChannelResult<Output> | Promise<AuthBackChannelResult<Output>>,
  ): Promise<AuthBackChannelResult<Output>> {
    const fault = state.faults[method];
    if (fault === "hang") return new Promise<never>(() => {});
    if (fault !== undefined) return err(fault);
    if (!(await authenticate(input))) return err("invalid_client");
    const parsed = v.safeParse(schema, input);
    return parsed.success ? body(parsed.output) : err("invalid_request");
  }

  const isDeleted = (userId: string): boolean => state.tombstones.some((tombstone) => tombstone.userId === userId);

  async function provesCode(code: string, verifier: string): Promise<boolean> {
    // With no challenge recorded, the verifier's own leaves only its shape to refuse.
    const challenge = state.codeChallenges.get(code) ?? (await derivePkceChallenge(verifier));
    return (await verifyPkceProof({ verifier, challenge, method: PKCE_METHOD })).ok;
  }

  const answer = (hash: string): AuthBackChannelSession => ({
    user: state.user,
    role: state.role,
    session: {
      id: "s1",
      signedInAt: startedAt,
      expiresAt: SESSION_EXPIRES_AT,
      lastSeenAt: now(),
      stepUpAt: state.stepUpAt,
      stepUpKind: state.stepUpKind,
      device: null,
    },
    clientSession: { id: `child-${hash.slice(0, 6)}`, signedInAt: startedAt, lastSeenAt: now() },
  });

  const binding: AuthBackChannelBinding = {
    token(input) {
      calls.push({ method: "token", tokenHash: encodeTokenHash(input), input });
      return serve("token", input, createTokenInputSchema(), async (parsed) => {
        // As the host does, the code is spent before anything else is checked, so a failed redemption cannot be retried.
        if (spent.has(parsed.code)) return err("invalid_grant");
        spent.add(parsed.code);
        if (options.redirectUris !== undefined && !options.redirectUris.includes(parsed.redirectUri)) return err("invalid_grant");
        if (!(await provesCode(parsed.code, parsed.codeVerifier)) || isDeleted(state.user.id)) return err("invalid_grant");
        const hash = base64urlEncode(parsed.tokenHash);
        if (sessions.has(hash)) return err("invalid_request");
        sessions.add(hash);
        return ok(answer(hash));
      });
    },
    resolve(input) {
      calls.push({ method: "resolve", tokenHash: encodeTokenHash(input), input });
      return serve("resolve", input, createSessionInputSchema(), (parsed) => {
        const hash = base64urlEncode(parsed.tokenHash);
        return ok(sessions.has(hash) && !isDeleted(state.user.id) ? answer(hash) : null);
      });
    },
    revoke(input) {
      calls.push({ method: "revoke", tokenHash: encodeTokenHash(input), input });
      return serve("revoke", input, createRevokeInputSchema(), (parsed) => {
        const revoked = sessions.delete(base64urlEncode(parsed.tokenHash)) && !isDeleted(state.user.id);
        if (revoked && parsed.scope === "parent") sessions.clear();
        return ok({ revoked });
      });
    },
    deletions(input) {
      calls.push({ method: "deletions", tokenHash: encodeTokenHash(input), input });
      return serve("deletions", input, createDeletionsInputSchema(), (parsed) => {
        const page = pageLimit(parsed.limit);
        const after = Math.trunc(parsed.after);
        const feed = [...state.tombstones].sort((a, b) => a.seq - b.seq);
        const listed = feed.filter((tombstone) => tombstone.seq > after).slice(0, page);
        const oldest = feed[0]?.seq ?? 0;
        const deletedAt = feed.find((tombstone) => tombstone.seq === after)?.deletedAt ?? null;
        const reset = isDeletionFeedReset({ after, afterDeletedAt: parsed.afterDeletedAt }, { newest: feed.at(-1)?.seq ?? 0, deletedAt });
        return ok({ deletions: listed, cursor: listed.at(-1)?.seq ?? after, more: listed.length === page, oldest, reset });
      });
    },
    userExists(input) {
      calls.push({ method: "userExists", tokenHash: encodeTokenHash(input), input });
      return serve("userExists", input, createUserExistsInputSchema(), ({ userId }) =>
        ok({ exists: state.accounts.has(userId) && !isDeleted(userId) }),
      );
    },
  };
  return { binding, state, calls, sessions };
}
