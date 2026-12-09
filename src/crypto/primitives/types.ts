/** The SHA family an authenticator app may be provisioned with, per RFC 6238 §1.2. @internal */
export type HotpHash = "SHA-1" | "SHA-256" | "SHA-512";

/** How an HOTP code is derived: its length in digits and its HMAC hash. @internal */
export interface HotpOptions {
  digits?: number;
  hash?: HotpHash;
}

/** How a TOTP code is derived: the HOTP options, plus the step length and the clock's start. @internal */
export interface TotpOptions extends HotpOptions {
  period?: number;
  epoch?: number;
}
