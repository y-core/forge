import { firstDeclaredField, screenTurnstile } from "../../app/pipeline";
import { getAppContext } from "../../context/types";
import type { AppContext, RefuseHook, RequestHandler } from "../../context/types";
import { utf8Decode } from "../../crypto/primitives/bytes";
import { FORM_MAX_BYTES_DEFAULT } from "../../form/config";
import { TURNSTILE_FIELD_DEFAULT } from "../../form/constants";
import { csrfFieldCtx } from "../../form/csrf-context";
import { isFormCapConflict, parseFormData } from "../../form/parse-form-data";
import { convertFormToObject } from "../../form/to-object";
import type { ReadonlyFormData } from "../../form/types";
import { isBodyLost, readRequestBody } from "../../http/request-body";
import { createJsonResponse } from "../../http/response";
import { requestLog } from "../../logging/request-logger";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { composeRefuseHooks } from "../../security/refusal";
import { sessionCtx } from "../../session/session";
import { describeValidationIssue, v } from "../../validation/mod";
import type { EnrollableFactorService } from "../factors/types";
import { redactSigninReason } from "../flows/signin";
import type { AuthSigninNotice, AuthSigninReason } from "../flows/types";
import type { AdminUserOutcome, AuthFactorKind, AuthStoreResult, AuthUser } from "../types";
import { AUTH_COPY } from "./content";
import { authDeviceLabel } from "./device";
import { AUTH_STEP_UP_STALE, approvalCtx, entryCsrfRecovery, signoutCsrfRecovery } from "./guards";
import {
  AUTH_SITE_DATA_OWED_SESSION_KEY,
  authFactorCaller,
  authSessionTokenHash,
  establishAuthSession,
  markAuthSigninPending,
  markAuthStepUp,
  mintAuthSessionRotation,
  authWriteOrigin,
  resolveAuthSigninPending,
  revokeOtherAuthSessions,
  NO_SESSION,
} from "./identity";
import {
  loadAccountSessions,
  loadAdminElevate,
  loadAdminUserEdit,
  loadAdminUserFactors,
  loadEmailChange,
  loadEmailChangeConfirm,
  loadEnrollTotp,
  loadPasskeyEdit,
  loadPasskeyList,
  loadRecoveryCodes,
  loadSignin,
  loadSignup,
  loadTotpEnroll,
  loadTotpReplace,
  loadUnlock,
  loadVerify,
} from "./loaders";
import {
  authEnrollable,
  authNow,
  authReplaceableTotp,
  authReturnParam,
  authAskedReturn,
  authReturnPath,
  authReturnQuery,
  authServices,
  authSettledPath,
  authTotpApp,
  authTurnstileCheck,
  notFound,
  requireAuthTurnstile,
  unavailable,
} from "./options";
import {
  AUTH_NOTICE_SESSION_KEY,
  AUTH_RESENT_PARAM,
  AUTH_TOTP_REMOVED_PARAM,
  AUTH_UNLOCKED_PARAM,
  authEnrollTarget,
  listAuthEnrollmentPaths,
  authWithQuery,
} from "./paths";
import { createAuthRedirect } from "./redirect";
import {
  AUTH_FACTOR_LOCKED_NOTICE,
  authAfterStepUpTarget,
  authOnboardingDetour,
  authOnboardingRefusal,
  authStaleStepUpDetour,
  authStepUpStale,
  authVerifyDetour,
  forbidden,
  isRecoveryOnboarding,
  endStaleOnboarding,
  resolveAdmittedViewer,
  resolveAuthVerifyDemand,
  resolveAuthViewer,
  resolveRecoveryStanding,
} from "./resolve";
import { signOutAuthHost } from "./return";
import {
  createAuthAdminElevateSchema,
  createAuthAdminUserSchema,
  createAuthEmailChangeConfirmSchema,
  createAuthEmailChangeSchema,
  createAuthPasskeyLabelSchema,
  createAuthRecoveryCodesConfirmSchema,
  createAuthSessionRevokeSchema,
  createAuthSigninSchema,
  createAuthSignupSchema,
  createAuthTotpEnrollSchema,
  createAuthUnlockSchema,
  createAuthVerifySchema,
} from "./schemas";
import { clearSiteDataOwedCookie, hasSiteDataOwedCookie, markSiteDataOwedCookie } from "./site-data";
import type { AuthEntryPaths, AuthIdentity } from "./types";
import type { AuthTurnstileCheck } from "./types";
import type { AuthPageState, AuthRequestSurface, AuthWebOptions } from "./types";
import type { AuthNotice, EmailChangeConfirmState } from "./views/types";

const SIGNIN_NOTICE: Readonly<Record<Exclude<AuthSigninNotice, "throttled" | "unrecognized">, string>> = {
  locked: AUTH_FACTOR_LOCKED_NOTICE,
  unavailable: "We could not reach the sign-in service. Try again in a moment.",
  unusable: "This sign-in method can't be checked right now. Choose another method below.",
};

const THROTTLED_RESEND_NOTICE = "Too many attempts. Wait a while before asking for another code.";

const THROTTLED_RETRY_NOTICE = "Too many attempts. Wait a while, then try again.";

const FIELD_REFUSAL: Readonly<Record<string, string>> = {
  email: "Enter an email address in the form name@example.com.",
  code: "That code is not the shape we sent. Enter the digits exactly as they appear.",
  label: "Use a shorter name for this passkey.",
  role: "Pick a role from the list.",
  status: "Pick a status from the list.",
};

const FIELD_REFUSAL_DEFAULT = "We could not read that. Check the form and try again.";

const CHALLENGE_REFUSAL = "The security check did not pass. Try again.";

const TOO_LARGE_REFUSAL = "That form was too large to read. Try again.";

const RECOVERY_CODES_UNSAVED = "Select the box once you have saved your recovery codes.";

const RECOVERY_CODES_LAPSED = "These codes are no longer waiting to be saved. Generate a new set.";

const TOTP_ENROLL_REFUSAL = "That code did not match. Enter the code your app shows now.";

const UNRECOGNIZED_NOTICE: Readonly<Record<AuthFactorKind, string>> = {
  "email-otp": "That did not match. Ask for a new code and try again.",
  "totp-app": TOTP_ENROLL_REFUSAL,
  "recovery-code": "That recovery code did not match. Check it and try again.",
  passkey: "That did not match. Try again.",
};

function withRetryAfter(page: Response, windowMs: number | null): Response {
  if (windowMs !== null) page.headers.set("Retry-After", String(Math.ceil(windowMs / 1000)));
  return page;
}

function verifyNoticeFor(factor: AuthFactorKind, reason: AuthSigninReason): string {
  const notice = redactSigninReason(reason);
  if (notice === "unrecognized") return UNRECOGNIZED_NOTICE[factor];
  if (notice === "throttled") return factor === "email-otp" ? THROTTLED_RESEND_NOTICE : THROTTLED_RETRY_NOTICE;
  return SIGNIN_NOTICE[notice];
}

const RECOVERY_CODE_UNREADABLE = "That is not a recovery code. Enter one exactly as you saved it.";

const RECOVERY_CODES_UNOWED = "Recovery codes are issued only to an account holding an authenticator app or a passkey.";

const EMAIL_CHANGE_NOTICE = "We could not start that change. Check the address and try again.";

// No remaining time: the wait is the account's own, and counting it down would date its last request.
const EMAIL_CHANGE_TOO_SOON_NOTICE = "A change of address was requested recently. Try again in a few minutes.";

const TOTP_MANDATORY = `${AUTH_COPY.totp.mandatory} ${AUTH_COPY.totp.replaceInstead}`;

const CEREMONY_REFUSED = "The passkey was not accepted.";

const CEREMONY_UNAVAILABLE = "The passkey service is unavailable.";

const CEREMONY_TOO_LARGE = "That request was too large.";

function ceremonyUnavailable(): Response {
  return createJsonResponse({ error: CEREMONY_UNAVAILABLE }, 503);
}

interface AuthSubmissionRefusal {
  readonly cause: "challenge" | "submission" | "too-large";
  readonly status: 413 | 422;
  readonly field: string;
  readonly message: string;
  readonly values: Readonly<Record<string, string>>;
}

// The CSRF policy parses first at its own cap, which an app raises for its largest route; this
// re-check off the shared parse is what holds an unauthenticated form to a form's size.
/** The largest form body an auth action accepts, whatever the CSRF policy's `maxBytes`. @internal */
export const AUTH_FORM_MAX_BYTES = FORM_MAX_BYTES_DEFAULT;

const isTooLarge = (error: unknown): boolean => (error as { status?: unknown } | null | undefined)?.status === 413;

/** Reads a form submission against `schema`, behind `check` when one is given, dropping the CSRF and Turnstile fields. @internal */
export async function readAuthSubmission<schema extends v.GenericSchema, Bindings>(
  c: AppContext<Bindings>,
  schema: schema,
  check?: AuthTurnstileCheck,
): Promise<Result<v.InferOutput<schema>, AuthSubmissionRefusal>> {
  let form: ReadonlyFormData;
  try {
    form = await parseFormData(c, { maxBytes: AUTH_FORM_MAX_BYTES });
  } catch (error) {
    if (isFormCapConflict(error) || isBodyLost(error)) throw error;
    if (isTooLarge(error)) return err({ cause: "too-large", status: 413, field: "", message: TOO_LARGE_REFUSAL, values: {} });
    return err({ cause: "submission", status: 422, field: "", message: FIELD_REFUSAL_DEFAULT, values: {} });
  }
  const csrfField = csrfFieldCtx.getOptional(c);
  const drop = [...(csrfField === undefined ? [] : [csrfField]), ...(check === undefined ? [] : [TURNSTILE_FIELD_DEFAULT])];
  const body = convertFormToObject(form, drop.length === 0 ? {} : { drop: new Set(drop) });
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(body)) {
    if (typeof value === "string") values[name] = value;
  }

  if (check !== undefined) {
    const verification = await screenTurnstile(c, form, check.secretKey, check.verify);
    if (!verification.ok) {
      return err({ cause: "challenge", status: 422, field: firstDeclaredField(schema) ?? "", message: CHALLENGE_REFUSAL, values });
    }
  }

  const parsed = v.safeParse(schema, body, { abortEarly: true });
  if (parsed.success) return ok(parsed.output);
  const field = parsed.issues[0] === undefined ? "" : describeValidationIssue(parsed.issues[0]);
  return err({ cause: "submission", status: 422, field, message: refusalFor(schema, field), values });
}

/** Whether `schema` declares `field` among its entries. @internal */
export function declaresAuthField(schema: v.GenericSchema, field: string): boolean {
  const entries: unknown = "entries" in schema ? schema.entries : undefined;
  return typeof entries === "object" && entries !== null && Object.hasOwn(entries, field);
}

function refusalFor(schema: v.GenericSchema, field: string): string {
  return declaresAuthField(schema, field) && Object.hasOwn(FIELD_REFUSAL, field)
    ? (FIELD_REFUSAL[field] ?? FIELD_REFUSAL_DEFAULT)
    : FIELD_REFUSAL_DEFAULT;
}

function readEnrollmentNickname(presented: unknown): Result<string | null, undefined> {
  if (presented === undefined || presented === null) return ok(null);
  if (typeof presented !== "string") return err(undefined);
  const parsed = v.safeParse(createAuthPasskeyLabelSchema(), { label: presented }, { abortEarly: true });
  return parsed.success ? ok(parsed.output.label) : err(undefined);
}

// A WebAuthn ceremony envelope is a few kilobytes; 64 KiB is generous for one and still a bound.
// Without it a ceremony endpoint reads whatever a client cared to send, into a Worker's memory.
/** The largest ceremony envelope a JSON endpoint reads before it answers 413. @internal */
export const AUTH_CEREMONY_MAX_BYTES = 65_536;

async function readCeremonyBody<Bindings>(c: AppContext<Bindings>): Promise<Result<unknown, Response>> {
  // `text/plain` is a form's `enctype` and needs no preflight, so a cross-site form can post a
  // JSON-shaped body. Parsing on shape alone would read it; only the declared type refuses it.
  const type = c.request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return err(createJsonResponse({ error: CEREMONY_REFUSED }, 415));

  const body = await readRequestBody(c.request, { maxBytes: AUTH_CEREMONY_MAX_BYTES });
  if (!body.ok) {
    return err(body.error.reason === "lost" ? new Response(null, { status: 499 }) : createJsonResponse({ error: CEREMONY_TOO_LARGE }, 413));
  }
  try {
    return ok(JSON.parse(utf8Decode(body.data)));
  } catch {
    return err(createJsonResponse({ error: CEREMONY_REFUSED }, 400));
  }
}

function enrollTarget<Bindings>(options: AuthWebOptions<Bindings>, kinds: readonly AuthFactorKind[]): string {
  return authEnrollTarget(listAuthEnrollmentPaths(options.paths.auth), kinds) ?? authSettledPath(options);
}

/** The POST that starts a sign-in, challenging the deployment's primary factor. @public */
export function createSigninActions<Bindings>(options: AuthWebOptions<Bindings>): { readonly signinSubmit: RequestHandler } {
  requireAuthTurnstile("createSigninActions", options);
  return {
    signinSubmit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);

      const parsed = await readAuthSubmission(c, createAuthSigninSchema(), await authTurnstileCheck(c, options, "signin"));
      if (!parsed.ok)
        return loadSignin(c, options, { email: parsed.error.values.email, fieldError: parsed.error.message, status: parsed.error.status });

      services.signin.request(parsed.data.email, authNow(options), await authFactorCaller(session));
      markAuthSigninPending(session, parsed.data.email);
      return createAuthRedirect(c, authReturnQuery(c, options, options.paths.auth.verify.show()));
    },
  };
}

/** The POST that starts an account, which answers a known address and a new one alike. @public */
export function createSignupActions<Bindings>(options: AuthWebOptions<Bindings>): { readonly signupSubmit: RequestHandler } {
  requireAuthTurnstile("createSignupActions", options);
  return {
    signupSubmit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);

      const parsed = await readAuthSubmission(c, createAuthSignupSchema(), await authTurnstileCheck(c, options, "signup"));
      if (!parsed.ok)
        return loadSignup(c, options, { email: parsed.error.values.email, fieldError: parsed.error.message, status: parsed.error.status });

      services.signup.request(parsed.data.email, authNow(options), await authFactorCaller(session));
      markAuthSigninPending(session, parsed.data.email);
      return createAuthRedirect(c, authReturnQuery(c, options, options.paths.auth.verify.show()));
    },
  };
}

interface ResendRefusal {
  readonly error: string;
  readonly status: 413 | 422;
}

async function resendRefusal<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): Promise<ResendRefusal | null> {
  const check = await authTurnstileCheck(c, options, "resend");
  let form: ReadonlyFormData;
  try {
    form = await parseFormData(c, { maxBytes: AUTH_FORM_MAX_BYTES });
  } catch (error) {
    if (isFormCapConflict(error) || isBodyLost(error)) throw error;
    if (isTooLarge(error)) return { error: TOO_LARGE_REFUSAL, status: 413 };
    requestLog.getOptional(c)?.warn("auth.resend.unreadable");
    return { error: FIELD_REFUSAL_DEFAULT, status: 422 };
  }
  const verification = await screenTurnstile(c, form, check.secretKey, check.verify);
  return verification.ok ? null : { error: CHALLENGE_REFUSAL, status: 422 };
}

async function stepUpResendRefused<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  services: AuthRequestSurface,
  factor: AuthFactorKind,
  reason: AuthSigninReason,
): Promise<Response> {
  if (reason === "unavailable") {
    requestLog.getOptional(c)?.warn("auth.resend.unavailable", { kind: factor });
    return unavailable();
  }
  const error = verifyNoticeFor(factor, reason);
  if (redactSigninReason(reason) !== "throttled") return loadVerify(c, options, { error, status: 422 });
  const service = services.factors.find(factor);
  const windowMs = reason === "too-soon" ? (service?.reissueAfterMs ?? null) : (service?.attemptWindowMs ?? null);
  return withRetryAfter(await loadVerify(c, options, { error, status: 429 }), windowMs);
}

/** The POSTs of the verification page: presenting the code, and asking for another. @public */
export function createVerifyActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly submit: RequestHandler;
  readonly resend: RequestHandler;
} {
  requireAuthTurnstile("createVerifyActions", options);
  return {
    submit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);
      const at = authNow(options);

      const demand = await resolveAuthVerifyDemand(c, options, services, resolveAuthViewer(c));
      const detour = authVerifyDetour(c, options, demand);
      if (detour !== null) return detour;

      const check = await authTurnstileCheck(c, options, "verify");
      const parsed = await readAuthSubmission(c, createAuthVerifySchema(demand.factor, demand.digits ?? undefined), check);
      if (!parsed.ok) {
        const fieldError =
          demand.factor === "recovery-code" && parsed.error.cause === "submission" ? RECOVERY_CODE_UNREADABLE : parsed.error.message;
        return loadVerify(c, options, { fieldError, status: parsed.error.status });
      }

      if (demand.identity !== null) {
        const stepped = await services.signin.stepUp(demand.identity.userId, demand.factor, parsed.data.code, at, await authFactorCaller(session));
        if (!stepped.ok) {
          if (stepped.error === "unusable") requestLog.getOptional(c)?.warn("auth.factor.unusable", { kind: demand.factor });
          if (stepped.error === "lock-started")
            services.notices.send(demand.identity.email, { type: "factor-locked", factorKind: demand.factor, at });
          const error = verifyNoticeFor(demand.factor, stepped.error);
          if (redactSigninReason(stepped.error) !== "throttled") return loadVerify(c, options, { error, status: 422 });
          return withRetryAfter(
            await loadVerify(c, options, { error, status: 429 }),
            services.factors.find(demand.factor)?.attemptWindowMs ?? null,
          );
        }
        if (stepped.data.kind === "recovery-code") {
          services.notices.send(demand.identity.email, { type: "recovery-code-used", factorKind: "recovery-code", at });
        }
        if (stepped.data.guessed !== undefined)
          services.notices.send(demand.identity.email, { type: "factor-guesses", ...stepped.data.guessed, at });
        const marked = await markAuthStepUp(session, services.sessions, at, authNow(options), stepped.data.kind);
        if (!marked.ok) return unavailable();
        const target = await authAfterStepUpTarget(
          c,
          options,
          demand.identity,
          demand.factor,
          authReturnPath(c, options),
          demand.resolution ?? undefined,
        );
        return target.ok ? createAuthRedirect(c, target.data) : target.error;
      }

      const pending = resolveAuthSigninPending(session);
      if (pending === null) return createAuthRedirect(c, options.paths.auth.signin());

      const completed = await services.signin.complete(pending, parsed.data.code, at, await authFactorCaller(session));
      if (!completed.ok) {
        return loadVerify(c, options, { email: pending, error: verifyNoticeFor(demand.factor, completed.error), status: 422 });
      }
      // Sent before the session is written: the event is already recorded, and a failed write must not swallow the notice.
      if (completed.data.guessed !== undefined) {
        services.notices.send(completed.data.user.email, { type: "factor-guesses", ...completed.data.guessed, at });
      }

      const resolution = completed.data.resolution;
      // The code just accepted is the re-proof a user owing no second factor steps up with.
      const established = await establishAuthSession(session, services.sessions, completed.data.user.id, at, authNow(options), {
        kind: completed.data.kind,
        emailKey: completed.data.user.emailKey,
        steppedUp: resolution.status === "satisfied",
        device: authDeviceLabel(c.request.headers),
      });
      if (!established.ok) {
        return established.error.code === "forbidden"
          ? loadVerify(c, options, { email: pending, error: verifyNoticeFor(demand.factor, "unrecognized"), status: 422 })
          : unavailable();
      }
      if (await hasSiteDataOwedCookie(c)) await clearSiteDataOwedCookie(c);
      if (resolution.status === "enrollment-required" && resolution.stepUpKinds.length === 0) {
        return createAuthRedirect(c, authReturnQuery(c, options, enrollTarget(options, resolution.kinds)));
      }
      if (resolution.status !== "satisfied") {
        return createAuthRedirect(c, authReturnQuery(c, options, options.paths.auth.verify.show()));
      }
      return createAuthRedirect(c, authReturnPath(c, options));
    },

    resend: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);
      const at = authNow(options);
      // An anonymous resend answers every outcome with this redirect: only a real account can be
      // inside the reissue window, so reporting whether a code was issued would bin an address list.
      const resent = authWithQuery(authReturnQuery(c, options, options.paths.auth.verify.show()), AUTH_RESENT_PARAM, String(at));
      const demand = await resolveAuthVerifyDemand(c, options, services, resolveAuthViewer(c));
      const detour = authVerifyDetour(c, options, demand);
      if (detour !== null) return detour;

      if (demand.identity !== null) {
        const refusal = await resendRefusal(c, options);
        if (refusal !== null) return loadVerify(c, options, refusal);
        const requested = await services.signin.requestStepUp(demand.identity.userId, demand.factor, at, await authFactorCaller(session));
        if (requested.ok || requested.error === "locked") return createAuthRedirect(c, resent);
        return stepUpResendRefused(c, options, services, demand.factor, requested.error);
      }

      const pending = resolveAuthSigninPending(session);
      if (pending === null) return createAuthRedirect(c, options.paths.auth.signin());
      const refusal = await resendRefusal(c, options);
      if (refusal !== null) return loadVerify(c, options, { email: pending, ...refusal });
      services.signin.request(pending, at, await authFactorCaller(session));
      return createAuthRedirect(c, resent);
    },
  };
}

/** The POST that spends an emailed-code unlock link and sends the visitor to sign in. @public */
export function createUnlockActions<Bindings>(options: AuthWebOptions<Bindings>): { readonly unlockSubmit: RequestHandler } {
  return {
    unlockSubmit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const parsed = await readAuthSubmission(c, createAuthUnlockSchema());
      if (!parsed.ok) return loadUnlock(c, options, { status: parsed.error.status });
      const at = authNow(options);
      const unlocked = await services.otpUnlock.confirm(parsed.data.token, at);
      if (!unlocked.ok) return unlocked.error === "unavailable" ? unavailable() : loadUnlock(c, options, { status: 422 });
      // The lock is already cleared, so an owner the lookup cannot reach costs the notice and never the unlock.
      const owner = await services.users.findById(unlocked.data.userId);
      if (owner.ok && owner.data !== null) services.notices.send(owner.data.email, { type: "locks-cleared", factorKind: "email-otp", at });
      return createAuthRedirect(c, authWithQuery(options.paths.auth.signin(), AUTH_UNLOCKED_PARAM, "1"));
    },
  };
}

// Chromium holds any response carrying `"storage"` for seconds, so the navigation clears the cache
// alone and the next auth page asks for the storage half off the critical path.
const AUTH_SIGNOUT_CLEAR_SITE_DATA = '"cache"';

const AUTH_SITE_DATA_CLEAR = '"storage"';

function flashAuthNotice<Bindings>(c: AppContext<Bindings>, notice: AuthNotice): void {
  sessionCtx.get(c, NO_SESSION).flash(AUTH_NOTICE_SESSION_KEY, notice);
}

/** The POST that ends a session, destroying it on the way out, and the one that clears the storage a sign-out owes. @public */
export function createSignoutActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly signout: RequestHandler;
  readonly signoutSiteData: RequestHandler;
} {
  return {
    signout: async (context) => {
      const c = getAppContext<Bindings>(context);
      const session = sessionCtx.get(c, NO_SESSION);
      const services = await authServices(c, options);
      const cleared = await signOutAuthHost(c as AppContext<unknown>, session, services.sessions, options.signOut);
      if (!cleared.ok) return unavailable();
      const response = createAuthRedirect(c, options.paths.auth.signin());
      if (options.signoutClearsSiteData !== true) return response;
      if (session.destroyed) await markSiteDataOwedCookie(c);
      else session.set(AUTH_SITE_DATA_OWED_SESSION_KEY, true);
      response.headers.set("Clear-Site-Data", AUTH_SIGNOUT_CLEAR_SITE_DATA);
      return response;
    },
    signoutSiteData: async (context) => {
      const c = getAppContext<Bindings>(context);
      const session = sessionCtx.get(c, NO_SESSION);
      const owedBySession = session.get(AUTH_SITE_DATA_OWED_SESSION_KEY) === true;
      const owedByCookie = await hasSiteDataOwedCookie(c);
      if (!owedBySession && !owedByCookie) return new Response(null, { status: 204 });
      if (owedBySession) session.unset(AUTH_SITE_DATA_OWED_SESSION_KEY);
      if (owedByCookie) await clearSiteDataOwedCookie(c);
      return new Response(null, { status: 204, headers: { "Clear-Site-Data": AUTH_SITE_DATA_CLEAR } });
    },
  };
}

/** The refusal hook that sends a CSRF-refused sign-out to its confirm page, and a sign-in or sign-up refused as `subject-mismatch` back to its own form with its return-to, and declines every other refusal. @public */
export function createAuthCsrfRecovery<Bindings = Record<string, unknown>>(
  paths: AuthEntryPaths,
  web: Pick<AuthWebOptions<Bindings>, "returnParam"> = {},
): RefuseHook<Bindings> {
  return composeRefuseHooks(
    signoutCsrfRecovery<Bindings>(paths.signout(), paths.signoutConfirm()),
    entryCsrfRecovery<Bindings>(paths.signinSubmit(), paths.signin(), authReturnParam(web)),
    entryCsrfRecovery<Bindings>(paths.signupSubmit(), paths.signup(), authReturnParam(web)),
  );
}

// The challenge is bound to the session's own `userId`, which `createPasskeyFactor.verifyChallenge`
// re-checks against the assertion before it admits anything.
/** The JSON endpoints of a passkey step-up, held against the session that is already signed in. @public */
export function createPasskeyStepUpActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly begin: RequestHandler;
  readonly finish: RequestHandler;
} {
  const kind: AuthFactorKind = "passkey";

  return {
    begin: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);
      const identity = resolveAuthViewer(c);
      const service = services.factors.find(kind);
      if (identity === null || service === undefined) return createJsonResponse({ error: CEREMONY_REFUSED }, 401);

      const challenge = await service.createChallenge(identity.userId, authNow(options), await authFactorCaller(session));
      return challenge.ok ? createJsonResponse(challenge.data.options ?? {}) : ceremonyUnavailable();
    },

    finish: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);
      const at = authNow(options);
      const identity = resolveAuthViewer(c);
      const service = services.factors.find(kind);
      if (identity === null || service === undefined) return createJsonResponse({ error: CEREMONY_REFUSED }, 401);

      const read = await readCeremonyBody(c);
      if (!read.ok) return read.error;
      const body = read.data as { credential?: unknown } | null;
      if (body?.credential === undefined || body.credential === null) return createJsonResponse({ error: CEREMONY_REFUSED }, 400);

      const verified = await service.verifyChallenge(identity.userId, JSON.stringify(body.credential), at, await authFactorCaller(session));
      if (!verified.ok) return verified.error === "unavailable" ? ceremonyUnavailable() : createJsonResponse({ error: CEREMONY_REFUSED }, 401);
      if (verified.data.guessed !== undefined) services.notices.send(identity.email, { type: "factor-guesses", ...verified.data.guessed, at });

      const marked = await markAuthStepUp(session, services.sessions, at, authNow(options), verified.data.kind);
      if (!marked.ok) return ceremonyUnavailable();
      return createJsonResponse({});
    },
  };
}

type CeremonyAdmission<Bindings> = (c: AppContext<Bindings>, services: AuthRequestSurface, identity: AuthIdentity) => Promise<Response | null>;

function passkeyEnrollCeremony<Bindings>(
  options: AuthWebOptions<Bindings>,
  admit: CeremonyAdmission<Bindings>,
  { notice, marksStepUp = false }: { readonly notice?: AuthNotice; readonly marksStepUp?: boolean },
): { readonly begin: RequestHandler; readonly finish: RequestHandler } {
  async function enrollmentService(c: AppContext<Bindings>, services: AuthRequestSurface) {
    const identity = resolveAdmittedViewer(c);
    const offered = authEnrollable(services, "passkey");
    if (identity === null || !offered.ok) return null;
    return { identity, service: offered.data } as const;
  }

  return {
    begin: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const held = await enrollmentService(c, services);
      if (held === null) return createJsonResponse({ error: CEREMONY_REFUSED }, 401);
      const refused = await admit(c, services, held.identity);
      if (refused !== null) return refused;

      const begun = await held.service.beginEnrollment(
        held.identity.userId,
        authNow(options),
        await authFactorCaller(sessionCtx.get(c, NO_SESSION)),
      );
      return begun.ok ? createJsonResponse(begun.data.options ?? {}) : ceremonyUnavailable();
    },

    finish: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);
      const held = await enrollmentService(c, services);
      if (held === null) return createJsonResponse({ error: CEREMONY_REFUSED }, 401);
      const refused = await admit(c, services, held.identity);
      if (refused !== null) return refused;

      const read = await readCeremonyBody(c);
      if (!read.ok) return read.error;
      const body = read.data as { credential?: unknown; nickname?: unknown } | null;
      const credential = body?.credential;
      if (credential === undefined || credential === null) return createJsonResponse({ error: CEREMONY_REFUSED }, 400);

      const nickname = readEnrollmentNickname(body?.nickname);
      if (!nickname.ok) return createJsonResponse({ error: CEREMONY_REFUSED }, 400);

      const envelope = JSON.stringify({ credential, nickname: nickname.data });
      // The store admits an origin naming no session, for a script; a request always names its own.
      const caller = await authFactorCaller(session);
      if (caller.sessionTokenHash === null) return createJsonResponse({ error: CEREMONY_REFUSED }, 401);
      const at = authNow(options);
      const completed = await held.service.completeEnrollment(held.identity.userId, envelope, at, caller);
      if (!completed.ok) return completed.error === "unavailable" ? ceremonyUnavailable() : createJsonResponse({ error: CEREMONY_REFUSED }, 400);
      services.notices.send(held.identity.email, { type: "factor-added", factorKind: "passkey", at });
      if (marksStepUp) {
        const marked = await markAuthStepUp(session, services.sessions, at, authNow(options), "passkey");
        if (!marked.ok) return ceremonyUnavailable();
      }
      if (notice !== undefined) flashAuthNotice(c, notice);
      return createJsonResponse({});
    },
  };
}

/** The JSON endpoints of the passkey enrollment a sign-in still owes, whose finish records the session's step-up with the passkey it registered. @public */
export function createPasskeyEnrollActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly begin: RequestHandler;
  readonly finish: RequestHandler;
} {
  return passkeyEnrollCeremony(
    options,
    async (c, services, identity) => {
      const refusal = await authOnboardingRefusal(c, options, services, identity, "passkey");
      if (refusal === null) return null;
      if (refusal === "unavailable") return ceremonyUnavailable();
      if (refusal === "signin" && !(await endStaleOnboarding(c, services)).ok) return ceremonyUnavailable();
      return createJsonResponse({ error: refusal === "not-owed" ? CEREMONY_REFUSED : AUTH_STEP_UP_STALE }, 403);
    },
    { marksStepUp: true },
  );
}

/** The JSON endpoints of a passkey enrollment made from the account pages, each refused without a step-up inside the fresh window. @public */
export function createPasskeyAccountEnrollActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly begin: RequestHandler;
  readonly finish: RequestHandler;
} {
  return passkeyEnrollCeremony(
    options,
    (c, _services, identity) => Promise.resolve(authStepUpStale(c, identity) ? createJsonResponse({ error: AUTH_STEP_UP_STALE }, 403) : null),
    { notice: "passkey-added" },
  );
}

/** The rename and remove writes of one registered passkey. @public */
export function createPasskeyManageActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly passkeyRename: RequestHandler;
  readonly passkeyRemove: RequestHandler;
} {
  return {
    passkeyRename: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      const id = c.params.id;
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.account.passkeys());
      if (detour !== null) return detour;
      const offered = authEnrollable(services, "passkey");
      if (!offered.ok) return offered.error;
      if (id === undefined) return notFound();

      const parsed = await readAuthSubmission(c, createAuthPasskeyLabelSchema());
      if (!parsed.ok) return loadPasskeyEdit(c, options, { fieldError: parsed.error.message, status: parsed.error.status });

      const relabeled = await services.credentials.relabel(id, identity.userId, parsed.data.label, authNow(options));
      if (!relabeled.ok) return unavailable();
      if (!relabeled.data) return notFound();
      flashAuthNotice(c, "passkey-renamed");
      return createAuthRedirect(c, options.paths.account.passkeys());
    },

    passkeyRemove: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const session = sessionCtx.get(c, NO_SESSION);
      const identity = resolveAdmittedViewer(c);
      const id = c.params.id;
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.account.passkeys());
      if (detour !== null) return detour;
      const offered = authEnrollable(services, "passkey");
      if (!offered.ok) return offered.error;
      if (id === undefined) return notFound();

      // Taking a credential away is what a visitor does when they think it is no longer theirs, so
      // it has to reach the sessions it may already have signed in — which this request cannot see.
      const keep = await authSessionTokenHash(session);
      if (keep === null) return createAuthRedirect(c, options.paths.auth.signin());
      const at = authNow(options);
      const removed = await services.credentials.removeForUser(id, identity.userId, at, { sessionTokenHash: keep }, services.factors.mandatory);
      if (!removed.ok) return unavailable();
      if (removed.data === "second-factor-required") return loadPasskeyList(c, options, { error: AUTH_COPY.passkeyList.mandatory, status: 409 });
      if (removed.data === "not-found") return notFound();
      services.notices.send(identity.email, { type: "factor-removed", factorKind: "passkey", at });
      flashAuthNotice(c, "passkey-removed");
      return createAuthRedirect(c, options.paths.account.passkeys());
    },
  };
}

type AuthPageReload<Bindings> = (c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, state?: AuthPageState) => Promise<Response>;

const TOTP_KIND: AuthFactorKind = "totp-app";

async function confirmTotp<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  reload: AuthPageReload<Bindings>,
): Promise<Result<{ readonly identity: AuthIdentity; readonly at: number }, Response>> {
  const services = await authServices(c, options);
  const identity = resolveAdmittedViewer(c);
  if (identity === null) return err(createAuthRedirect(c, options.paths.auth.signin()));
  const service = services.factors.find(TOTP_KIND);
  if (service === undefined || service.enrollment !== "explicit") return err(notFound());

  const parsed = await readAuthSubmission(c, createAuthTotpEnrollSchema(service.codeDigits ?? undefined));
  if (!parsed.ok) return err(await reload(c, options, { fieldError: parsed.error.message, status: parsed.error.status }));

  const caller = await authFactorCaller(sessionCtx.get(c, NO_SESSION));
  const at = authNow(options);
  const confirmed = await service.completeEnrollment(identity.userId, parsed.data.code, at, caller);
  if (!confirmed.ok) {
    return err(confirmed.error === "unavailable" ? unavailable() : await reload(c, options, { fieldError: TOTP_ENROLL_REFUSAL, status: 422 }));
  }
  services.notices.send(identity.email, { type: "factor-added", factorKind: TOTP_KIND, at });
  return ok({ identity, at });
}

async function beginTotpEnrollment<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  identity: AuthIdentity,
  page: string,
): Promise<Response> {
  const offered = authTotpApp(await authServices(c, options));
  if (!offered.ok) return offered.error;
  const begun = await offered.data.beginEnrollment(identity.userId, authNow(options), await authFactorCaller(sessionCtx.get(c, NO_SESSION)));
  if (!begun.ok && begun.error !== "already-enrolled") return unavailable();
  return createAuthRedirect(c, page);
}

/** The POSTs that begin and confirm the authenticator-app enrollment a sign-in still owes, the confirmation recording the session's step-up with the app it checked. @public */
export function createTotpEnrollActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly totpBegin: RequestHandler;
  readonly totpEnroll: RequestHandler;
} {
  return {
    totpBegin: async (context) => {
      const c = getAppContext<Bindings>(context);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const page = options.paths.auth.enroll.totp();
      const services = await authServices(c, options);
      const refusal = await authOnboardingRefusal(c, options, services, identity, TOTP_KIND);
      if (refusal !== null) return authOnboardingDetour(c, options, services, refusal, page);
      return beginTotpEnrollment(c, options, identity, authReturnQuery(c, options, page));
    },

    totpEnroll: async (context) => {
      const c = getAppContext<Bindings>(context);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const services = await authServices(c, options);
      const refusal = await authOnboardingRefusal(c, options, services, identity, TOTP_KIND);
      if (refusal !== null) return authOnboardingDetour(c, options, services, refusal, options.paths.auth.enroll.totp());
      const confirmed = await confirmTotp(c, options, loadEnrollTotp);
      if (!confirmed.ok) return confirmed.error;

      const session = sessionCtx.get(c, NO_SESSION);
      const marked = await markAuthStepUp(session, services.sessions, confirmed.data.at, authNow(options), TOTP_KIND);
      if (!marked.ok) return unavailable();
      const target = await authAfterStepUpTarget(c, options, identity, TOTP_KIND, authReturnPath(c, options));
      return target.ok ? createAuthRedirect(c, target.data) : target.error;
    },
  };
}

/** The begin, confirmation, removal and in-place replacement of an authenticator-app enrollment from the account pages. @public */
export function createTotpManageActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly totpBegin: RequestHandler;
  readonly totpEnroll: RequestHandler;
  readonly totpRemove: RequestHandler;
  readonly totpReplaceBegin: RequestHandler;
  readonly totpReplaceConfirm: RequestHandler;
} {
  const kind = TOTP_KIND;

  return {
    totpBegin: async (context) => {
      const c = getAppContext<Bindings>(context);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const page = options.paths.account.totp();
      return authStaleStepUpDetour(c, options, identity, page) ?? beginTotpEnrollment(c, options, identity, page);
    },

    totpEnroll: async (context) => {
      const c = getAppContext<Bindings>(context);
      const viewer = resolveAdmittedViewer(c);
      if (viewer === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, viewer, options.paths.account.totp());
      if (detour !== null) return detour;
      const confirmed = await confirmTotp(c, options, loadTotpEnroll);
      if (!confirmed.ok) return confirmed.error;
      const settled = options.paths.account.home();
      const target = await authAfterStepUpTarget(c, options, confirmed.data.identity, kind, settled);
      if (!target.ok) return target.error;
      if (target.data === settled) flashAuthNotice(c, "totp-added");
      return createAuthRedirect(c, target.data);
    },

    totpRemove: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.account.totp());
      if (detour !== null) return detour;
      const service = services.factors.find(kind);
      if (service === undefined) return notFound();

      const held = await service.listEnrollments(identity.userId);
      if (!held.ok) return unavailable();
      const origin = await authWriteOrigin(sessionCtx.get(c, NO_SESSION));
      const at = authNow(options);
      let removed = false;
      for (const factor of held.data) {
        const dropped = await services.enrollments.remove({
          id: factor.id,
          userId: identity.userId,
          at,
          origin,
          floor: services.factors.mandatory,
        });
        if (!dropped.ok) return unavailable();
        if (dropped.data === "second-factor-required") return loadTotpEnroll(c, options, { error: TOTP_MANDATORY, status: 409 });
        removed ||= dropped.data === "changed" && factor.confirmedAt !== null;
      }
      if (removed) {
        services.notices.send(identity.email, { type: "factor-removed", factorKind: kind, at });
        flashAuthNotice(c, "totp-removed");
      }
      return createAuthRedirect(c, options.paths.account.home());
    },

    totpReplaceBegin: async (context) => {
      const c = getAppContext<Bindings>(context);
      const { account } = options.paths;
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, account.totpReplace());
      if (detour !== null) return detour;
      const replaceable = authReplaceableTotp(await authServices(c, options));
      if (!replaceable.ok) return replaceable.error;

      const caller = await authFactorCaller(sessionCtx.get(c, NO_SESSION));
      const begun = await replaceable.data.beginReplacement(identity.userId, authNow(options), caller);
      if (begun.ok) return createAuthRedirect(c, account.totpReplace());
      return begun.error === "not-enrolled" ? createAuthRedirect(c, account.totp()) : unavailable();
    },

    totpReplaceConfirm: async (context) => {
      const c = getAppContext<Bindings>(context);
      const { account } = options.paths;
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, account.totpReplace());
      if (detour !== null) return detour;
      const replaceable = authReplaceableTotp(services);
      if (!replaceable.ok) return replaceable.error;

      const parsed = await readAuthSubmission(c, createAuthTotpEnrollSchema(replaceable.data.codeDigits ?? undefined));
      if (!parsed.ok) return loadTotpReplace(c, options, { fieldError: parsed.error.message, status: parsed.error.status });
      const caller = await authFactorCaller(sessionCtx.get(c, NO_SESSION));
      const at = authNow(options);
      const replaced = await replaceable.data.completeReplacement(identity.userId, parsed.data.code, at, caller);
      if (!replaced.ok) {
        if (replaced.error === "unavailable") return unavailable();
        if (replaced.error === "not-enrolled") return createAuthRedirect(c, account.totp({}, { searchParams: { [AUTH_TOTP_REMOVED_PARAM]: "1" } }));
        return loadTotpReplace(c, options, { fieldError: TOTP_ENROLL_REFUSAL, status: 422 });
      }
      services.notices.send(identity.email, { type: "factor-replaced", factorKind: kind, at });
      flashAuthNotice(c, "totp-replaced");
      return createAuthRedirect(c, account.totp());
    },
  };
}

async function recoveryCodeHolder<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
): Promise<Result<{ readonly identity: AuthIdentity; readonly service: EnrollableFactorService; readonly onboarding: boolean }, Response>> {
  const services = await authServices(c, options);
  const { auth, account } = options.paths;
  const identity = resolveAdmittedViewer(c);
  if (identity === null) return err(createAuthRedirect(c, auth.signin()));
  const offered = authEnrollable(services, "recovery-code");
  if (!offered.ok) return err(offered.error);

  const standing = await resolveRecoveryStanding(services, identity.userId);
  if (standing === null) return err(unavailable());
  if (!standing.recoverable) return err(new Response(RECOVERY_CODES_UNOWED, { status: 409 }));

  const detour = authStaleStepUpDetour(c, options, identity, authReturnQuery(c, options, account.recoveryCodes()));
  return detour === null ? ok({ identity, service: offered.data, onboarding: isRecoveryOnboarding(services, standing) }) : err(detour);
}

/** The POSTs that stage a new set of recovery codes and confirm it once the user selects the box saying they saved it. @public */
export function createRecoveryCodeActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly recoveryCodesGenerate: RequestHandler;
  readonly recoveryCodesConfirm: RequestHandler;
} {
  return {
    recoveryCodesGenerate: async (context) => {
      const c = getAppContext<Bindings>(context);
      const holder = await recoveryCodeHolder(c, options);
      if (!holder.ok) return holder.error;

      const begun = await holder.data.service.beginEnrollment(
        holder.data.identity.userId,
        authNow(options),
        await authFactorCaller(sessionCtx.get(c, NO_SESSION)),
      );
      if (!begun.ok) return unavailable();
      const issued = begun.data.options?.codes;
      if (!Array.isArray(issued)) return unavailable();
      return loadRecoveryCodes(c, options, { issuedCodes: issued.filter((code): code is string => typeof code === "string") });
    },

    recoveryCodesConfirm: async (context) => {
      const c = getAppContext<Bindings>(context);
      const holder = await recoveryCodeHolder(c, options);
      if (!holder.ok) return holder.error;

      const parsed = await readAuthSubmission(c, createAuthRecoveryCodesConfirmSchema());
      if (!parsed.ok) {
        const error = parsed.error.cause === "too-large" ? parsed.error.message : RECOVERY_CODES_LAPSED;
        return loadRecoveryCodes(c, options, { error, status: parsed.error.status });
      }
      if (parsed.data.saved === undefined) {
        return loadRecoveryCodes(c, options, { stagedCode: parsed.data.code, fieldError: RECOVERY_CODES_UNSAVED, status: 422 });
      }
      const caller = await authFactorCaller(sessionCtx.get(c, NO_SESSION));
      const at = authNow(options);
      // The code names the set the page showed, so a set staged since, in another tab, is refused rather than confirmed unseen.
      const confirmed = await holder.data.service.completeEnrollment(holder.data.identity.userId, parsed.data.code, at, caller);
      if (!confirmed.ok) {
        return confirmed.error === "unavailable" ? unavailable() : loadRecoveryCodes(c, options, { error: RECOVERY_CODES_LAPSED, status: 422 });
      }
      const services = await authServices(c, options);
      services.notices.send(holder.data.identity.email, { type: "recovery-codes-issued", factorKind: "recovery-code", at });
      if (authAskedReturn(c, options) !== null || holder.data.onboarding) return createAuthRedirect(c, authReturnPath(c, options));
      flashAuthNotice(c, "recovery-codes-saved");
      return createAuthRedirect(c, options.paths.account.home());
    },
  };
}

/** The POSTs that sign one other session out, and every other session at once. @public */
export function createSessionActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly sessionRevoke: RequestHandler;
  readonly sessionsRevokeOthers: RequestHandler;
} {
  return {
    sessionRevoke: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.account.sessions());
      if (detour !== null) return detour;

      const parsed = await readAuthSubmission(c, createAuthSessionRevokeSchema());
      if (!parsed.ok) return loadAccountSessions(c, options, { status: parsed.error.status });

      const origin = await authWriteOrigin(sessionCtx.get(c, NO_SESSION));
      const revoked = await services.sessions.revoke(identity.userId, parsed.data.session, authNow(options), origin);
      if (!revoked.ok) return unavailable();
      if (!revoked.data) return notFound();
      flashAuthNotice(c, "session-revoked");
      return createAuthRedirect(c, options.paths.account.sessions());
    },

    sessionsRevokeOthers: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      const session = sessionCtx.get(c, NO_SESSION);
      if (identity === null || (await authSessionTokenHash(session)) === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.account.sessions());
      if (detour !== null) return detour;

      const revoked = await revokeOtherAuthSessions(session, services.sessions, identity.userId, authNow(options));
      if (!revoked.ok) return unavailable();
      flashAuthNotice(c, "sessions-revoked");
      return createAuthRedirect(c, options.paths.account.sessions());
    },
  };
}

/** The POST that asks for an address change. @public */
export function createEmailChangeActions<Bindings>(options: AuthWebOptions<Bindings>): { readonly emailChangeSubmit: RequestHandler } {
  requireAuthTurnstile("createEmailChangeActions", options);
  return {
    emailChangeSubmit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.account.emailChange());
      if (detour !== null) return detour;

      const parsed = await readAuthSubmission(c, createAuthEmailChangeSchema(), await authTurnstileCheck(c, options, "emailChange"));
      if (!parsed.ok)
        return loadEmailChange(c, options, { email: parsed.error.values.email, fieldError: parsed.error.message, status: parsed.error.status });

      const requested = await services.emailChange.request(identity.userId, parsed.data.email, authNow(options));
      if (!requested.ok) {
        if (requested.error === "unavailable") return unavailable();
        const notice = requested.error === "too-soon" ? EMAIL_CHANGE_TOO_SOON_NOTICE : EMAIL_CHANGE_NOTICE;
        return loadEmailChange(c, options, { email: parsed.data.email, error: notice, status: 422 });
      }
      return loadEmailChange(c, options, { sentTo: requested.data.sentTo });
    },
  };
}

/** The POST an email-change link's page sends, which answers the link once and renders what that did. @public */
export function createEmailChangeConfirmActions<Bindings>(options: AuthWebOptions<Bindings>): { readonly submit: RequestHandler } {
  return {
    submit: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const parsed = await readAuthSubmission(c, createAuthEmailChangeConfirmSchema());
      if (!parsed.ok) return loadEmailChangeConfirm(c, options, { emailChangeConfirm: { status: "unusable" }, status: parsed.error.status });
      const confirmed = await services.emailChange.confirm(parsed.data.token, authNow(options));
      if (!confirmed.ok) {
        if (confirmed.error === "unavailable") return unavailable();
        const refused: EmailChangeConfirmState = { status: confirmed.error === "stale" ? "replaced" : "unusable" };
        return loadEmailChangeConfirm(c, options, { emailChangeConfirm: refused, status: 422 });
      }
      const answered: EmailChangeConfirmState =
        confirmed.data.status === "forwarded"
          ? { status: "forwarded", sentTo: confirmed.data.sentTo }
          : { status: "moved", address: confirmed.data.user.email };
      return loadEmailChangeConfirm(c, options, { emailChangeConfirm: answered });
    },
  };
}

function adminRefusalStatus(outcome: AdminUserOutcome): number | undefined {
  if (outcome === "changed" || outcome === "unchanged") return undefined;
  if (outcome === "not-found") return 404;
  // `self` is the actor asking to be locked out of the console they are standing in — a refusal of
  // what was asked, like the last-admin guards, and not a permission they lack.
  return 409;
}

async function writeAdminUserChange(
  services: AuthRequestSurface,
  user: AuthUser,
  change: v.InferOutput<ReturnType<typeof createAuthAdminUserSchema>>,
  at: number,
  adminId: string,
): Promise<AuthStoreResult<AdminUserOutcome>> {
  // Why `self` is refused here and not by the last-admin guard: AUTH_ADMIN.md §1.
  const self = adminId === user.id;
  if ("role" in change) {
    if (change.expectedRole !== (user.isAdmin ? "admin" : "member")) return ok("stale");
    const wantsAdmin = change.role === "admin";
    if (wantsAdmin === user.isAdmin) return ok("unchanged");
    if (!wantsAdmin && self) return ok("self");
    const written = wantsAdmin
      ? await services.admin.elevate({ id: user.id, at, adminId })
      : await services.admin.demote({ id: user.id, at, adminId });
    if (written.ok && written.data === "changed") {
      services.notices.send(user.email, { type: wantsAdmin ? "admin-granted" : "admin-revoked", factorKind: null, at });
    }
    return written;
  }
  const active = user.deactivatedAt === null;
  if (change.expectedStatus !== (active ? "active" : "deactivated")) return ok("stale");
  const wantsActive = change.status === "active";
  if (wantsActive === active) return ok("unchanged");
  if (!wantsActive && self) return ok("self");
  const written = wantsActive
    ? await services.admin.reactivate({ id: user.id, at, adminId })
    : await services.admin.deactivate({ id: user.id, at, adminId });
  if (written.ok && written.data === "changed") {
    services.notices.send(user.email, { type: wantsActive ? "account-reactivated" : "account-deactivated", factorKind: null, at });
  }
  return written;
}

/** The role, status, deletion, factor-reset, lock-clearing and session-ending writes of one administered account. @public */
export function createAdminUserActions<Bindings>(options: AuthWebOptions<Bindings>): {
  readonly update: RequestHandler;
  readonly remove: RequestHandler;
  readonly resetFactors: RequestHandler;
  readonly clearLocks: RequestHandler;
  readonly revokeSession: RequestHandler;
  readonly revokeSessions: RequestHandler;
} {
  const revoke = async (context: Parameters<RequestHandler>[0], one: boolean): Promise<Response> => {
    const c = getAppContext<Bindings>(context);
    const services = await authServices(c, options);
    const id = c.params.id;
    if (id === undefined) return notFound();

    const viewer = resolveAdmittedViewer(c);
    if (viewer === null) return createAuthRedirect(c, options.paths.auth.signin());
    if (!viewer.isAdmin) return forbidden(c);
    const detour = authStaleStepUpDetour(c, options, viewer, options.paths.admin.users.edit({ id }));
    if (detour !== null) return detour;

    const parsed = one ? await readAuthSubmission(c, createAuthSessionRevokeSchema()) : null;
    if (parsed !== null && !parsed.ok) return loadAdminUserEdit(c, options, { error: parsed.error.message, status: parsed.error.status });

    const write = { id, at: authNow(options), adminId: viewer.userId };
    const revoked = await services.admin.revokeSessions(parsed === null ? write : { ...write, sessionId: parsed.data.session });
    if (!revoked.ok) return unavailable();
    if (revoked.data === "actor-not-admin") return forbidden(c);
    if (revoked.data === "not-found") return notFound();
    if (revoked.data === "self") return loadAdminUserEdit(c, options, { error: AUTH_COPY.admin.userEdit.selfSessions, status: 409 });
    return createAuthRedirect(c, options.paths.admin.users.edit({ id }));
  };

  return {
    revokeSession: (context) => revoke(context, true),
    revokeSessions: (context) => revoke(context, false),

    update: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const id = c.params.id;
      if (id === undefined) return notFound();

      const viewer = resolveAdmittedViewer(c);
      if (viewer === null) return createAuthRedirect(c, options.paths.auth.signin());
      // A second layer behind the group's `require-admin` and `require-fresh-step-up`, for each of these writes mounted without `createAuthGuards`.
      if (!viewer.isAdmin) return forbidden(c);
      const detour = authStaleStepUpDetour(c, options, viewer, options.paths.admin.users.edit({ id }));
      if (detour !== null) return detour;

      const parsed = await readAuthSubmission(c, createAuthAdminUserSchema());
      if (!parsed.ok) return loadAdminUserEdit(c, options, { fieldError: parsed.error.message, status: parsed.error.status });

      const found = await services.admin.view(id);
      if (!found.ok) return unavailable();
      if (found.data === null) return loadAdminUserEdit(c, options, { outcome: "not-found", status: 404 });

      const outcome = await writeAdminUserChange(services, found.data, parsed.data, authNow(options), viewer.userId);
      if (!outcome.ok) return unavailable();
      if (outcome.data === "actor-not-admin") return forbidden(c);
      const status = adminRefusalStatus(outcome.data);
      return loadAdminUserEdit(c, options, { outcome: outcome.data, status });
    },

    remove: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const id = c.params.id;
      if (id === undefined) return notFound();

      const viewer = resolveAdmittedViewer(c);
      if (viewer === null) return createAuthRedirect(c, options.paths.auth.signin());
      if (!viewer.isAdmin) return forbidden(c);
      const detour = authStaleStepUpDetour(c, options, viewer, options.paths.admin.users.edit({ id }));
      if (detour !== null) return detour;

      // The loaded row is compared and not the route parameter: a UUID is case-insensitive, so an
      // uppercased one names the same account and would slip the deactivation guard's irreversible twin.
      const found = await services.admin.view(id);
      if (!found.ok) return unavailable();
      if (found.data === null) return loadAdminUserEdit(c, options, { outcome: "not-found", status: 404 });
      if (viewer.userId === found.data.id) return loadAdminUserEdit(c, options, { outcome: "self", status: adminRefusalStatus("self") });

      const removed = await services.admin.remove({ id: found.data.id, adminId: viewer.userId, alongside: options.console?.alongsideRemoval });
      if (!removed.ok) return unavailable();
      if (removed.data === "actor-not-admin") return forbidden(c);
      if (removed.data === "changed") return createAuthRedirect(c, options.paths.admin.users.list());
      return loadAdminUserEdit(c, options, { outcome: removed.data, status: adminRefusalStatus(removed.data) });
    },

    resetFactors: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const id = c.params.id;
      if (id === undefined) return notFound();

      const viewer = resolveAdmittedViewer(c);
      if (viewer === null) return createAuthRedirect(c, options.paths.auth.signin());
      if (!viewer.isAdmin) return forbidden(c);
      const detour = authStaleStepUpDetour(c, options, viewer, options.paths.admin.users.factors({ id }));
      if (detour !== null) return detour;

      const found = await services.admin.view(id);
      if (!found.ok) return unavailable();
      if (found.data === null) return loadAdminUserFactors(c, options, { outcome: "not-found", status: 404 });
      if (viewer.userId === found.data.id) return loadAdminUserFactors(c, options, { outcome: "self", status: adminRefusalStatus("self") });

      const at = authNow(options);
      const reset = await services.admin.resetFactors({ id: found.data.id, at, adminId: viewer.userId });
      if (!reset.ok) return unavailable();
      if (reset.data === "actor-not-admin") return forbidden(c);
      if (reset.data === "changed") {
        services.notices.send(found.data.email, { type: "factors-reset", factorKind: null, at });
        return createAuthRedirect(c, options.paths.admin.users.factors({ id: found.data.id }));
      }
      return loadAdminUserFactors(c, options, { outcome: reset.data, status: adminRefusalStatus(reset.data) });
    },

    clearLocks: async (context) => {
      const c = getAppContext<Bindings>(context);
      const services = await authServices(c, options);
      const id = c.params.id;
      if (id === undefined) return notFound();

      const viewer = resolveAdmittedViewer(c);
      if (viewer === null) return createAuthRedirect(c, options.paths.auth.signin());
      if (!viewer.isAdmin) return forbidden(c);
      const detour = authStaleStepUpDetour(c, options, viewer, options.paths.admin.users.factors({ id }));
      if (detour !== null) return detour;

      const found = await services.admin.view(id);
      if (!found.ok) return unavailable();
      if (found.data === null) return loadAdminUserFactors(c, options, { outcome: "not-found", status: 404 });
      if (viewer.userId === found.data.id) return loadAdminUserFactors(c, options, { outcome: "self", status: adminRefusalStatus("self") });

      const at = authNow(options);
      const cleared = await services.admin.clearLocks({ id: found.data.id, at, adminId: viewer.userId });
      if (!cleared.ok) return unavailable();
      if (cleared.data === "actor-not-admin") return forbidden(c);
      if (cleared.data === "changed") services.notices.send(found.data.email, { type: "locks-cleared", factorKind: null, at });
      if (cleared.data === "changed" || cleared.data === "unchanged") {
        return createAuthRedirect(c, options.paths.admin.users.factors({ id: found.data.id }));
      }
      return loadAdminUserFactors(c, options, { outcome: cleared.data, status: adminRefusalStatus(cleared.data) });
    },
  };
}

/** The POST that claims the administrator role while a deployment still has none. @public */
export function createAdminElevateActions<Bindings>(options: AuthWebOptions<Bindings>): { readonly submit: RequestHandler } {
  return {
    submit: async (context) => {
      const c = getAppContext<Bindings>(context);
      if (approvalCtx.getOptional(c) === undefined) return notFound();
      const services = await authServices(c, options);
      const identity = resolveAdmittedViewer(c);
      if (identity === null) return createAuthRedirect(c, options.paths.auth.signin());
      const detour = authStaleStepUpDetour(c, options, identity, options.paths.admin.elevate.show());
      if (detour !== null) return detour;

      const parsed = await readAuthSubmission(c, createAuthAdminElevateSchema());
      if (!parsed.ok) return loadAdminElevate(c, options, { status: parsed.error.status });

      const minted = await mintAuthSessionRotation(sessionCtx.get(c, NO_SESSION));
      if (minted === null) return createAuthRedirect(c, options.paths.auth.signin());
      const at = authNow(options);
      const claimed = await services.admin.claimFirst(identity.userId, at, minted.rotation);
      if (!claimed.ok) return unavailable();
      if (claimed.data === "changed") {
        services.notices.send(identity.email, { type: "admin-granted", factorKind: null, at });
        minted.apply();
        return createAuthRedirect(c, options.paths.admin.users.list());
      }
      if (claimed.data === "not-found") return unavailable();
      return loadAdminElevate(c, options, { status: 409 });
    },
  };
}
