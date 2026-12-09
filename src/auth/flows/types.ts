import type { KeyRing } from "../../crypto/keyring/types";
import type { Logger } from "../../logging/types";
import type { Result } from "../../result/types";
import type { AuthFactorCaller } from "../factors/types";
import type { AuthFactorReason } from "../factors/types";
import type { AuthFactorRegistry } from "../factors/types";
import type { AuthFactorResolution } from "../factors/types";
import type { AuthFactorVerified } from "../factors/types";
import type { AuthFactorKind } from "../types";
import type { AuthNotifier } from "../types";
import type { AuthSecurityNotice } from "../types";
import type { AuthUser } from "../types";
import type { NonceStore } from "../types";
import type { OtpStateStore } from "../types";
import type { UserStore } from "../types";

/** Where a flow hands work that must outlive the response — `executionCtx.waitUntil` in a Worker. @public */
export type AuthDeferral = (work: Promise<unknown>) => void;

/** What one deferred issue did. @public */
export type AuthIssueOutcome = "challenged" | "decoyed" | "unavailable";

/** What a flow tells a visitor it has done, which is the same sentence for an address it knows and one it does not. @public */
export interface AuthFlowChallenge {
  readonly kind: AuthFactorKind;
  readonly expiresAt: number;
}

/** Why an address change was refused; `stale` is a link a newer request or a completed change has replaced. @public */
export type AuthEmailChangeReason = "consumed" | "deactivated" | "expired" | "stale" | "too-soon" | "unavailable" | "unchanged" | "unrecognized";

/** Where the confirmation link a change request mailed went, and when it stops working. @public */
export interface AuthEmailChangeRequest {
  readonly expiresAt: number;
  /** The address the mail actually went to — the account's own when it is verified, the new one otherwise. */
  readonly sentTo: string;
}

/** What answering a link did: forwarded a second link to the new address, or moved the account onto it. @public */
export type AuthEmailChangeConfirm =
  | { readonly status: "forwarded"; readonly sentTo: string; readonly expiresAt: number }
  | { readonly status: "moved"; readonly user: AuthUser };

/** Which link a token is: the one approving a move from the address held, or the one completing it at the new address. @public */
export type AuthEmailChangeStage = "approve" | "move";

/** What a confirmation link asks for, read without answering it. @public */
export interface AuthEmailChangeInspect {
  readonly stage: AuthEmailChangeStage;
  /** The address the account moves to. */
  readonly address: string;
}

/** What `createEmailChangeFlow` needs to confirm and apply an address change. @public */
export interface AuthEmailChangeOptions {
  keys: KeyRing;
  users: UserStore;
  nonces: NonceStore;
  notifier: AuthNotifier;
  defer: AuthDeferral;
  logger?: Logger;
  /** The link a confirmation mail carries, given the token that authorizes the change. */
  confirmUrl: (token: string) => string;
  ttlMs?: number;
  cooldownMs?: number;
}

/** Moves an account to a new address only once the old one has approved it and the new one has answered a link of its own. @public */
export interface AuthEmailChangeFlow {
  request(userId: string, email: string, at: number): Promise<Result<AuthEmailChangeRequest, AuthEmailChangeReason>>;
  inspect(token: string, at: number): Promise<Result<AuthEmailChangeInspect, AuthEmailChangeReason>>;
  confirm(token: string, at: number): Promise<Result<AuthEmailChangeConfirm, AuthEmailChangeReason>>;
}

/** Why an emailed-code unlock link was refused; `stale` is a link whose lock has since been cleared or replaced. @public */
export type AuthOtpUnlockReason = "consumed" | "expired" | "stale" | "unavailable" | "unrecognized";

/** What `createOtpUnlockFlow` needs to lift an emailed-code lock from its link. @public */
export interface AuthOtpUnlockOptions {
  keys: KeyRing;
  state: OtpStateStore;
  nonces: NonceStore;
}

/** Clears an account's emailed-code lock from the link mailed when it began, signing nobody in. @public */
export interface AuthOtpUnlockFlow {
  /** Reads the link without spending it, so a mail scanner's prefetch clears nothing. */
  inspect(token: string, at: number): Promise<Result<void, AuthOtpUnlockReason>>;
  /** Spends the link, then clears the lock it was minted against, answering whose account it cleared. */
  confirm(token: string, at: number): Promise<Result<{ readonly userId: string }, AuthOtpUnlockReason>>;
}

/** Why a sign-in was refused, in the detail an operator's log keeps. @public */
export type AuthSigninReason = AuthFactorReason | "deactivated";

/** The one refusal a visitor may be shown. @public */
export type AuthSigninNotice = "locked" | "throttled" | "unavailable" | "unrecognized" | "unusable";

/** What a completed sign-in establishes, including what the second-factor policy still demands. @public */
export interface AuthSignin {
  readonly user: AuthUser;
  readonly kind: AuthFactorKind;
  readonly resolution: AuthFactorResolution;
  /** As `AuthFactorVerified.guessed`, for the primary factor's code. */
  readonly guessed?: { readonly factorKind: AuthFactorKind; readonly guesses: number };
}

/** The stores an unknown address is answered with. @internal */
export interface AuthDecoyStores {
  readonly keys: KeyRing;
  readonly state: OtpStateStore;
}

/** What `createSigninFlow` needs to send and check a sign-in code. @public */
export interface AuthSigninOptions {
  keys: KeyRing;
  users: UserStore;
  state: OtpStateStore;
  factors: AuthFactorRegistry;
  defer: AuthDeferral;
  logger?: Logger;
}

/** Signs a visitor in through the registry's primary factor, then applies the second-factor policy. @public */
export interface AuthSigninFlow {
  request(email: string, at: number, caller: AuthFactorCaller): AuthFlowChallenge;
  complete(email: string, presented: string, at: number, caller: AuthFactorCaller): Promise<Result<AuthSignin, AuthSigninReason>>;
  requestStepUp(userId: string, kind: AuthFactorKind, at: number, caller: AuthFactorCaller): Promise<Result<AuthFlowChallenge, AuthSigninReason>>;
  stepUp(
    userId: string,
    kind: AuthFactorKind,
    presented: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<Result<AuthFactorVerified, AuthSigninReason>>;
}

/** What `createSignupFlow` needs to challenge a new address. @public */
export interface AuthSignupOptions {
  users: UserStore;
  factors: AuthFactorRegistry;
  defer: AuthDeferral;
  logger?: Logger;
}

/** Starts an account from an address, telling a registered address and a new one apart nowhere the caller can see. @public */
export interface AuthSignupFlow {
  request(email: string, at: number, caller: AuthFactorCaller): AuthFlowChallenge;
}

/** What `createSecurityNotices` and `deliverAuthSecurityNotice` send a security notice through. @public */
export interface AuthSecurityNoticesOptions {
  notifier: AuthNotifier;
  defer: AuthDeferral;
  logger?: Logger;
}

/** Tells an account holder about a security event, after the write that recorded it. @public */
export interface AuthSecurityNotices {
  /** Hands the notice to `defer` and returns at once; a delivery that fails is logged, never thrown. */
  send(to: string, notice: AuthSecurityNotice): void;
}
