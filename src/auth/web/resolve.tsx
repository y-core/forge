/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import type { AppContext } from "../../context/types";
import { issueCsrfToken } from "../../form/csrf";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { isPartial } from "../../render/htmx/htmx-headers";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { addFormActionOrigin } from "../../security/headers";
import { sessionCtx } from "../../session/session";
import type { OtpLength } from "../../ui/core/types";
import { v } from "../../validation/mod";
import { AUTH_SECOND_FACTORS, AUTH_UUID_SHAPE } from "../config";
import type {
  AuthFactorResolution,
  AuthFactorService,
  EnrollableFactorService,
  RecoveryCodeFactorService,
  TotpAppEnrollment,
} from "../factors/types";
import type { AuthSecondFactorKind } from "../factors/types";
import type { AuthCredential, AuthFactor, AuthFactorKind, AuthStoreResult } from "../types";
import { AUTH_COPY, authAdminRefusal } from "./content";
import {
  adminRefusalCtx,
  approvalCtx,
  authAdmitted,
  authEnrollmentWindow,
  authFreshStepUpWindow,
  authStepUpOwed,
  authStepUpWindow,
  redirectWithReturn,
  stepUpHolds,
} from "./guards";
import { authCtx, authFactorCaller, authSignedInAt, clearAuthSession, NO_SESSION } from "./identity";
import {
  authNow,
  authCsrfNames,
  authEnrollable,
  authPasskeyContract,
  authReplaceableTotp,
  authAskedReturn,
  authReturnPath,
  authReturnQuery,
  authServices,
  authSettledPath,
  authTotpApp,
  authTurnstileWidget,
  notFound,
  unavailable,
} from "./options";
import {
  AUTH_EMAIL_CHANGE_TOKEN_PARAM,
  AUTH_FACTOR_PARAM,
  AUTH_NOTICE_SESSION_KEY,
  AUTH_RECOVERED_PARAM,
  AUTH_RESENT_PARAM,
  AUTH_RETURN_PARAM,
  AUTH_SIGNIN_EXPIRED_PARAM,
  AUTH_TOTP_REMOVED_PARAM,
  AUTH_UNLOCKED_PARAM,
  AUTH_UNLOCK_TOKEN_PARAM,
} from "./paths";
import { authEnrollTarget, listAuthEnrollmentPaths, authWithQuery } from "./paths";
import { createAuthRedirect } from "./redirect";
import { AUTH_VIEWS } from "./render";
import { readAuthReturnCookie, rememberAuthReturn } from "./return";
import { createAuthActivityPageSchema, createAuthAdminSearchSchema } from "./schemas";
import type { AuthIdentity } from "./types";
import type {
  AuthConsoleOptions,
  AuthJourneyClient,
  AuthJourneyOptions,
  AuthPageState,
  AuthRequestSurface,
  AuthWebOptions,
  AuthWebPaths,
} from "./types";
import type { AuthViewName, AuthViewProps } from "./types";
import type { AuthGuardName } from "./types";
import type { AuthVerifyDemand, AuthViewRequest, AuthViewResolved } from "./types";
import type { AuthOnboardingRefusal, AuthRecoveryStanding } from "./types";
import { authBackToApp } from "./views/journey";
import { isAuthNotice } from "./views/layout";
import type { AdminUserConsole, AuthFactorRow, AuthFactorsViewProps } from "./views/types";
import type { AuthFactorChoice, AuthPasskeyContract } from "./views/types";
import type { AuthOnboarding, AuthReturnLink, AuthTopBar, AuthTopBarLink } from "./views/types";
import type { EmailChangeConfirmState } from "./views/types";
import type { PasskeyListViewProps } from "./views/types";
import type { TotpEnrollState, TotpEnrollViewProps } from "./views/types";

const ADMIN_PAGE_SIZE = 25;

const ACTIVITY_PAGE_SIZE = 25;

const ADMIN_ACTIVITY_SIZE = 10;

const FORBIDDEN = "Forbidden";

const TOTP_REMOVED = "Your authenticator app was removed before the replacement finished. Add one again below.";

/** What a refused code says once the setup it answered has lapsed. @internal */
export const AUTH_TOTP_SETUP_RESTARTED = "That setup expired. Remove the entry you just added to your app, then start again below.";

/** What the verify page says of a factor its wrong codes have locked, on its GET and on a refused code. @internal */
export const AUTH_FACTOR_LOCKED_NOTICE =
  "Too many wrong codes, so this method is locked. Choose another method below, or ask an administrator to reset your account if you have none.";

/** The refusal an authenticated request without the role its target demands gets: the one `requireAdmin` published, or a plain-text 403 where none ran. @internal */
export function forbidden<Bindings>(c: AppContext<Bindings>): Response | Promise<Response> {
  const refusal = adminRefusalCtx.getOptional(c);
  return refusal === undefined ? new Response(FORBIDDEN, { status: 403 }) : refusal();
}

// `authCtx` and nothing else: a page's data is read for whoever a guard established, so a route that
// ran neither guard resolves nobody rather than reading the session the guards were meant to judge.
/** Who this request is, as `resolveAuth` or `requireAuth` established it; `resolveAuth` judged no owed step-up. @internal */
export function resolveAuthViewer<Bindings>(c: AppContext<Bindings>): AuthIdentity | null {
  return authCtx.getOptional(c) ?? null;
}

/** Who this request is once `requireAuth` admitted it, and `null` for an identity `resolveAuth` alone established. @internal */
export function resolveAdmittedViewer<Bindings>(c: AppContext<Bindings>): AuthIdentity | null {
  return authAdmitted(c) ? resolveAuthViewer(c) : null;
}

async function offeredEnrollments(services: AuthRequestSurface, userId: string): Promise<AuthFactor[] | null> {
  const listed = await services.enrollments.listByUser(userId);
  if (!listed.ok) return null;
  return services.factors.offered
    .filter((service) => service.enrollment === "explicit")
    .flatMap((service) => listed.data.filter((factor) => factor.kind === service.kind));
}

function confirmedKindsOf(enrollments: readonly AuthFactor[]): AuthFactorKind[] {
  return enrollments.filter((factor) => factor.confirmedAt !== null).map((factor) => factor.kind);
}

async function lockedKindsOf(
  services: AuthRequestSurface,
  userId: string,
  kinds: readonly AuthFactorKind[],
): Promise<readonly AuthFactorKind[] | null> {
  if (!kinds.some((kind) => (AUTH_SECOND_FACTORS as readonly AuthFactorKind[]).includes(kind))) return [];
  const listed = await services.enrollments.listByUser(userId);
  if (!listed.ok) return null;
  return listed.data
    .filter((factor) => factor.confirmedAt !== null && factor.lockedAt !== null && kinds.includes(factor.kind))
    .map((factor) => factor.kind);
}

function stepUpDemand<Bindings>(
  c: AppContext<Bindings>,
  services: AuthRequestSurface,
  identity: AuthIdentity,
  kinds: readonly AuthFactorKind[],
  resolution: AuthFactorResolution,
  locked: readonly AuthFactorKind[],
): AuthVerifyDemand {
  const asked = c.url.searchParams.get(AUTH_FACTOR_PARAM);
  const first = kinds[0];
  const unlocked = kinds.find((held) => held !== "recovery-code" && !locked.includes(held));
  const kind = kinds.find((held) => held === asked) ?? (first !== undefined && locked.includes(first) ? (unlocked ?? first) : first);
  const service = kind === undefined ? services.factors.primary : (services.factors.find(kind) ?? services.factors.primary);
  return {
    factor: service.kind,
    digits: service.codeDigits,
    identity,
    owed: "step-up",
    kinds,
    resolution,
    locked: kind !== undefined && locked.includes(kind),
  };
}

async function lockAwareStepUpDemand<Bindings>(
  c: AppContext<Bindings>,
  services: AuthRequestSurface,
  identity: AuthIdentity,
  kinds: readonly AuthFactorKind[],
  resolution: AuthFactorResolution,
): Promise<AuthVerifyDemand> {
  const locked = await lockedKindsOf(services, identity.userId, kinds);
  if (locked === null) return unknownDemand(services, identity);
  return stepUpDemand(c, services, identity, kinds, resolution, locked);
}

function unknownDemand(services: AuthRequestSurface, identity: AuthIdentity): AuthVerifyDemand {
  const primary = services.factors.primary;
  return { factor: primary.kind, digits: primary.codeDigits, identity, owed: "unknown", kinds: [], resolution: null, locked: false };
}

function enrollmentStepUpHolds<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, stepUpAt: number | null): boolean {
  // AUTH_FLOWS.md §9b: verify and the enrollment pages judge a mark alike.
  const { maxAgeMs, now } = authEnrollmentWindow(c, authStepUpWindow(c)?.now ?? authNow(options));
  return stepUpHolds(stepUpAt, maxAgeMs, now);
}

/** What the verify page is presenting: the resolution's demand, and whichever of its step-up kinds the URL chose or, unasked, the first not locked. @internal */
export async function resolveAuthVerifyDemand<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  services: AuthRequestSurface,
  identity: AuthIdentity | null,
): Promise<AuthVerifyDemand> {
  const primary = services.factors.primary;
  if (identity === null)
    return { factor: primary.kind, digits: primary.codeDigits, identity: null, owed: null, kinds: [], resolution: null, locked: false };

  const resolved = await services.factors.resolve(identity.userId);
  if (!resolved.ok) return unknownDemand(services, identity);
  if (resolved.data.status === "enrollment-required") {
    const { stepUpKinds } = resolved.data;
    const stale = stepUpKinds.length > 0 && !enrollmentStepUpHolds(c, options, identity.stepUpAt);
    if (stale || authStepUpOwed(resolved.data, identity.stepUpAt, authStepUpWindow(c)))
      return lockAwareStepUpDemand(c, services, identity, stepUpKinds, resolved.data);
    const kinds = resolved.data.kinds;
    return { factor: primary.kind, digits: primary.codeDigits, identity, owed: "enrollment", kinds, resolution: resolved.data, locked: false };
  }
  if (resolved.data.status === "satisfied") return lockAwareStepUpDemand(c, services, identity, [primary.kind], resolved.data);
  return lockAwareStepUpDemand(c, services, identity, resolved.data.kinds, resolved.data);
}

function countsRecoveryCodes(service: AuthFactorService): service is RecoveryCodeFactorService {
  return service.kind === "recovery-code" && "remaining" in service && typeof service.remaining === "function";
}

async function standingOf(
  services: AuthRequestSurface,
  userId: string,
  confirmedKinds: readonly AuthFactorKind[],
): Promise<AuthRecoveryStanding | null> {
  const recoverable = AUTH_SECOND_FACTORS.some((kind) => confirmedKinds.includes(kind));
  const confirmed = confirmedKinds.includes("recovery-code");
  const service = services.factors.find("recovery-code");
  if (!confirmed || service === undefined || !countsRecoveryCodes(service)) return { recoverable, confirmed, remaining: null };
  const remaining = await service.remaining(userId);
  if (!remaining.ok) return null;
  return { recoverable, confirmed, remaining: remaining.data };
}

/** Where `userId` stands on recovery codes, or `null` when a store behind the answer is down. @internal */
export async function resolveRecoveryStanding(services: AuthRequestSurface, userId: string): Promise<AuthRecoveryStanding | null> {
  const enrollments = await offeredEnrollments(services, userId);
  return enrollments === null ? null : standingOf(services, userId, confirmedKindsOf(enrollments));
}

/** Whether the recovery-code page is onboarding's last step: a factor is mandatory and no set was ever confirmed. @internal */
export function isRecoveryOnboarding(services: AuthRequestSurface, standing: AuthRecoveryStanding): boolean {
  return services.factors.mandatory.length > 0 && !standing.confirmed;
}

function heldSecondKinds(resolution: AuthFactorResolution): readonly AuthFactorKind[] {
  if (resolution.status === "enrollment-required") return resolution.stepUpKinds;
  if (resolution.status === "step-up-required") return resolution.kinds;
  return [];
}

function onwardTo<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, page: string, otherwise: string): string {
  return new URL(otherwise, c.url).pathname === page ? otherwise : authReturnQuery(c, options, page);
}

async function afterFactorTarget<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: Pick<AuthIdentity, "userId">,
  enrolled: AuthSecondFactorKind | null,
  otherwise: string,
  resolution?: AuthFactorResolution,
): Promise<Result<string, Response>> {
  const services = await authServices(c, options);
  const resolved = resolution === undefined ? await services.factors.resolve(identity.userId) : ok(resolution);
  if (!resolved.ok) return err(unavailable());
  const owed = resolved.data.status === "enrollment-required" ? resolved.data.kinds.filter((kind) => kind !== enrolled) : [];
  if (owed.length > 0) {
    const enrollment = authEnrollTarget(listAuthEnrollmentPaths(options.paths.auth), owed);
    return ok(enrollment === undefined ? authSettledPath(options) : onwardTo(c, options, enrollment, otherwise));
  }
  const standing = await standingOf(services, identity.userId, heldSecondKinds(resolved.data));
  if (standing === null) return err(unavailable());
  const recoverable = standing.recoverable || enrolled !== null;
  const owesCodes = recoverable && (!standing.confirmed || standing.remaining === 0);
  return ok(owesCodes ? onwardTo(c, options, options.paths.account.recoveryCodes(), otherwise) : otherwise);
}

function recoveredFactorsPath<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, otherwise: string): string {
  const factors = options.paths.account.factors();
  const next = sanitizeRedirectPath(otherwise, "");
  const carried = next === "" || new URL(next, c.url).pathname === factors ? {} : { [options.returnParam ?? "next"]: next };
  return options.paths.account.factors({}, { searchParams: { [AUTH_RECOVERED_PARAM]: "1", ...carried } });
}

/** Where a completed step-up sends the visitor — to repair, to an enrollment still owed, to codes still owed, or `otherwise` — or the 503 a failed read answers. @internal */
export function authAfterStepUpTarget<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: Pick<AuthIdentity, "userId">,
  verified: AuthFactorKind,
  otherwise: string,
  resolution?: AuthFactorResolution,
): Promise<Result<string, Response>> {
  if (verified === "recovery-code") return Promise.resolve(ok(recoveredFactorsPath(c, options, otherwise)));
  return afterFactorTarget(c, options, identity, null, otherwise, resolution);
}

/** Where enrolling `enrolled` sends the visitor, judged as though it were already confirmed, or the 503 a failed read answers. @internal */
export function authAfterEnrollTarget<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: Pick<AuthIdentity, "userId">,
  enrolled: AuthSecondFactorKind,
  otherwise: string,
): Promise<Result<string, Response>> {
  return afterFactorTarget(c, options, identity, enrolled, otherwise);
}

/** Where an established identity that owes no step-up belongs instead, or `null` when the page stands. @internal */
export function authVerifyDetour<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, demand: AuthVerifyDemand): Response | null {
  if (demand.owed === null || demand.owed === "step-up") return null;
  if (demand.owed === "unknown") return unavailable();
  const enrollment = authEnrollTarget(listAuthEnrollmentPaths(options.paths.auth), demand.kinds);
  return createAuthRedirect(c, enrollment === undefined ? authSettledPath(options) : authReturnQuery(c, options, enrollment));
}

/** Whether this request's step-up is outside the fresh window, or no fresh window was set. @internal */
export function authStepUpStale<Bindings>(c: AppContext<Bindings>, identity: AuthIdentity): boolean {
  const fresh = authFreshStepUpWindow(c);
  return fresh === undefined || !stepUpHolds(identity.stepUpAt, fresh.maxAgeMs, fresh.now);
}

// Why a held factor is passed before any enrollment: AUTH_FLOWS.md §9b.
/** What refuses enrolling `kind` on the onboarding pages, or `null` when this session may. @internal */
export async function authOnboardingRefusal<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  services: AuthRequestSurface,
  identity: AuthIdentity,
  kind: AuthFactorKind,
): Promise<AuthOnboardingRefusal | null> {
  const resolved = await services.factors.resolve(identity.userId);
  if (!resolved.ok) return "unavailable";
  const owed = resolved.data;
  if (owed.status !== "enrollment-required" || !owed.kinds.includes(kind)) return "not-owed";
  if (owed.stepUpKinds.length > 0) return enrollmentStepUpHolds(c, options, identity.stepUpAt) ? null : "step-up";
  const fresh = authEnrollmentWindow(c, authNow(options));
  const signedIn = await authSignedInAt(sessionCtx.get(c, NO_SESSION), services.sessions, fresh.now);
  if (!signedIn.ok) return "unavailable";
  return stepUpHolds(signedIn.data, fresh.maxAgeMs, fresh.now) ? null : "signin";
}

function authOnboarding(services: AuthRequestSurface): AuthOnboarding {
  const codes: readonly AuthFactorKind[] = services.factors.find("recovery-code") === undefined ? [] : ["recovery-code"];
  return { steps: [services.factors.primary.kind, ...services.factors.mandatory, ...codes] };
}

// Ended and not renewed in place: a code from the mailbox alone must not extend a session that may enroll a factor (AUTH_FLOWS.md §9b).
// Not `signOutAuthHost`, which would also forget the app the visitor came from.
/** Ends the session an onboarding refusal of `signin` names, keeping the visitor's other session data. @internal */
export function endStaleOnboarding<Bindings>(c: AppContext<Bindings>, services: AuthRequestSurface): Promise<AuthStoreResult<void>> {
  return clearAuthSession(sessionCtx.get(c, NO_SESSION), services.sessions, { keepVisitorData: true });
}

/** The page answer to an onboarding refusal: a stale step-up is sent to verify and brought back to `page`, and a stale sign-in is ended and sent to sign-in with the return-to the visitor came with. @internal */
export async function authOnboardingDetour<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  services: AuthRequestSurface,
  refusal: AuthOnboardingRefusal,
  page: string,
): Promise<Response> {
  if (refusal === "unavailable") return unavailable();
  if (refusal === "not-owed") return notFound();
  const { auth } = options.paths;
  if (refusal === "signin") {
    const ended = await endStaleOnboarding(c, services);
    if (!ended.ok) return unavailable();
    return createAuthRedirect(c, authWithQuery(authReturnQuery(c, options, auth.signin()), AUTH_SIGNIN_EXPIRED_PARAM, "1"));
  }
  const returnTo = { searchParams: { [options.returnParam ?? "next"]: authReturnQuery(c, options, page) } };
  return createAuthRedirect(c, auth.verify.show({}, returnTo));
}

// Checked in code and not left to `require-fresh-step-up`: that guard can be opted out of and lets a
// `GET` through, and these pages hand out a way past the second factor on a session cookie alone.
/** The redirect to verify, returning to `next`, for a session whose step-up is outside the fresh window; `null` when it is inside. @internal */
export function authStaleStepUpDetour<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  next: string,
): Response | null {
  if (!authStepUpStale(c, identity)) return null;
  return createAuthRedirect(c, options.paths.auth.verify.show({}, { searchParams: { [options.returnParam ?? "next"]: next } }));
}

const FIELD_WIDTHS: readonly OtpLength[] = [4, 5, 6, 7, 8];

function codeWidth(digits: number | null): OtpLength | undefined {
  return FIELD_WIDTHS.find((width) => width === digits);
}

type AuthViewViewer<Name extends AuthViewName> = "require-auth" extends (typeof AUTH_VIEW_GUARDS)[Name][number]
  ? AuthIdentity
  : AuthIdentity | null;

type AuthViewResolver<Name extends AuthViewName> = <Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  viewer: AuthViewViewer<Name>,
  state: AuthPageState,
) => Promise<Result<AuthViewProps[Name], Response>>;

function signedInEntryTarget<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): string {
  const asked = authAskedReturn(c, options);
  if (asked === null) return authSettledPath(options);
  const { auth } = options.paths;
  const page = new URL(asked, c.url).pathname;
  return page === auth.signin() || page === auth.signup() ? authSettledPath(options) : asked;
}

async function resolveSignin<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  viewer: AuthIdentity | null,
  state: AuthPageState,
): Promise<Result<AuthViewProps["signin"], Response>> {
  if (viewer !== null && c.method === "GET") return err(createAuthRedirect(c, signedInEntryTarget(c, options)));
  const { auth } = options.paths;
  const submitPath = auth.signinSubmit();
  const turnstile = await authTurnstileWidget(c, options, "signin");

  return ok({
    // The action carries the return-to and the token is minted without it: the CSRF policy binds a
    // token to the path alone, so a query on the minted path is a 403 on every submission.
    submitPath: authReturnQuery(c, options, submitPath),
    signupPath: authReturnQuery(c, options, auth.signup()),
    csrfToken: await issueCsrfToken(c, submitPath),
    ...authCsrfNames(c),
    email: state.email,
    fieldError: state.fieldError,
    error: state.error,
    turnstile,
    unlocked: state.error === undefined && c.url.searchParams.has(AUTH_UNLOCKED_PARAM),
    expired: state.error === undefined && c.url.searchParams.has(AUTH_SIGNIN_EXPIRED_PARAM),
    icon: options.icon,
  });
}

function signupAddsSecondFactor(services: AuthRequestSurface): boolean {
  return services.factors.mandatory.length > 0;
}

async function resolveSignup<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  viewer: AuthIdentity | null,
  state: AuthPageState,
): Promise<Result<AuthViewProps["signup"], Response>> {
  if (viewer !== null && c.method === "GET") return err(createAuthRedirect(c, signedInEntryTarget(c, options)));
  const services = await authServices(c, options);
  const { auth } = options.paths;
  const submitPath = auth.signupSubmit();
  const addsSecondFactor = signupAddsSecondFactor(services);
  const turnstile = await authTurnstileWidget(c, options, "signup");

  return ok({
    submitPath: authReturnQuery(c, options, submitPath),
    signinPath: authReturnQuery(c, options, auth.signin()),
    addsSecondFactor,
    ...(codeWidth(services.factors.primary.codeDigits) === undefined ? {} : { codeDigits: codeWidth(services.factors.primary.codeDigits) }),
    csrfToken: await issueCsrfToken(c, submitPath),
    ...authCsrfNames(c),
    email: state.email,
    fieldError: state.fieldError,
    error: state.error,
    turnstile,
    icon: options.icon,
  });
}

async function resolveSignoutConfirm<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  _viewer: AuthIdentity | null,
  _state: AuthPageState,
): Promise<Result<AuthViewProps["signoutConfirm"], Response>> {
  const submitPath = options.paths.auth.signout();
  return ok({ submitPath, csrfToken: await issueCsrfToken(c, submitPath), ...authCsrfNames(c) });
}

async function resolveUnlock<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  _viewer: AuthIdentity | null,
  _state: AuthPageState,
): Promise<Result<AuthViewProps["unlock"], Response>> {
  const submitPath = options.paths.auth.unlockSubmit();
  const token = c.url.searchParams.get(AUTH_UNLOCK_TOKEN_PARAM);
  const valid = token !== null && (await (await authServices(c, options)).otpUnlock.inspect(token, authNow(options))).ok;
  return ok({
    submitPath,
    signinPath: options.paths.auth.signin(),
    csrfToken: await issueCsrfToken(c, submitPath),
    ...authCsrfNames(c),
    token: valid ? token : null,
    icon: options.icon,
  });
}

const RESENT_STAMP = /^\d{1,15}$/;

function resendWaitFor(stamp: string | null, reissueAfterMs: number | null, now: number): number | undefined {
  if (reissueAfterMs === null || stamp === null || !RESENT_STAMP.test(stamp)) return undefined;
  const remaining = Math.min(Number(stamp), now) + reissueAfterMs - now;
  return remaining > 0 ? remaining : undefined;
}

async function resolveVerify<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  viewer: AuthIdentity | null,
  state: AuthPageState,
): Promise<Result<AuthViewProps["verify"], Response>> {
  const services = await authServices(c, options);
  const { auth } = options.paths;
  const submitPath = auth.verify.submit();
  const demand = await resolveAuthVerifyDemand(c, options, services, viewer);
  const detour = authVerifyDetour(c, options, demand);
  if (detour !== null) return err(detour);
  // Arriving mails nothing — a `GET` with a side effect is one a cross-site navigation can trigger —
  // so a re-proof's code is sent only by the resend `POST`, and the page says so until one has been.
  const reproof = demand.identity !== null && demand.owed === "step-up" && demand.kinds.includes(services.factors.primary.kind);
  const usesPasskey = demand.factor === "passkey";
  const resendPath = demand.factor === "email-otp" ? auth.verify.resend() : undefined;
  const reissueAfterMs = services.factors.find(demand.factor)?.reissueAfterMs ?? null;
  const resendWaitMs = resendWaitFor(c.url.searchParams.get(AUTH_RESENT_PARAM), reissueAfterMs, authNow(options));
  const turnstile = await authTurnstileWidget(c, options, "verify");
  const resendTurnstile = resendPath === undefined ? undefined : await authTurnstileWidget(c, options, "resend");
  const ceremony = auth.verify.ceremony.begin();
  const ceremonyFinish = auth.verify.ceremony.finish();
  const stepUp = demand.owed === "step-up" && demand.identity !== null ? demand.identity : null;
  const asking = (path: string, kind: AuthFactorKind) => authWithQuery(authReturnQuery(c, options, path), AUTH_FACTOR_PARAM, kind);
  const choices: AuthFactorChoice[] = demand.kinds.map((kind) => ({ kind, href: asking(auth.verify.show(), kind) }));
  const passkeyContract = async (): Promise<Result<AuthPasskeyContract, Response>> => {
    const redirect =
      stepUp === null
        ? ok(authReturnPath(c, options))
        : await authAfterStepUpTarget(c, options, stepUp, "passkey", authReturnPath(c, options), demand.resolution ?? undefined);
    if (!redirect.ok) return err(redirect.error);
    return ok(await authPasskeyContract(c, "authentication", ceremony, ceremonyFinish, redirect.data));
  };
  const passkey = usesPasskey ? await passkeyContract() : undefined;
  if (passkey !== undefined && !passkey.ok) return err(passkey.error);

  return ok({
    factor: demand.factor,
    ...(codeWidth(demand.digits) === undefined ? {} : { codeDigits: codeWidth(demand.digits) }),
    passkey: passkey?.data,
    ...(stepUp === null || choices.length < 2 ? {} : { choices }),
    submitPath: stepUp === null ? authReturnQuery(c, options, submitPath) : asking(submitPath, demand.factor),
    ...(resendPath === undefined ? {} : { resendPath: authReturnQuery(c, options, resendPath) }),
    signinPath: auth.signin(),
    ...(stepUp === null ? {} : { signoutPath: auth.signout() }),
    csrfToken: await issueCsrfToken(c, submitPath),
    // Its own token: the CSRF policy binds one to the path it was minted for, and this page posts to two.
    ...(resendPath === undefined ? {} : { resendToken: await issueCsrfToken(c, resendPath) }),
    resent: c.url.searchParams.has(AUTH_RESENT_PARAM),
    ...(reproof && c.method === "GET" && !c.url.searchParams.has(AUTH_RESENT_PARAM) ? { codeSent: false } : {}),
    ...(resendWaitMs === undefined ? {} : { resendWaitMs }),
    ...authCsrfNames(c),
    email: state.email,
    fieldError: state.fieldError,
    error: state.error ?? (demand.locked && c.method === "GET" ? AUTH_FACTOR_LOCKED_NOTICE : undefined),
    turnstile,
    ...(resendTurnstile === undefined ? {} : { resendTurnstile }),
    icon: options.icon,
  });
}

async function resolveEnrollPasskey<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["enrollPasskey"], Response>> {
  const services = await authServices(c, options);
  const { auth } = options.paths;
  const offered = authEnrollable(services, "passkey");
  if (!offered.ok) return err(offered.error);
  const refusal = await authOnboardingRefusal(c, options, services, identity, "passkey");
  if (refusal !== null) return err(await authOnboardingDetour(c, options, services, refusal, auth.enroll.passkey()));

  const redirect = await authAfterEnrollTarget(c, options, identity, "passkey", authReturnPath(c, options));
  if (!redirect.ok) return err(redirect.error);
  return ok({
    contract: await authPasskeyContract(c, "registration", auth.enroll.ceremony.begin(), auth.enroll.ceremony.finish(), redirect.data),
    exit: { kind: "signout", path: auth.signout(), csrfToken: await issueCsrfToken(c, auth.signout()) },
    ...authCsrfNames(c),
    email: identity.email,
    error: state.error,
    icon: options.icon,
  });
}

async function resolveAccountEnrollPasskey<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountPasskeyEnroll"], Response>> {
  const services = await authServices(c, options);
  const { account } = options.paths;
  const offered = authEnrollable(services, "passkey");
  if (!offered.ok) return err(offered.error);
  const detour = authStaleStepUpDetour(c, options, identity, account.passkeyEnroll());
  if (detour !== null) return err(detour);

  const redirect = await authAfterEnrollTarget(c, options, identity, "passkey", account.passkeys());
  if (!redirect.ok) return err(redirect.error);
  return ok({
    contract: await authPasskeyContract(c, "registration", account.passkeyCeremony.begin(), account.passkeyCeremony.finish(), redirect.data),
    exit: { kind: "back", path: account.passkeys() },
    ...authCsrfNames(c),
    email: identity.email,
    error: state.error,
    icon: options.icon,
  });
}

async function passkeyPage<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
  only: string | undefined,
): Promise<Result<PasskeyListViewProps, Response>> {
  const services = await authServices(c, options);
  const { account } = options.paths;
  const offered = authEnrollable(services, "passkey");
  if (!offered.ok) return err(offered.error);

  const listed = await services.credentials.listByUser(identity.userId);
  if (!listed.ok) return err(unavailable());
  const credentials = only === undefined ? listed.data : listed.data.filter((credential) => credential.id === only);
  if (only !== undefined && credentials.length === 0) return err(notFound());

  return ok({
    rows: await Promise.all(
      credentials.map(async (credential) => ({ credential, csrfToken: await issueCsrfToken(c, account.passkeyRemove({ id: credential.id })) })),
    ),
    mandatory: listed.data.length === 1 && services.factors.mandatory.includes("passkey"),
    paths: account,
    enrollPath: account.passkeyEnroll(),
    backupPrompt: only === undefined && listed.data.length === 1,
    error: state.error,
    ...authCsrfNames(c),
    icon: options.icon,
  });
}

function resolvePasskeyList<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountPasskeys"], Response>> {
  return passkeyPage(c, options, identity, state, undefined);
}

function resolvePasskey<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountPasskey"], Response>> {
  const id = c.params.id;
  return id === undefined ? Promise.resolve(err(notFound())) : passkeyPage(c, options, identity, state, id);
}

async function resolvePasskeyEdit<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountPasskeyEdit"], Response>> {
  const services = await authServices(c, options);
  const { account } = options.paths;
  const offered = authEnrollable(services, "passkey");
  if (!offered.ok) return err(offered.error);
  const id = c.params.id;
  if (id === undefined) return err(notFound());

  const listed = await services.credentials.listByUser(identity.userId);
  if (!listed.ok) return err(unavailable());
  const credential = listed.data.find((held) => held.id === id);
  if (credential === undefined) return err(notFound());

  return ok({
    credential,
    renamePath: account.passkeyRename({ id }),
    cancelPath: account.passkeys(),
    csrfToken: await issueCsrfToken(c, account.passkeyRename({ id })),
    ...authCsrfNames(c),
    fieldError: state.fieldError,
    icon: options.icon,
  });
}

interface TotpPageTargets {
  readonly enrollPath: string;
  readonly beginPath: string;
  readonly removePath?: string | undefined;
  readonly replacePath?: string | undefined;
}

async function totpViewProps<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  service: EnrollableFactorService,
  enrollState: TotpEnrollState,
  targets: TotpPageTargets,
  mandatory: boolean,
  state: AuthPageState,
): Promise<TotpEnrollViewProps> {
  const posts =
    enrollState.status === "unstarted"
      ? enrollState.beginPath
      : enrollState.status === "enrolled"
        ? (targets.removePath ?? targets.enrollPath)
        : targets.enrollPath;
  return {
    state: enrollState,
    enrollPath: targets.enrollPath,
    ...(targets.removePath === undefined ? {} : { removePath: targets.removePath }),
    ...(targets.replacePath === undefined ? {} : { replacePath: targets.replacePath }),
    csrfToken: await issueCsrfToken(c, new URL(posts, c.url).pathname),
    ...authCsrfNames(c),
    mandatory,
    ...(codeWidth(service.codeDigits) === undefined ? {} : { codeDigits: codeWidth(service.codeDigits) }),
    ...(service.codePeriodSeconds === null ? {} : { codePeriodSeconds: service.codePeriodSeconds }),
    fieldError: state.fieldError,
    error: state.error,
    icon: options.icon,
  };
}

async function totpPage<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
  targets: TotpPageTargets,
  staleDetour: Response | null,
  onboarding?: AuthOnboarding,
): Promise<Result<TotpEnrollViewProps, Response>> {
  const services = await authServices(c, options);
  const offered = authTotpApp(services);
  if (!offered.ok) return err(offered.error);
  const service = offered.data;

  const enrollments = await offeredEnrollments(services, identity.userId);
  if (enrollments === null) return err(unavailable());
  const confirmed = enrollments.find((factor) => factor.kind === "totp-app" && factor.confirmedAt !== null);

  if (confirmed?.confirmedAt != null) {
    const enrolled: TotpEnrollState = { status: "enrolled", enrolledAt: confirmed.confirmedAt };
    return ok(await totpViewProps(c, options, service, enrolled, targets, services.factors.mandatory.includes("totp-app"), state));
  }
  if (staleDetour !== null && enrollments.some((factor) => factor.kind === "totp-app" && factor.confirmedAt === null)) return err(staleDetour);
  const session = sessionCtx.getOptional(c);
  if (session === undefined) return err(unavailable());
  const pending = await service.peekEnrollment(identity.userId, authNow(options), await authFactorCaller(session));
  if (!pending.ok) return err(unavailable());
  const setup = onboarding === undefined ? {} : { onboarding };
  if (pending.data !== null) {
    const enrolling: TotpEnrollState = { status: "enrolling", ...(pending.data.options as TotpAppEnrollment) };
    return ok({ ...(await totpViewProps(c, options, service, enrolling, targets, false, state)), ...setup });
  }
  const unstarted: TotpEnrollState = { status: "unstarted", mode: "enroll", beginPath: targets.beginPath };
  return ok({ ...(await totpViewProps(c, options, service, unstarted, targets, false, lapsedSetupState(state))), ...setup });
}

function lapsedSetupState(state: AuthPageState): AuthPageState {
  return state.fieldError === undefined ? state : { ...state, fieldError: AUTH_TOTP_SETUP_RESTARTED };
}

async function resolveTotpEnroll<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountTotp"], Response>> {
  const { account } = options.paths;
  const removed = state.error === undefined && c.url.searchParams.has(AUTH_TOTP_REMOVED_PARAM) ? { error: TOTP_REMOVED } : {};
  const replaceable = authReplaceableTotp(await authServices(c, options)).ok;
  return totpPage(
    c,
    options,
    identity,
    { ...state, ...removed },
    {
      enrollPath: account.totpEnroll(),
      beginPath: account.totpBegin(),
      removePath: account.totpRemove(),
      ...(replaceable ? { replacePath: account.totpReplace() } : {}),
    },
    authStaleStepUpDetour(c, options, identity, account.totp()),
  );
}

async function resolveTotpReplace<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountTotpReplace"], Response>> {
  const { account } = options.paths;
  const detour = authStaleStepUpDetour(c, options, identity, account.totpReplace());
  if (detour !== null) return err(detour);
  const replaceable = authReplaceableTotp(await authServices(c, options));
  if (!replaceable.ok) return err(replaceable.error);
  const session = sessionCtx.getOptional(c);
  if (session === undefined) return err(unavailable());

  const pending = await replaceable.data.peekReplacement(identity.userId, authNow(options), await authFactorCaller(session));
  if (!pending.ok) return err(pending.error === "not-enrolled" ? createAuthRedirect(c, account.totp()) : unavailable());
  const beginPath = account.totpReplaceBegin();
  const replacing: TotpEnrollState =
    pending.data === null
      ? { status: "unstarted", mode: "replace", beginPath }
      : { status: "replacing", ...(pending.data.options as TotpAppEnrollment) };
  const targets = { enrollPath: account.totpReplaceConfirm(), beginPath };
  return ok(await totpViewProps(c, options, replaceable.data, replacing, targets, false, pending.data === null ? lapsedSetupState(state) : state));
}

async function resolveEnrollTotp<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["enrollTotp"], Response>> {
  const { enroll } = options.paths.auth;
  const services = await authServices(c, options);
  const refusal = await authOnboardingRefusal(c, options, services, identity, "totp-app");
  if (refusal !== null) return err(await authOnboardingDetour(c, options, services, refusal, enroll.totp()));
  return totpPage(
    c,
    options,
    identity,
    state,
    { enrollPath: authReturnQuery(c, options, enroll.totpEnroll()), beginPath: authReturnQuery(c, options, enroll.totpBegin()) },
    null,
    authOnboarding(services),
  );
}

async function resolveEmailChange<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountEmailChange"], Response>> {
  const { account } = options.paths;
  const submitPath = account.emailChangeSubmit();
  const turnstile = await authTurnstileWidget(c, options, "emailChange");

  return ok({
    currentEmail: identity.email,
    submitPath,
    accountPath: account.passkeys(),
    csrfToken: await issueCsrfToken(c, submitPath),
    ...authCsrfNames(c),
    email: state.email,
    fieldError: state.fieldError,
    error: state.error,
    sentTo: state.sentTo,
    turnstile,
    icon: options.icon,
  });
}

async function inspectEmailChangeLink<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): Promise<EmailChangeConfirmState> {
  const token = c.url.searchParams.get(AUTH_EMAIL_CHANGE_TOKEN_PARAM);
  if (token === null) return { status: "unusable" };
  const link = await (await authServices(c, options)).emailChange.inspect(token, authNow(options));
  return link.ok ? { status: "confirming", stage: link.data.stage, address: link.data.address, token } : { status: "unusable" };
}

async function resolveEmailChangeConfirm<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  _viewer: AuthIdentity | null,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountEmailChangeConfirm"], Response>> {
  const submitPath = options.paths.account.emailChangeConfirm.submit();
  return ok({
    state: state.emailChangeConfirm ?? (await inspectEmailChangeLink(c, options)),
    submitPath,
    signinPath: options.paths.auth.signin(),
    accountPath: options.paths.account.home(),
    csrfToken: await issueCsrfToken(c, submitPath),
    ...authCsrfNames(c),
    icon: options.icon,
  });
}

function newestUseOf(credentials: readonly AuthCredential[]): number | null {
  const used = credentials.flatMap((credential) => (credential.lastUsedAt === null ? [] : [credential.lastUsedAt]));
  return used.length === 0 ? null : Math.max(...used);
}

function factorRowsOf(services: AuthRequestSurface, enrollments: readonly AuthFactor[], credentials: readonly AuthCredential[]): AuthFactorRow[] {
  return services.factors.offered.map((service): AuthFactorRow => {
    const lastUsedAt = service.kind === "passkey" ? newestUseOf(credentials) : null;
    if (service === services.factors.primary) return { kind: service.kind, state: "always", at: null, lastUsedAt };
    const enrolled = enrollments.filter((factor) => factor.kind === service.kind);
    const confirmed = enrolled.find((factor) => factor.confirmedAt !== null);
    if (confirmed?.confirmedAt != null) return { kind: service.kind, state: "enrolled", at: confirmed.confirmedAt, lastUsedAt };
    const started = enrolled[0];
    return started === undefined
      ? { kind: service.kind, state: "none", at: null, lastUsedAt }
      : { kind: service.kind, state: "pending", at: started.createdAt, lastUsedAt };
  });
}

async function factorsPanel<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  userId: string,
  extra: Pick<AuthFactorsViewProps, "manage" | "onward" | "reset" | "clearLocks" | "error" | "bare">,
  recovered = false,
): Promise<Result<AuthFactorsViewProps, Response>> {
  const services = await authServices(c, options);
  const [enrollments, listed] = await Promise.all([offeredEnrollments(services, userId), services.credentials.listByUser(userId)]);
  if (enrollments === null || !listed.ok) return err(unavailable());
  const confirmedKinds = confirmedKindsOf(enrollments);
  const standing = recovered ? await standingOf(services, userId, confirmedKinds) : null;
  if (recovered && standing === null) return err(unavailable());
  const replaceAppPath =
    standing !== null && extra.manage !== undefined && confirmedKinds.includes("totp-app") && authReplaceableTotp(services).ok
      ? extra.manage.totpReplace()
      : undefined;

  return ok({
    factors: factorRowsOf(services, enrollments, listed.data),
    ...extra,
    ...(standing === null ? {} : { recovered: standing.remaining ?? 0 }),
    ...(replaceAppPath === undefined ? {} : { replaceAppPath }),
    icon: options.icon,
    ...(isPartial(c) ? { level: 2 as const } : {}),
  });
}

function resolveAccountFactors<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
): Promise<Result<AuthViewProps["accountFactors"], Response>> {
  const next = authAskedReturn(c, options);
  const onward = next === null ? {} : { onward: { href: next, appName: null } };
  return factorsPanel(c, options, identity.userId, { manage: options.paths.account, ...onward }, c.url.searchParams.has(AUTH_RECOVERED_PARAM));
}

async function resolveAdminUserFactors<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  viewer: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["adminUserFactors"], Response>> {
  const services = await authServices(c, options);
  const id = c.params.id;
  if (id === undefined) return err(notFound());
  const found = await services.admin.view(id);
  if (!found.ok) return err(unavailable());
  const error = state.outcome === undefined ? undefined : authAdminRefusal(state.outcome);
  const refusal = { ...(error === undefined ? {} : { error }), ...(options.console === undefined ? {} : { bare: true }) };
  if (found.data === null) return error === undefined ? err(notFound()) : factorsPanel(c, options, id, refusal);
  if (viewer.userId === found.data.id) return factorsPanel(c, options, found.data.id, refusal);

  const path = options.paths.admin.users.resetFactors({ id: found.data.id });
  const unlockPath = options.paths.admin.users.clearLocks({ id: found.data.id });
  return factorsPanel(c, options, found.data.id, {
    reset: { path, csrfToken: await issueCsrfToken(c, path), ...authCsrfNames(c) },
    clearLocks: { path: unlockPath, csrfToken: await issueCsrfToken(c, unlockPath), ...authCsrfNames(c) },
    ...refusal,
  });
}

async function resolveRecoveryCodes<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["accountRecoveryCodes"], Response>> {
  const services = await authServices(c, options);
  const { account } = options.paths;
  const offered = authEnrollable(services, "recovery-code");
  if (!offered.ok) return err(offered.error);
  const standing = await resolveRecoveryStanding(services, identity.userId);
  if (standing === null) return err(unavailable());

  const generatePath = account.recoveryCodesGenerate();
  const confirmPath = account.recoveryCodesConfirm();
  const stagedCode = state.issuedCodes?.[0] ?? state.stagedCode;
  const onboarding = isRecoveryOnboarding(services, standing);
  return ok({
    remaining: standing.confirmed ? (standing.remaining ?? 0) : null,
    ...(onboarding ? { onboarding: authOnboarding(services) } : {}),
    generatePath: authReturnQuery(c, options, generatePath),
    generateToken: await issueCsrfToken(c, generatePath),
    ...(state.issuedCodes === undefined ? {} : { issued: state.issuedCodes }),
    ...(stagedCode === undefined ? {} : { stagedCode }),
    confirmPath: authReturnQuery(c, options, confirmPath),
    confirmToken: await issueCsrfToken(c, confirmPath),
    ...authCsrfNames(c),
    fieldError: state.fieldError,
    error: state.error,
    host: c.url.hostname,
    icon: options.icon,
  });
}

async function resolveAccountSessions<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
): Promise<Result<AuthViewProps["accountSessions"], Response>> {
  const services = await authServices(c, options);
  const { account } = options.paths;
  const listed = await services.sessions.listByUser(identity.userId, authNow(options));
  if (!listed.ok) return err(unavailable());

  const revokePath = account.sessionRevoke();
  const revokeOthersPath = account.sessionsRevokeOthers();
  return ok({
    rows: listed.data,
    currentId: identity.sessionId,
    revokePath,
    revokeToken: await issueCsrfToken(c, revokePath),
    revokeOthersPath,
    revokeOthersToken: await issueCsrfToken(c, revokeOthersPath),
    ...authCsrfNames(c),
  });
}

async function resolveAccountHome<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
): Promise<Result<AuthViewProps["accountHome"], Response>> {
  const services = await authServices(c, options);
  return ok({
    email: identity.email,
    paths: options.paths.account,
    offered: services.factors.offered.map((service) => service.kind),
    ...(options.console !== undefined && identity.isAdmin ? { adminPath: options.console.homePath } : {}),
    icon: options.icon,
    ...(isPartial(c) ? { level: 2 as const } : {}),
  });
}

async function resolveAccountActivity<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
): Promise<Result<AuthViewProps["accountActivity"], Response>> {
  const services = await authServices(c, options);
  const { account } = options.paths;

  const asked = c.url.searchParams;
  const parsed = v.safeParse(createAuthActivityPageSchema(), asked.has("after") ? { after: asked.get("after") } : {}, { abortEarly: true });
  if (!parsed.success) return err(createAuthRedirect(c, account.activity(), 302));
  const after = parsed.output.after;

  const page = after === undefined ? { limit: ACTIVITY_PAGE_SIZE + 1 } : { limit: ACTIVITY_PAGE_SIZE + 1, after };
  const listed = await services.events.listByUser(identity.userId, page);
  if (!listed.ok) return err(unavailable());

  const rows = listed.data.slice(0, ACTIVITY_PAGE_SIZE);
  const last = rows[rows.length - 1];
  return ok({
    rows,
    olderPath: listed.data.length > ACTIVITY_PAGE_SIZE && last !== undefined ? account.activity({}, { searchParams: { after: last.id } }) : null,
    newestPath: after === undefined ? null : account.activity(),
    icon: options.icon,
  });
}

async function resolveAdminUsers<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
): Promise<Result<AuthViewProps["adminUsers"], Response>> {
  const services = await authServices(c, options);
  const { admin } = options.paths;

  const asked = c.url.searchParams;
  const parsed = v.safeParse(
    createAuthAdminSearchSchema(),
    {
      ...(asked.has("q") ? { q: asked.get("q") } : {}),
      ...(options.console !== undefined && asked.has("filter") ? { filter: asked.get("filter") } : {}),
      ...(asked.has("after") ? { after: asked.get("after") } : {}),
    },
    { abortEarly: true },
  );
  if (!parsed.success) return err(createAuthRedirect(c, admin.users.list(), 302));
  const query = parsed.output.q ?? "";
  const after = parsed.output.after;

  const filter = query === "" ? parsed.output.filter : undefined;

  const page = after === undefined ? { limit: ADMIN_PAGE_SIZE + 1 } : { limit: ADMIN_PAGE_SIZE + 1, after };
  const listed =
    query === "" ? await services.admin.list(filter === undefined ? page : { ...page, filter }) : await services.admin.search(query, page);
  if (!listed.ok) return err(unavailable());

  const users = listed.data.slice(0, ADMIN_PAGE_SIZE);
  const last = users[users.length - 1];
  const access = await options.console?.listAccess(
    c,
    users.map((user) => user.id),
  );
  if (access !== undefined && !access.ok) return err(unavailable());
  return ok({
    users,
    query,
    ...(access === undefined ? {} : { console: { access: access.data, filter: filter ?? null } }),
    nextCursor: listed.data.length > ADMIN_PAGE_SIZE && last !== undefined ? (query === "" ? last.id : last.emailKey) : null,
    paths: admin,
    icon: options.icon,
  });
}

async function resolveAdminUserConsole<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  mounted: AuthConsoleOptions<Bindings>,
  userId: string,
  self: boolean,
): Promise<AdminUserConsole | null> {
  const services = await authServices(c, options);
  const [access, sessions, enrollments, credentials, locks, events] = await Promise.all([
    mounted.listAccess(c, [userId]),
    services.sessions.listByUser(userId, authNow(options)),
    offeredEnrollments(services, userId),
    services.credentials.listByUser(userId),
    services.admin.listLocks(userId),
    services.events.listByUser(userId, { limit: ADMIN_ACTIVITY_SIZE }),
  ]);
  if (!access.ok || !sessions.ok || enrollments === null || !credentials.ok || !locks.ok || !events.ok) return null;
  const apps = await mounted.listSessionApps(
    c,
    sessions.data.map((session) => session.id),
  );
  if (!apps.ok) return null;

  const { users } = options.paths.admin;
  const onePath = users.revokeSession({ id: userId });
  const allPath = users.revokeSessions({ id: userId });
  return {
    access: access.data.get(userId) ?? [],
    accessPath: mounted.accessPath(userId),
    sessions: sessions.data.map((session) => ({ session, apps: apps.data.get(session.id) ?? [] })),
    ownSessionsPath: options.paths.account.sessions(),
    ownFactorsPath: options.paths.account.factors(),
    revoke: self ? null : { onePath, oneToken: await issueCsrfToken(c, onePath), allPath, allToken: await issueCsrfToken(c, allPath) },
    factors: factorRowsOf(services, enrollments, credentials.data),
    factorsPath: users.factors({ id: userId }),
    locks: locks.data,
    events: events.data,
  };
}

async function adminUserPage<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  viewer: AuthIdentity,
  state: AuthPageState,
): Promise<Result<AuthViewProps["adminUser"], Response>> {
  const services = await authServices(c, options);
  const { admin } = options.paths;
  const id = c.params.id;
  if (id === undefined) return err(notFound());

  const found = await services.admin.view(id);
  if (!found.ok) return err(unavailable());
  if (found.data === null) return err(notFound());
  const counted = await services.admin.countAdmins();
  if (!counted.ok) return err(unavailable());
  const self = viewer.userId === found.data.id;
  const held = options.console === undefined ? undefined : await resolveAdminUserConsole(c, options, options.console, found.data.id, self);
  if (held === null) return err(unavailable());

  return ok({
    user: found.data,
    lastAdmin: found.data.isAdmin && found.data.deactivatedAt === null && counted.data <= 1,
    self,
    outcome: state.outcome ?? null,
    ...(state.error === undefined ? {} : { error: state.error }),
    ...(held === undefined ? {} : { console: held }),
    paths: admin,
    csrfToken: await issueCsrfToken(c, admin.users.update({ id: found.data.id })),
    removeToken: await issueCsrfToken(c, admin.users.remove({ id: found.data.id })),
    ...authCsrfNames(c),
    icon: options.icon,
  });
}

async function resolveAdminElevate<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  _viewer: AuthIdentity | null,
  _state: AuthPageState,
): Promise<Result<AuthViewProps["adminElevate"], Response>> {
  const services = await authServices(c, options);
  const { admin } = options.paths;
  const counted = await services.admin.countAdmins();
  if (!counted.ok) return err(unavailable());

  return ok({
    adminCount: counted.data,
    paths: admin,
    csrfToken: await issueCsrfToken(c, admin.elevate.submit()),
    ...authCsrfNames(c),
    icon: options.icon,
  });
}

const AUTH_VIEW_RESOLVERS: { readonly [Name in AuthViewName]: AuthViewResolver<Name> } = {
  signin: resolveSignin,
  signup: resolveSignup,
  signoutConfirm: resolveSignoutConfirm,
  unlock: resolveUnlock,
  verify: resolveVerify,
  enrollPasskey: resolveEnrollPasskey,
  enrollTotp: resolveEnrollTotp,
  accountHome: resolveAccountHome,
  accountPasskeys: resolvePasskeyList,
  accountPasskeyEnroll: resolveAccountEnrollPasskey,
  accountPasskey: resolvePasskey,
  accountPasskeyEdit: resolvePasskeyEdit,
  accountTotp: resolveTotpEnroll,
  accountTotpReplace: resolveTotpReplace,
  accountEmailChange: resolveEmailChange,
  accountEmailChangeConfirm: resolveEmailChangeConfirm,
  accountFactors: resolveAccountFactors,
  accountRecoveryCodes: resolveRecoveryCodes,
  accountSessions: resolveAccountSessions,
  accountActivity: resolveAccountActivity,
  adminUsers: resolveAdminUsers,
  adminUser: adminUserPage,
  adminUserEdit: adminUserPage,
  adminUserFactors: resolveAdminUserFactors,
  adminElevate: resolveAdminElevate,
};

/** The guards each page's data assumes have already run. @public */
export const AUTH_VIEW_GUARDS = {
  signin: ["resolve-auth"],
  signup: ["resolve-auth"],
  signoutConfirm: ["resolve-auth"],
  unlock: ["resolve-auth"],
  verify: ["resolve-auth"],
  enrollPasskey: ["require-auth", "require-pending-enrollment"],
  enrollTotp: ["require-auth", "require-pending-enrollment"],
  accountHome: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountPasskeys: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountPasskeyEnroll: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountPasskey: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountPasskeyEdit: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountTotp: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountTotpReplace: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountEmailChange: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountEmailChangeConfirm: [],
  accountFactors: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountRecoveryCodes: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountSessions: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  accountActivity: ["require-auth", "require-enrollment", "require-fresh-step-up"],
  adminUsers: ["require-auth", "require-enrollment", "require-admin", "require-fresh-step-up"],
  adminUser: ["require-auth", "require-enrollment", "require-admin", "require-fresh-step-up"],
  adminUserEdit: ["require-auth", "require-enrollment", "require-admin", "require-fresh-step-up"],
  adminUserFactors: ["require-auth", "require-enrollment", "require-admin", "require-fresh-step-up"],
  adminElevate: ["require-auth", "require-enrollment", "require-fresh-step-up", "require-approval"],
} as const satisfies { readonly [Name in AuthViewName]: readonly AuthGuardName[] };

const AUTH_JOURNEY_VIEWS: ReadonlySet<AuthViewName> = new Set<AuthViewName>([
  "signin",
  "signup",
  "verify",
  "enrollPasskey",
  "enrollTotp",
  "accountRecoveryCodes",
]);

function journeyNamed<Name extends AuthViewName>(name: Name, props: AuthViewProps[Name], client: AuthJourneyClient | null): AuthViewProps[Name] {
  if (client === null) return props;
  if (AUTH_JOURNEY_VIEWS.has(name)) return { ...props, appName: client.name };
  const { onward } = props as Partial<AuthFactorsViewProps>;
  return onward === undefined ? props : { ...props, onward: { ...onward, appName: client.name } };
}

async function resolveJourneyClient<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): Promise<AuthJourneyClient | null> {
  if (options.journey === undefined) return null;
  const next = authAskedReturn(c, options);
  if (next === null) return null;
  return options.journey.resolveClient(c, next);
}

function askedReturn<Bindings>(c: AppContext<Bindings>): string | undefined {
  if (c.method !== "GET") return undefined;
  const asked = c.url.searchParams.getAll(AUTH_RETURN_PARAM);
  const clientId = asked.length === 1 ? asked[0] : undefined;
  return clientId !== undefined && AUTH_UUID_SHAPE.test(clientId) ? clientId : undefined;
}

async function rememberAsked<Bindings>(
  c: AppContext<Bindings>,
  journey: AuthJourneyOptions<Bindings>,
  asked: string,
): Promise<AuthReturnLink | null> {
  const link = await journey.resolveReturn(c, asked);
  if (link !== null) await rememberAuthReturn(c as AppContext<unknown>, asked);
  return link;
}

/** The link back to the registered app this GET's single well-formed `client` names, remembered in `__Host-auth-return` for later pages, else the one that cookie names; `null` for neither, or a client `journey.resolveReturn` refuses. @public */
export async function resolveAuthReturn<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): Promise<AuthReturnLink | null> {
  if (options.journey === undefined) return null;
  const asked = askedReturn(c);
  if (asked !== undefined) return rememberAsked(c, options.journey, asked);
  const remembered = readAuthReturnCookie(c as AppContext<unknown>);
  return remembered === null ? null : options.journey.resolveReturn(c, remembered);
}

type AuthTopLinkSource<Name extends AuthViewName> = (paths: AuthWebPaths, props: AuthViewProps[Name]) => AuthTopBarLink | undefined;

const upTo = (href: string, label: string): AuthTopBarLink => ({ href, label, kind: "up" });

const toAccount = (paths: AuthWebPaths): AuthTopBarLink => upTo(paths.account.home(), AUTH_COPY.topBar.account);

const toPasskeys = (paths: AuthWebPaths): AuthTopBarLink => upTo(paths.account.passkeys(), AUTH_COPY.topBar.passkeys);

// A journey page has none: its Continue is the way on, and a link off it would strand the journey. `app`
// is the way back to the app `resolveAuthReturn` names.
const AUTH_VIEW_TOP_LINK: { readonly [Name in AuthViewName]?: AuthTopLinkSource<Name> | "app" } = {
  accountHome: "app",
  accountPasskeys: toAccount,
  accountPasskey: toPasskeys,
  accountPasskeyEdit: toPasskeys,
  accountPasskeyEnroll: toPasskeys,
  accountTotp: toAccount,
  accountTotpReplace: (paths) => upTo(paths.account.totp(), AUTH_COPY.topBar.totp),
  accountEmailChange: toAccount,
  accountFactors: toAccount,
  accountRecoveryCodes: (paths, props) => (props.onboarding === undefined ? toAccount(paths) : undefined),
  accountSessions: toAccount,
  accountActivity: toAccount,
};

function isAccountPage(name: AuthViewName): boolean {
  return name.startsWith("account") && (AUTH_VIEW_GUARDS[name] as readonly AuthGuardName[]).includes("require-auth");
}

async function resolveTopLink<Name extends AuthViewName, Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  name: Name,
  props: AuthViewProps[Name],
): Promise<AuthTopBarLink | undefined> {
  const source = AUTH_VIEW_TOP_LINK[name] as AuthTopLinkSource<Name> | "app" | undefined;
  if (source === "app") return authBackToApp(await resolveAuthReturn(c, options));
  const asked = askedReturn(c);
  if (options.journey !== undefined && asked !== undefined && isAccountPage(name)) await rememberAsked(c, options.journey, asked);
  return source?.(options.paths, props);
}

async function resolveTopBar<Name extends AuthViewName, Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  name: Name,
  props: AuthViewProps[Name],
): Promise<AuthTopBar> {
  const flashed = sessionCtx.getOptional(c)?.get(AUTH_NOTICE_SESSION_KEY);
  return { brand: options.brand, link: await resolveTopLink(c, options, name, props), notice: isAuthNotice(flashed) ? flashed : undefined };
}

function withTopBar<Name extends AuthViewName>(props: AuthViewProps[Name], topBar: AuthTopBar): AuthViewProps[Name] {
  const drawn = Object.fromEntries(Object.entries(topBar).filter(([, value]) => value !== undefined));
  return Object.keys(drawn).length === 0 ? props : { ...props, topBar: drawn };
}

async function refuseUnguarded<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  guards: readonly AuthGuardName[],
): Promise<Result<AuthIdentity | null, Response>> {
  const viewer = resolveAuthViewer(c);
  const admitted = resolveAdmittedViewer(c);
  if (guards.includes("require-auth") && admitted === null)
    return err(redirectWithReturn(c, options.paths.auth.signin(), options.returnParam ?? "next"));
  if (guards.includes("require-admin") && admitted?.isAdmin !== true) return err(await forbidden(c));
  if (guards.includes("require-approval") && approvalCtx.getOptional(c) === undefined) return err(notFound());
  return ok(viewer);
}

const DEAD_LINK_STATUS = 422;

const AUTH_VIEW_DEAD_LINK: { readonly [Name in AuthViewName]?: (props: AuthViewProps[Name]) => boolean } = {
  unlock: (props) => props.token === null,
  accountEmailChangeConfirm: (props) => props.state.status === "unusable",
};

/** Resolves one auth view, or the refusal forge's own loader would have answered with; a mailed link's page whose link has no token or one the flow refuses answers `422`, as its `POST` does. @public */
export async function resolveAuthView<Name extends AuthViewName, Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  request: AuthViewRequest<Name>,
): Promise<Result<AuthViewResolved<Name>, Response>> {
  const { name } = request;
  const guards: readonly AuthGuardName[] = AUTH_VIEW_GUARDS[name];
  if (guards.length > 0 && request.guarded === undefined) {
    throw new Error(
      `auth/web: \`${name}\` renders data its route's guards establish (${guards.join(", ")}) — ` +
        `pass \`guarded: AUTH_VIEW_GUARDS.${name}\` from a route that runs them, or mount forge's own route.`,
    );
  }

  const admitted = await refuseUnguarded(c, options, guards);
  if (!admitted.ok) return err(admitted.error);

  const viewer = admitted.data as AuthViewViewer<Name>;
  const resolved = await AUTH_VIEW_RESOLVERS[name](c, options, viewer, request.state ?? {});
  if (!resolved.ok) return err(resolved.error);

  const client = await resolveJourneyClient(c, options);
  if (client !== null) addFormActionOrigin(c, client.origin);
  const named = journeyNamed(name, resolved.data, client);
  const props = withTopBar(named, await resolveTopBar(c, options, name, named));
  const View = options.views?.[name] ?? AUTH_VIEWS[name];
  return ok({
    name,
    props,
    node: <View {...props} />,
    status: request.state?.status ?? (AUTH_VIEW_DEAD_LINK[name]?.(resolved.data) === true ? DEAD_LINK_STATUS : undefined),
  });
}
