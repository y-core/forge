import type { AuthCredential } from "../types";
import type { AuthUser } from "../types";
import type { ChallengeStore } from "../types";
import type { CredentialStore } from "../types";
import type { UserStore } from "../types";
import type { AuthAlgorithm } from "../types";
import type { AuthWriteOrigin } from "../types";

/** Every value the CTAP2 canonical CBOR subset can carry. @internal */
export type CborValue = number | bigint | string | boolean | null | undefined | Uint8Array<ArrayBuffer> | CborValue[] | Map<CborValue, CborValue>;

/** A decoded value together with how many bytes it consumed. @internal */
export interface CborDecoded {
  readonly value: CborValue;
  readonly bytesRead: number;
}

/** The COSE algorithm identifiers of the ML-DSA parameter sets. @internal */
export type CoseMlDsaAlgorithm = -48 | -49 | -50;

/** The WebCrypto algorithm name of an ML-DSA parameter set. @internal */
export type MlDsaAlgorithmName = "ML-DSA-44" | "ML-DSA-65" | "ML-DSA-87";

/** One ML-DSA parameter set: its WebCrypto name and the byte length of its raw public key. @internal */
export interface MlDsaParameterSet {
  readonly name: MlDsaAlgorithmName;
  readonly publicKeyBytes: number;
}

/** The `"raw-public"` overloads of SubtleCrypto that ML-DSA needs and the DOM lib does not yet declare. @internal */
export interface RawPublicSubtleCrypto {
  importKey(
    format: "raw-public",
    keyData: BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: readonly KeyUsage[],
  ): Promise<CryptoKey>;
  exportKey(format: "raw-public", key: CryptoKey): Promise<ArrayBuffer>;
}

/** The COSE algorithm identifiers a WebAuthn credential may be verified under. @internal */
export type CoseAlgorithm = -7 | -8 | -257 | CoseMlDsaAlgorithm;

/** A COSE public key reduced to the algorithm and the raw material WebCrypto imports. @internal */
export type CosePublicKey =
  | { readonly algorithm: -7; readonly curve: "P-256"; readonly point: Uint8Array<ArrayBuffer> }
  | { readonly algorithm: -8; readonly curve: "Ed25519"; readonly point: Uint8Array<ArrayBuffer> }
  | { readonly algorithm: -257; readonly modulus: Uint8Array<ArrayBuffer>; readonly exponent: Uint8Array<ArrayBuffer> }
  | { readonly algorithm: CoseMlDsaAlgorithm; readonly name: MlDsaAlgorithmName; readonly pub: Uint8Array<ArrayBuffer> };

/** Why authenticator data was refused. Each condition is its own reason. @public */
export type AuthDataReason = "invalid-backup-state" | "malformed" | "rp-id-mismatch" | "unsupported-key" | "user-not-present" | "user-not-verified";

/** The flags byte, spelled out. @public */
export interface AuthDataFlags {
  readonly userPresent: boolean;
  readonly userVerified: boolean;
  readonly backupEligible: boolean;
  readonly backedUp: boolean;
  readonly attestedCredentialData: boolean;
}

/** The attested credential a registration ceremony carries. @public */
export interface AttestedCredential {
  readonly credentialId: string;
  readonly publicKey: CosePublicKey;
  readonly publicKeyBytes: Uint8Array<ArrayBuffer>;
}

/** Authenticator data, parsed. @public */
export interface AuthData {
  readonly rpIdHash: Uint8Array<ArrayBuffer>;
  readonly flags: AuthDataFlags;
  readonly signCount: number;
  readonly attested?: AttestedCredential;
}

/** What the presented authenticator data is held against. @public */
export interface AuthDataExpectation {
  readonly rpId: string;
  readonly requireUserVerification: boolean;
  readonly requireAttestedCredential: boolean;
}

/** Why an authentication ceremony was refused. An unknown credential and a bad signature share one reason. @public */
export type PasskeyAuthenticationReason =
  | AuthDataReason
  | ClientDataReason
  | "account-deactivated"
  | "account-unverified"
  | "challenge-not-found"
  | "session-mismatch"
  | "sign-count-reused"
  | "unrecognized"
  | "unsupported-algorithm";

/** The assertion response of a finished ceremony, base64url as the browser's JSON carries it. @public */
export interface PasskeyAssertionResponse {
  readonly clientDataJSON: string;
  readonly authenticatorData: string;
  readonly signature: string;
  readonly userHandle?: string;
}

/** The credential a finished authentication ceremony posts back. @public */
export interface PasskeyAssertionCredential {
  readonly id: string;
  readonly response: PasskeyAssertionResponse;
}

/** One authentication ceremony, as it is presented for verification. @public */
export interface PasskeyAuthenticationInput {
  readonly sessionId: string;
  readonly credential: PasskeyAssertionCredential;
  /** Where the ceremony was made from, which the `factor-guesses` event its use may record names. */
  readonly origin: AuthWriteOrigin;
}

/** What an authentication ceremony is held against, and where its outcome is recorded. @public */
export interface PasskeyAuthenticationVerifyOptions {
  readonly rpId: string;
  readonly origin: string;
  readonly challenges: ChallengeStore;
  readonly credentials: CredentialStore;
  readonly users: UserStore;
  readonly requireUserVerification?: boolean;
  /** The COSE algorithms an assertion may be signed with, judged off the stored key; defaults to `AUTH_SUPPORTED_ALGORITHMS`. */
  readonly algorithms?: readonly AuthAlgorithm[];
}

/** What a passed authentication ceremony establishes, with the counter and flags it presented. @public */
export interface PasskeyAuthentication {
  readonly user: AuthUser;
  readonly credential: AuthCredential;
  readonly signCount: number;
  readonly backedUp: boolean;
  readonly userVerified: boolean;
  /** The wrong authenticator-app codes this use cleared, where they reached that factor's default `maxAttempts` and `factor-guesses` was recorded; `null` otherwise. */
  readonly guesses: number | null;
}

/** Which ceremony a `clientDataJSON` belongs to. @public */
export type PasskeyCeremony = "authenticate" | "register";

/** Why client data was refused. Each condition is its own reason, so a regression names the check. @public */
export type ClientDataReason = "challenge-mismatch" | "cross-origin" | "malformed" | "origin-mismatch" | "top-origin" | "type-mismatch";

/** The fields of `clientDataJSON` this verification reads. @public */
export interface ClientData {
  readonly type: string;
  readonly challenge: string;
  readonly origin: string;
  readonly crossOrigin?: boolean;
  /** The top-level origin of a cross-origin ceremony, kept so a client reporting one can be refused rather than silently ignored. */
  readonly topOrigin?: string;
}

/** What the presented client data is held against. @public */
export interface ClientDataExpectation {
  readonly ceremony: PasskeyCeremony;
  readonly challenge: string;
  readonly origin: string;
}

/** Anything this fixture's CBOR encoder writes. @internal */
export type CeremonyCborValue = number | string | Uint8Array<ArrayBuffer> | Map<CeremonyCborValue, CeremonyCborValue>;

/** A generated credential key pair, with the COSE encoding of its public half. @internal */
export interface PasskeyKeyPair {
  readonly algorithm: AuthAlgorithm;
  readonly cosePublicKey: Uint8Array<ArrayBuffer>;
  sign(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
}

/** What one authenticator-data blob declares. @internal */
export interface AuthenticatorDataFixture {
  readonly rpId: string;
  readonly flags: number;
  readonly signCount?: number;
  readonly credentialId?: Uint8Array<ArrayBuffer>;
  readonly cosePublicKey?: Uint8Array<ArrayBuffer>;
}

/** What one registration ceremony fixture declares. @internal */
export interface PasskeyRegistrationFixture {
  readonly key: PasskeyKeyPair;
  readonly rpId: string;
  readonly origin: string;
  readonly challenge: string;
  readonly credentialId: Uint8Array<ArrayBuffer>;
  readonly flags?: number;
  readonly signCount?: number;
  readonly fmt?: string;
  readonly attStmt?: Map<CeremonyCborValue, CeremonyCborValue>;
  readonly transports?: readonly string[];
  readonly trailing?: Uint8Array<ArrayBuffer>;
}

/** What one authentication ceremony fixture declares. @internal */
export interface PasskeyAssertionFixture {
  readonly key: PasskeyKeyPair;
  readonly rpId: string;
  readonly origin: string;
  readonly challenge: string;
  readonly credentialId: string;
  readonly flags?: number;
  readonly signCount?: number;
  readonly userHandle?: string;
  readonly signOver?: Uint8Array<ArrayBuffer>;
}

/** How firmly the authenticator must establish that the right person is present. @public */
export type UserVerification = "discouraged" | "preferred" | "required";

/** One entry of `pubKeyCredParams` — the shape `navigator.credentials` reads. @public */
export interface PublicKeyCredentialParameter {
  readonly type: "public-key";
  readonly alg: AuthAlgorithm;
}

/** One entry of `excludeCredentials` or `allowCredentials`. @public */
export interface PublicKeyCredentialDescriptor {
  readonly type: "public-key";
  readonly id: string;
  readonly transports?: readonly string[];
}

/** The options a registration ceremony hands the browser. @public */
export interface PasskeyRegistrationOptions {
  readonly rp: { readonly id: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string; readonly displayName: string };
  readonly challenge: string;
  readonly pubKeyCredParams: readonly PublicKeyCredentialParameter[];
  readonly timeout: number;
  readonly attestation: "none";
  readonly excludeCredentials: readonly PublicKeyCredentialDescriptor[];
  readonly authenticatorSelection: { readonly residentKey: "preferred" | "required"; readonly userVerification: UserVerification };
}

/** The options an authentication ceremony hands the browser. @public */
export interface PasskeyRequestOptions {
  readonly rpId: string;
  readonly challenge: string;
  readonly timeout: number;
  readonly userVerification: UserVerification;
  readonly allowCredentials: readonly PublicKeyCredentialDescriptor[];
}

/** What both ceremonies need to know about this deployment. @public */
export interface PasskeyCeremonyOptions {
  rpId: string;
  rpName: string;
  challenges: ChallengeStore;
  credentials: CredentialStore;
  algorithms?: readonly AuthAlgorithm[];
  userVerification?: UserVerification;
  residentKey?: "preferred" | "required";
  ttlSeconds?: number;
  challengeBytes?: number;
}

/** Who the credential is being registered for — `userHandle` is the base64url form of the `webauthnId` `UserStore.setWebAuthnIdIfAbsent` mints. @public */
export interface PasskeyRegistrationSubject {
  readonly userId: string;
  readonly userHandle: string;
  readonly name: string;
  readonly displayName: string;
  readonly sessionId: string;
}

/** Why a registration ceremony was refused. Each condition is its own reason. @public */
export type PasskeyRegistrationReason =
  | AuthDataReason
  | ClientDataReason
  | "attestation-not-empty"
  | "challenge-not-found"
  | "credential-id-mismatch"
  | "session-mismatch"
  | "subject-mismatch"
  | "unsupported-algorithm"
  | "unsupported-attestation";

/** The attestation response of a finished ceremony, base64url as the browser's JSON carries it. @public */
export interface PasskeyRegistrationResponse {
  readonly clientDataJSON: string;
  readonly attestationObject: string;
  readonly transports?: readonly string[];
}

/** The credential a finished registration ceremony posts back. @public */
export interface PasskeyRegistrationCredential {
  readonly id: string;
  readonly response: PasskeyRegistrationResponse;
}

/** One registration ceremony, as it is presented for verification. @public */
export interface PasskeyRegistrationInput {
  readonly sessionId: string;
  readonly userId: string;
  readonly credential: PasskeyRegistrationCredential;
  readonly label?: string | null;
  /** Where the registration was made from, which the `factor-added` event it records names. */
  readonly origin: AuthWriteOrigin;
}

/** What a registration ceremony is held against, and where the credential it establishes is written. @public */
export interface PasskeyRegistrationVerifyOptions {
  readonly rpId: string;
  readonly origin: string;
  readonly challenges: ChallengeStore;
  readonly credentials: CredentialStore;
  readonly algorithms?: readonly AuthAlgorithm[];
  readonly requireUserVerification?: boolean;
}
