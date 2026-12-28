import { KV_MIN_TTL_SECONDS } from "../session/kv-storage";
import type { AuthAlgorithm, AuthFactorKind } from "./types";

/** The factor kinds that identify the visitor, and so the only ones that may be offered as primary. @public */
export const AUTH_IDENTIFYING_FACTORS = ["email-otp"] as const satisfies readonly AuthFactorKind[];

/** The factor kinds that may be offered as second factors — what recovery codes exist to recover, and whose last confirmed row takes the codes with it. @public */
export const AUTH_SECOND_FACTORS = ["totp-app", "passkey"] as const satisfies readonly AuthFactorKind[];

// `-8` is omitted because advertising an algorithm this runtime may not be able to verify is
// fail-open: the browser enrolls an Ed25519 credential and the account is then locked out for good.
/** The COSE algorithms a passkey ceremony advertises unless a consumer opts into more. @public */
export const AUTH_SUPPORTED_ALGORITHMS: readonly AuthAlgorithm[] = [-7, -257];

/** Shortest expiration Workers KV accepts — session storage's floor, and the one a ceremony borrows. @public */
export const AUTH_KV_MIN_TTL_SECONDS = KV_MIN_TTL_SECONDS;

/** Digits in an emailed one-time code. @public */
export const AUTH_OTP_DIGITS = 6;

/** How long an emailed one-time code stays valid, in milliseconds. @public */
export const AUTH_OTP_TTL_MS = 300_000;

/** How many guesses one browser's emailed code allows per guess window, kept across a resend to a live code and reset when the code expires. @public */
export const AUTH_OTP_MAX_ATTEMPTS = 3;

/** How long one browser's guess window runs from its first guess, in milliseconds. @public */
export const AUTH_OTP_GUESS_WINDOW_MS = 900_000;

/** How long one identity must wait between issued codes, in milliseconds. @public */
export const AUTH_OTP_COOLDOWN_MS = 60_000;

/** How many other browsers may hold one identity's live emailed codes before a new browser's request is refused. @public */
export const AUTH_OTP_MAX_PENDING = 5;

/** How many emailed-code guesses one account allows across every browser and guess window before it is sent no new code, only the unlock link, until that link, a correct code, or an administrator's reset or clear-lock clears the count; a code already live keeps what its current guess window has left, and opens no new window, up to the account-wide cap. @public */
export const AUTH_OTP_GUESS_CEILING = 30;

/** How long the link that unlocks an account's emailed codes stays valid, in milliseconds. @public */
export const AUTH_OTP_UNLOCK_TTL_MS = 3_600_000;

/** How long one account must wait between address-change requests, in milliseconds. @public */
export const AUTH_EMAIL_CHANGE_COOLDOWN_MS = 300_000;

/** How long an account that never verified its address is kept before `purgeAuthEphemera` deletes it, in milliseconds. @public */
export const AUTH_UNVERIFIED_USER_TTL_MS = 604_800_000;

/** How long `purgeAuthEphemera` keeps a security event, in milliseconds — 365 days. @public */
export const AUTH_SECURITY_EVENT_TTL_MS = 31_536_000_000;

/** How long `purgeAuthEphemera` keeps an access token after it was revoked or expired, in milliseconds — 30 days. @public */
export const AUTH_LAPSED_ACCESS_TOKEN_TTL_MS = 2_592_000_000;

/** How long `purgeAuthEphemera` keeps a deleted account's tombstone, in milliseconds — 90 days at the least; the newest, and any logged after a younger one, is kept past it. @public */
export const AUTH_USER_TOMBSTONE_TTL_MS = 7_776_000_000;

/** How many digits an authenticator-app code has unless the factor's `digits` says otherwise. @internal */
export const AUTH_TOTP_DIGITS = 6;

/** How many seconds an authenticator-app code lasts unless the factor's `period` says otherwise. @internal */
export const AUTH_TOTP_PERIOD_SECONDS = 30;

/** How many wrong codes an authenticator-app factor admits per guess window unless its `maxAttempts` says otherwise, and the count a passkey or recovery-code step-up clearing them must reach to record `factor-guesses`. @internal */
export const AUTH_TOTP_MAX_ATTEMPTS = 5;

/** How long an authenticator-app factor stays refused once its guess budget is spent, in milliseconds. @public */
export const AUTH_TOTP_LOCKOUT_MS = 900_000;

/** How many guesses an authenticator-app factor allows across every guess window before it locks, refusing even a correct code until a step-up by passkey or recovery code, a replacement, or an administrator's reset or clear-lock clears it. @public */
export const AUTH_FACTOR_GUESS_CEILING = 30;

/** How many single-use recovery codes one generated set holds. @public */
export const AUTH_RECOVERY_CODE_COUNT = 10;

/** Random bytes behind each recovery code — 120 bits, which base32 spells in 24 characters. @public */
export const AUTH_RECOVERY_CODE_BYTES = 15;

// An absolute bound, not a sliding one: a session that is merely used often is a session an
// attacker who took it can keep alive forever.
/** How long a signed-in session stays valid from the moment it was established, in milliseconds. @public */
export const AUTH_SESSION_MAX_MS = 604_800_000;

/** How long a stand-in auth token lives, in milliseconds. @internal */
export const AUTH_STAND_IN_TTL_MS = 86_400_000;

/** How long a signed-in session may go unused before it stops resolving, in milliseconds, unless its store says otherwise. @public */
export const AUTH_SESSION_IDLE_MS = 86_400_000;

/** How long a completed step-up satisfies a later demand, in milliseconds, unless a guard says otherwise. @public */
export const AUTH_STEP_UP_MAX_MS = 86_400_000;

/** How recent a step-up a state-changing request must carry, in milliseconds, unless a mount says otherwise. @public */
export const AUTH_FRESH_STEP_UP_MS = 900_000;

/** How long an administrator approval holds on a session, in milliseconds, unless its definition says otherwise. @public */
export const APPROVAL_TTL_MS = 900_000;

/** Bytes of entropy in a WebAuthn ceremony challenge — 32, twice the specification's floor. @public */
export const AUTH_PASSKEY_CHALLENGE_BYTES = 32;

/** Fewest bytes a configured challenge may carry — the WebAuthn specification's own floor. @public */
export const AUTH_PASSKEY_CHALLENGE_MIN_BYTES = 16;

// Past this the stored row and the ceremony payload grow for no added entropy.
/** Most bytes a configured challenge may carry. @public */
export const AUTH_PASSKEY_CHALLENGE_MAX_BYTES = 64;

/** How long a stored ceremony challenge stays valid, in seconds. @public */
export const AUTH_PASSKEY_TTL_SECONDS = 300;

// A replayable challenge should not outlive an emailed code.
/** Longest ceremony lifetime a deployment may configure. @public */
export const AUTH_PASSKEY_TTL_MAX_SECONDS = 600;

// A credential id is base64url of at most 1023 bytes (WebAuthn L3 §5.8.3), so 1400 characters is
// past every real one; unbounded, an id of any length reaches `findByCredentialId` as a parameter.
/** Longest credential id an assertion may present. @public */
export const AUTH_PASSKEY_ASSERTION_ID_MAX = 1400;

/** The canonical 8-4-4-4-12 hex form every user, session and client id takes, in either case. @internal */
export const AUTH_UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The alphabet a presented credential id must be drawn from. @public */
export const AUTH_PASSKEY_ASSERTION_ID_SHAPE = /^[A-Za-z0-9_-]+$/;

/** Longest lifetime an access token may be issued with unless a deployment lifts the ceiling — 366 days, in milliseconds. @public */
export const AUTH_ACCESS_TOKEN_MAX_LIFETIME_MS = 31_622_400_000;

/** The shortest gap between two `last_used_at` stamps on one access token, in milliseconds. @public */
export const AUTH_ACCESS_TOKEN_USE_INTERVAL_MS = 60_000;

/** How long one `AuthNotifier.send` may run before its signal aborts, in milliseconds. @internal */
export const AUTH_NOTIFY_TIMEOUT_MS = 10_000;
