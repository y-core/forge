import { base64urlEncode } from "../../crypto/primitives/base64";
import { randomBytes } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { AUTH_OTP_GUESS_CEILING, AUTH_OTP_GUESS_WINDOW_MS, AUTH_OTP_MAX_PENDING } from "../config";
import { sealAuthStandInToken, decodeAuthToken, encodeAuthToken } from "../keys/token";
import type { AuthOtpGuessBudget, AuthWriteOrigin } from "../types";
import type { AuthDecoyStores } from "./types";
import type { AuthIssueOutcome } from "./types";

const DECOY_PAYLOAD_BYTES = 24;
// No UUIDv7 generator produces this id, so the decoy read costs an index lookup and finds nothing.
const DECOY_USER_ID = "00000000-0000-7000-8000-000000000000";
const DECOY_TTL_MS = 60_000;
const DECOY_COOLDOWN_MS = 0;

const DECOY_BINDING = "0".repeat(43);

const DECOY_BUDGET: AuthOtpGuessBudget = {
  maxAttempts: 1,
  windowMs: AUTH_OTP_GUESS_WINDOW_MS,
  ceiling: AUTH_OTP_GUESS_CEILING,
  maxPending: AUTH_OTP_MAX_PENDING,
};

const DECOY_ORIGIN: AuthWriteOrigin = { sessionTokenHash: null };

function decoyToken(stores: AuthDecoyStores, at: number): Promise<string> {
  return encodeAuthToken(stores.keys, "verify", base64urlEncode(randomBytes(DECOY_PAYLOAD_BYTES)), DECOY_TTL_MS, { now: at });
}

/** Performs the sealing and the store write a real challenge performs and delivers nothing — the unknown-address branch. @internal */
export async function issueAuthDecoy(stores: AuthDecoyStores, at: number): Promise<AuthIssueOutcome> {
  // The token sealing and the statement round-trip are the cost; deleting this because the write
  // never lands puts a latency oracle back the moment a caller awaits the promise.
  const binding = await sha256(DECOY_BINDING);
  const token = await decoyToken(stores, at);
  const written = await stores.state.issue(
    DECOY_USER_ID,
    { token, attempts: 0, issuedAt: at, expiresAt: at + DECOY_TTL_MS },
    DECOY_COOLDOWN_MS,
    binding,
    DECOY_BUDGET,
    DECOY_ORIGIN,
  );
  // No `auth_users` row holds the decoy id, so the foreign key refusing the write is the branch working.
  return written.ok || written.error.code === "reference" ? "decoyed" : "unavailable";
}

/** Spends what a refused verification spends and establishes nothing — the unknown-address branch. @internal */
export async function verifyAuthDecoy(stores: AuthDecoyStores, at: number): Promise<void> {
  const binding = await sha256(DECOY_BINDING);
  // The same stand-in a refusal with no row to read opens, so this branch seals nothing either.
  const token = await sealAuthStandInToken(stores.keys, "verify");
  // The outcomes are deliberately not read: neither statement against an absent row loses anything,
  // and branching on what they said is the oracle this function exists to close.
  await stores.state.countAttempt(DECOY_USER_ID, at, DECOY_BUDGET, binding);
  await stores.state.read(DECOY_USER_ID, at, binding);
  await decodeAuthToken(stores.keys, "verify", token, { now: at });
}
