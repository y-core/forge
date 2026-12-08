import type { KeyRing, KeyRingResolver } from "../../crypto/keyring/types";
import type { AuthAlgorithm } from "../types";

/** What an auth subkey is derived for. Two purposes never share key material. @internal */
export type AuthKeyPurpose = "identity" | "nonce" | "totpWrap" | "unlock" | "verify";

/** The purposes a caller may seal or open a token under; the rest of `AuthKeyPurpose` is forge's own. @public */
export type AuthTokenPurpose = Extract<AuthKeyPurpose, "identity" | "verify">;

/** Why a token did not decode. Never echoed to a client — see `ERROR_HANDLING.md` §1c. @public */
export type AuthTokenReason = "expired" | "malformed" | "not-authentic" | "unknown-key" | "unsupported-version";

/** A decoded token's payload and its two timestamps, in epoch milliseconds. @public */
export interface AuthTokenClaims {
  readonly payload: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** @public */
export interface AuthTokenOptions {
  now?: number;
}

/** Behavior configuration for the auth namespace. @public */
export interface AuthOptions<Bindings = Record<string, unknown>> {
  ring: KeyRingResolver<Bindings>;
  algorithms?: readonly AuthAlgorithm[];
}

/** The auth capabilities resolved for one request. @public */
export interface AuthServices {
  readonly algorithms: readonly AuthAlgorithm[];
  readonly keys: KeyRing;
}
