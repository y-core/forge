import type { Middleware } from "@remix-run/fetch-router";
import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import { refuseAsProblem } from "../../app/refusal";
import type { MiddlewareGuardGroup } from "../../app/types";
import { createContextVar } from "../../context/accessor";
import type { Refusal, RefuseHook } from "../../context/types";
import { getAppContext } from "../../context/types";
import { signWithKeyRing, verifyWithKeyRing } from "../../crypto/keyring/sign";
import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecodeOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { isSafeHttpMethod } from "../../http/method";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { createJsonResponse } from "../../http/response";
import { readHxCurrentUrl } from "../../render/htmx/htmx-headers";
import { isHxRequest } from "../../render/htmx/hx-request";
import { requireFormContentType } from "../../security/content-type";
import { deriveRouteKeySuffix } from "../../security/rate-limit";
import { composeRefuseHooks, createRefusalAnswer } from "../../security/refusal";
import type { RateLimitOptions, RefusalAnswer } from "../../security/types";
import { sessionCtx } from "../../session/session";
import { v } from "../../validation/validation";
import { AUTH_FRESH_STEP_UP_MS, AUTH_SESSION_MAX_MS, AUTH_STEP_UP_MAX_MS } from "../config";
import type { AuthFactorResolution } from "../factors/types";
import { resolveAuthLimit } from "../limits";
import type { AuthAccessToken, AuthFactorKind } from "../types";
import { AUTH_SESSION_TOKEN_KEY, authCtx, hasAuthSessionToken, NO_SESSION, resolveApprovalMark, resolveAuthSession } from "./identity";
import { authReturnParam } from "./options";
import { APPROVAL_RETURN_PARAM, authEnrollTarget } from "./paths";
import { createAuthRedirect } from "./redirect";
import { AUTH_ROUTE_GROUPS } from "./routes";
import { createApprovalSchema } from "./schemas";
import type { AccessTokenGuardOptions, Approval, AuthIdentity, AuthOwed } from "./types";
import type { AuthGuardName, AuthMedium, AuthRouteGroup } from "./types";
import type {
  AuthAdminGuardOptions,
  AuthEnrollmentGuardOptions,
  AuthEnrollmentPaths,
  AuthFreshStepUpOptions,
  AuthGuardChainOptions,
  AuthGuardOptions,
  AuthRouteMaps,
  AuthWebOptions,
} from "./types";

const NOT_SIGNED_IN = "Not signed in.";
const ENROLLMENT_OWED = "This account still owes a factor enrollment.";
const STEP_UP_OWED = "This account owes a step-up verification.";

/** What a state-changing request whose step-up is outside the fresh window is refused with. @internal */
export const AUTH_STEP_UP_STALE = "This change needs a fresh verification.";

const NOTHING_OWED = "This account owes no factor enrollment.";
const UNAVAILABLE = "Service Unavailable";
const AUTH_UNAVAILABLE = { guard: "auth", status: 503, reason: "unavailable" } as const satisfies Refusal;
const NOT_FOUND = "Not Found";
const APPROVAL_OWED = "This needs an administrator's approval.";

const MIN_STEP_UP_MAX_AGE_MS = 1_000;

const deadSessionTokenCtx = createContextVar<unknown>("auth.deadSessionToken");

const authDemandCtx = createContextVar<AuthFactorResolution>("auth.demand");

const confirmedKindsCtx = createContextVar<{ readonly userId: string; readonly kinds: readonly AuthFactorKind[] }>("auth.confirmedKinds");

function refuse(medium: AuthMedium | undefined, message: string, status: number, html: () => Response): Response {
  // A browser controller posting a ceremony step cannot read an HTML sign-in page, and follows a
  // redirect only to parse the wrong document.
  return medium === "json" ? createJsonResponse({ error: message }, status) : html();
}

async function establishIdentity<Bindings>(
  context: Parameters<Middleware>[0],
  options: Pick<AuthGuardOptions<Bindings>, "services" | "now">,
): Promise<AuthIdentity | null | undefined> {
  const established = authCtx.getOptional(context);
  if (established !== undefined) return established;

  const session = sessionCtx.getOptional(context);
  if (session === undefined) throw new Error(NO_SESSION);

  const token = session.get(AUTH_SESSION_TOKEN_KEY);
  // A token the store refused stays on the session, so an earlier guard's refusal is what spares the next one the lookup.
  if (!hasAuthSessionToken(session) || deadSessionTokenCtx.getOptional(context) === token) return null;
  const resolved = await resolveAuthSession(session, await options.services.sessions(getAppContext<Bindings>(context)), guardNow(options));
  if (!resolved.ok) return undefined;
  if (resolved.data === null) {
    deadSessionTokenCtx.set(context, token);
    return null;
  }
  const { identity, confirmedKinds } = resolved.data;
  // Kept off the public identity: a handler that enrolls or removes a factor would otherwise go on reading the kinds it changed.
  if (confirmedKinds !== undefined) confirmedKindsCtx.set(context, { userId: identity.userId, kinds: confirmedKinds });
  return identity;
}

function replayableMethod(context: Parameters<Middleware>[0]): boolean {
  const method = context.method;
  return method === "GET" || method === "HEAD";
}

function returnToPath(context: Parameters<Middleware>[0]): string | null {
  // An htmx request's own URL is a fragment endpoint, not a page, so the return-to is the page it was
  // sent from; a mutation's URL has no GET handler to arrive back at.
  // warden-allow forge-htmx-partial-by-request-type — picks the page an htmx request was sent from as the return path, not a page or a fragment
  if (!isHxRequest(context)) {
    return replayableMethod(context) ? sanitizeRedirectPath(`${context.url.pathname}${context.url.search}`, "/") : null;
  }
  const current = readHxCurrentUrl(context);
  if (!URL.canParse(current)) return null;
  const page = new URL(current);
  if (page.origin !== context.url.origin) return null;
  return sanitizeRedirectPath(`${page.pathname}${page.search}`, "/");
}

function forwardedReturnPath(context: Parameters<Middleware>[0], returnParam: string): string | null {
  const forwarded = sanitizeRedirectPath(context.url.searchParams.get(returnParam), "");
  return forwarded === "" ? null : forwarded;
}

function withReturn(
  context: Parameters<Middleware>[0],
  path: string,
  returnParam: string,
  returnTo: string | null = returnToPath(context),
): string {
  const target = new URL(path, context.url);
  if (returnTo !== null) target.searchParams.set(returnParam, returnTo);
  return `${target.pathname}${target.search}`;
}

/** Redirects to `path`, carrying the page this request would return to under `returnParam`. @internal */
export function redirectWithReturn(context: Parameters<Middleware>[0], path: string, returnParam: string): Response {
  return createAuthRedirect(context, withReturn(context, path, returnParam), replayableMethod(context) ? 302 : 303);
}

function notFound(medium: AuthMedium | undefined): Response {
  return refuse(medium, NOT_FOUND, 404, () => new Response(NOT_FOUND, { status: 404 }));
}

function unavailable(context: Parameters<Middleware>[0], medium: AuthMedium | undefined, answer: RefusalAnswer): Response | Promise<Response> {
  return medium === "json" ? createJsonResponse({ error: UNAVAILABLE }, 503) : answer(context, AUTH_UNAVAILABLE);
}

/** Establishes the request's identity from the session, sending an anonymous request to sign-in. @public */
export function requireAuth<Bindings = Record<string, unknown>>(options: AuthGuardOptions<Bindings>): Middleware {
  assertServices("requireAuth", options.services);
  assertStepUpMaxAge("requireAuth", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  assertStepUpMaxAge("requireAuth", "freshStepUpMaxAgeMs", options.freshStepUpMaxAgeMs);
  const returnParam = options.returnParam ?? "next";
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);
  return async (context, next) => {
    const identity = await establishIdentity<Bindings>(context, options);
    if (identity === undefined) return unavailable(context, options.medium, answer);
    if (identity === null) {
      return refuse(options.medium, NOT_SIGNED_IN, 401, () => redirectWithReturn(context, options.signinPath, returnParam));
    }

    establish(context, identity, options);

    // The session is established before the second factor is proved, so without this the owed
    // step-up is only enforced by the groups that happen to list an enrollment guard.
    if (options.clearsStepUp !== true) {
      const resolved = await resolveFactorDemand(context, identity, options);
      if (resolved === undefined) return unavailable(context, options.medium, answer);
      if (authStepUpOwed(resolved, identity.stepUpAt, stepUpWindow(options))) {
        return refuse(options.medium, STEP_UP_OWED, 403, () => createAuthRedirect(context, withReturn(context, options.stepUpPath, returnParam)));
      }
    }

    authRequiredCtx.set(context, true);
    return next();
  };
}

/** Establishes the request's identity when the session carries one, and admits an anonymous request unchanged. @public */
export function resolveAuth<Bindings = Record<string, unknown>>(
  options: Pick<AuthGuardOptions<Bindings>, "services" | "stepUpMaxAgeMs" | "freshStepUpMaxAgeMs" | "now" | "medium" | "onRefuse">,
): Middleware {
  assertServices("resolveAuth", options.services);
  assertStepUpMaxAge("resolveAuth", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  assertStepUpMaxAge("resolveAuth", "freshStepUpMaxAgeMs", options.freshStepUpMaxAgeMs);
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);
  return async (context, next) => {
    const identity = await establishIdentity<Bindings>(context, options);
    if (identity === undefined) return unavailable(context, options.medium, answer);
    if (identity !== null) establish(context, identity, options);
    return next();
  };
}

function establish(
  context: Parameters<Middleware>[0],
  identity: AuthIdentity,
  options: Pick<AuthGuardOptions, "stepUpMaxAgeMs" | "freshStepUpMaxAgeMs" | "now">,
): void {
  authCtx.set(context, identity);
  stepUpWindowCtx.set(context, stepUpWindow(options));
  if (options.freshStepUpMaxAgeMs !== undefined) enrollmentMaxAgeCtx.set(context, options.freshStepUpMaxAgeMs);
}

const authRequiredCtx = createContextVar<true>("auth.required");

/** Whether `requireAuth` or `admitAuthSilently` admitted this request, an identity `resolveAuth` alone established being no admission. @internal */
export function authAdmitted(context: Parameters<Middleware>[0]): boolean {
  return authRequiredCtx.getOptional(context) === true;
}

const authOwedCtx = createContextVar<AuthOwed>("auth.owed");

/** What `admitAuthSilently` found this request owing, or `undefined` when it admitted the request or did not run. @internal */
export function authOwed(context: Parameters<Middleware>[0]): AuthOwed | undefined {
  return authOwedCtx.getOptional(context);
}

/** Admits a visitor owing nothing as `requireAuth` and `requireEnrollment` do together, and passes any other on unadmitted with what they owe recorded, redirecting nobody. @internal */
export function admitAuthSilently<Bindings>(options: AuthGuardOptions<Bindings> & AuthEnrollmentGuardOptions<Bindings>): Middleware {
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);
  return async (context, next) => {
    const identity = await establishIdentity<Bindings>(context, options);
    if (identity === undefined) return unavailable(context, options.medium, answer);
    if (identity === null) {
      authOwedCtx.set(context, "sign-in");
      return next();
    }
    const demand = await resolveAuthDemand(context, identity, options);
    if (demand.status === "unknown") return unavailable(context, options.medium, answer);
    if (demand.status !== "none") {
      authOwedCtx.set(context, "interaction");
      return next();
    }
    establish(context, identity, options);
    authRequiredCtx.set(context, true);
    return next();
  };
}

function establishedIdentity(context: Parameters<Middleware>[0], guard: string): AuthIdentity {
  const identity = authCtx.getOptional(context);
  if (identity === undefined || !authAdmitted(context)) {
    throw new Error(
      `auth/web guard: no identity on this request — \`requireAuth\` must run before \`${guard}\`, which reads the identity it establishes.`,
    );
  }
  return identity;
}

/** The refusal the `requireAdmin` this request passed through gives a non-administrator, published whether or not it admitted the request. @internal */
export const adminRefusalCtx = createContextVar<() => Response | Promise<Response>>("auth.adminRefusal");

/** Refuses a request whose established identity is not an administrator. @public */
export function requireAdmin<Bindings = Record<string, unknown>>(options: AuthAdminGuardOptions<Bindings> = {}): Middleware {
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);
  return (context, next) => {
    const refusal = () => answer(context, { guard: "admin", status: 403 });
    adminRefusalCtx.set(context, refusal);
    const identity = establishedIdentity(context, "requireAdmin");
    if (identity.isAdmin) return next();
    return refusal();
  };
}

/** The refusal hook that sends a CSRF-refused sign-out `POST` to its confirm page and declines every other refusal. @internal */
export function signoutCsrfRecovery<Bindings = Record<string, unknown>>(signoutPath: string, confirmPath: string): RefuseHook<Bindings> {
  return (c, refusal) =>
    refusal.guard === "csrf" &&
    refusal.status === 403 &&
    refusal.reason !== "unbound-subject" &&
    refusal.reason !== "no-policy" &&
    c.method.toUpperCase() === "POST" &&
    c.url.pathname === signoutPath
      ? createAuthRedirect(c, confirmPath)
      : undefined;
}

/** The refusal hook that sends a `POST` to `submitPath` refused as `subject-mismatch` to its form's page, `formPath`, with its sanitized return-to, and declines every other refusal. @internal */
export function entryCsrfRecovery<Bindings = Record<string, unknown>>(
  submitPath: string,
  formPath: string,
  returnParam: string,
): RefuseHook<Bindings> {
  return (c, refusal) =>
    refusal.guard === "csrf" &&
    refusal.status === 403 &&
    refusal.reason === "subject-mismatch" &&
    c.method.toUpperCase() === "POST" &&
    c.url.pathname === submitPath
      ? createAuthRedirect(c, withReturn(c, formPath, returnParam, forwardedReturnPath(c, returnParam)))
      : undefined;
}

function mountedEntryRecovery<Bindings>(
  submit: unknown,
  form: unknown,
  routes: readonly Route[],
  returnParam: string,
): RefuseHook<Bindings> | undefined {
  return submit instanceof Route && form instanceof Route && routes.includes(submit)
    ? entryCsrfRecovery<Bindings>(submit.href(), form.href(), returnParam)
    : undefined;
}

function withAuthCsrfRecovery<Bindings>(
  auth: RouteMap | undefined,
  routes: readonly Route[],
  returnParam: string,
  onRefuse: RefuseHook<Bindings> | undefined,
): RefuseHook<Bindings> | undefined {
  const signout = auth?.["signout"];
  const confirm = auth?.["signoutConfirm"];
  const signoutRecovery =
    signout instanceof Route && confirm instanceof Route && routes.includes(signout)
      ? signoutCsrfRecovery<Bindings>(signout.href(), confirm.href())
      : undefined;
  const signinRecovery = mountedEntryRecovery<Bindings>(auth?.["signinSubmit"], auth?.["signin"], routes, returnParam);
  const signupRecovery = mountedEntryRecovery<Bindings>(auth?.["signupSubmit"], auth?.["signup"], routes, returnParam);
  if (signoutRecovery === undefined && signinRecovery === undefined && signupRecovery === undefined) return onRefuse;
  return composeRefuseHooks(signoutRecovery, signinRecovery, signupRecovery, onRefuse);
}

const UNENTERABLE_CODE =
  "defineApproval: `code` answered a value the prompt can never accept — configure 1 to 512 characters with no line break and no space at either end; a secret read from a file often ends in a newline.";

function promptAccepts(code: string): boolean {
  // A browser drops line breaks from the prompt's field, so the schema alone would pass a code holding one inside it.
  const entered = v.safeParse(createApprovalSchema(), { code });
  return entered.success && entered.output.code === code && !/[\r\n]/.test(code);
}

/** The administrator code `approval` reads for this request, or `undefined` when none is configured; throws on one the prompt can never accept. @internal */
export function approvalCode<Bindings>(context: Parameters<Middleware>[0], approval: Approval<Bindings>): string | undefined {
  const code = approval.code(getAppContext<Bindings>(context));
  if (code === undefined || code === "") return undefined;
  if (!promptAccepts(code)) throw new Error(UNENTERABLE_CODE);
  return code;
}

const APPROVAL_PURPOSE = "approval";

/** The keyed digest a session holds in place of the administrator code `code`, as `kid.mac` under `ring`. @internal */
export async function signApprovalCode(ring: KeyRing, code: string): Promise<string> {
  const { kid, mac } = await signWithKeyRing("signApprovalCode", ring, APPROVAL_PURPOSE, code);
  return `${kid}.${base64urlEncode(mac)}`;
}

/** Whether `digest` is `ring`'s MAC of `code`, under any key still on the ring. @internal */
export async function approvalCodeMatches(ring: KeyRing, digest: string, code: string): Promise<boolean> {
  const split = digest.lastIndexOf(".");
  if (split <= 0) return false;
  const mac = base64urlDecodeOrNull(digest.slice(split + 1));
  return (await verifyWithKeyRing("requireApproval", ring, APPROVAL_PURPOSE, digest.slice(0, split), code, mac)) === "verified";
}

/** Set once every guard of the `createAuthGuards` group covering this request has admitted it. @internal */
export const authGuardedCtx = createContextVar<true>("auth.guarded");

const markAuthGuarded: Middleware = (context, next) => {
  authGuardedCtx.set(context, true);
  return next();
};

/** When the administrator approval `requireApproval` admitted this request with was presented. @public */
export const approvalCtx = createContextVar<number>("auth.approval");

/** Admits a request only while its session holds an approval for the current administrator code inside `approval`'s window, sending it to the prompt otherwise. @public */
export function requireApproval<Bindings = Record<string, unknown>>(
  approval: Approval<Bindings>,
  options: { readonly medium?: AuthMedium } = {},
): Middleware {
  return async (context, next) => {
    // Fails closed: an approval lets a request past a check nothing else makes, so a deployment
    // with no code configured has no approved route at all rather than an open one.
    const code = approvalCode(context, approval);
    if (code === undefined) return notFound(options.medium);

    const session = sessionCtx.getOptional(context);
    if (session === undefined) throw new Error(NO_SESSION);
    const mark = resolveApprovalMark(session);
    if (
      mark !== null &&
      stepUpHolds(mark.presentedAt, approval.ttlMs, Date.now()) &&
      (await approvalCodeMatches(await approval.ring(context), mark.digest, code))
    ) {
      approvalCtx.set(context, mark.presentedAt);
      return next();
    }
    return refuse(options.medium, APPROVAL_OWED, 403, () => redirectWithReturn(context, approval.path, APPROVAL_RETURN_PARAM));
  };
}

/** The access token `requireBearer` admitted this request with. @public */
export const accessTokenCtx = createContextVar<AuthAccessToken>("auth.accessToken");

const BEARER_CREDENTIALS = /^Bearer +(\S+)$/i;

/** Admits a request only on a valid `Authorization: Bearer` access token holding every scope in `scopes`, refusing per RFC 6750. @public */
export function requireBearer<Scope extends string, Bindings = Record<string, unknown>>(
  options: AccessTokenGuardOptions<Scope, Bindings>,
): Middleware {
  if (!(options.scopes?.length > 0)) {
    throw new Error('requireBearer: `scopes` names no scope, so a token of any scope would pass — list what the route needs, or pass "any".');
  }
  const required = options.scopes === "any" ? [] : options.scopes;
  return async (context, next) => {
    const presented = BEARER_CREDENTIALS.exec(context.request.headers.get("Authorization") ?? "")?.[1];
    if (presented === undefined) return createJsonResponse({ error: NOT_SIGNED_IN }, 401, { "WWW-Authenticate": "Bearer" });

    const tokens = await options.tokens(getAppContext<Bindings>(context));
    const verified = await tokens.verify(presented, guardNow(options), required);
    if (verified.ok) {
      accessTokenCtx.set(context, verified.data);
      return next();
    }
    if (verified.error === "insufficient-scope") {
      return createJsonResponse({ error: "insufficient_scope" }, 403, {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${required.join(" ")}"`,
      });
    }
    if (typeof verified.error === "string") {
      return createJsonResponse({ error: "invalid_token" }, 401, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
    }
    return createJsonResponse({ error: UNAVAILABLE }, 503);
  };
}

type AuthDemand =
  | { readonly status: "none" }
  | { readonly status: "enrollment"; readonly kinds: readonly AuthFactorKind[] }
  | { readonly status: "step-up" }
  | { readonly status: "unknown" };

function assertStepUpMaxAge(operation: string, option: string, requested: number | null | undefined): void {
  if (requested === undefined || requested === null) return;
  resolveAuthLimit(operation, option, requested, {
    fallback: MIN_STEP_UP_MAX_AGE_MS,
    min: MIN_STEP_UP_MAX_AGE_MS,
    max: AUTH_SESSION_MAX_MS,
    unit: "millisecond",
    floor: "a window no mark can be inside makes every step-up owe another one",
    ceiling: "no session outlives the longest absolute lifetime, so pass `null` for a step-up that lasts the session",
  });
}

function assertServices<Bindings>(operation: string, services: AuthGuardOptions<Bindings>["services"] | undefined): void {
  if (typeof services?.sessions === "function") return;
  throw new Error(
    `${operation}: no \`services\` resolver, so no session could be resolved and every visitor would pass as anonymous — pass the \`createAuthRequestServices\` resolver the pages use.`,
  );
}

function guardNow(options: { readonly now?: () => number }): number {
  return options.now === undefined ? Date.now() : options.now();
}

/** Whether `stepUpAt` still counts as of `now`, given the configured lifetime. @internal */
export function stepUpHolds(stepUpAt: number | null, maxAgeMs: number | undefined, now: number): boolean {
  if (stepUpAt === null) return false;
  const age = now - stepUpAt;
  // A negative age is a mark dated into the future: it would satisfy every window until the clock
  // catches up, so it counts for nothing instead.
  if (age < 0) return false;
  return maxAgeMs === undefined || age < maxAgeMs;
}

interface AuthStepUpWindow {
  readonly maxAgeMs: number | undefined;
  readonly now: number;
}

const stepUpWindowCtx = createContextVar<AuthStepUpWindow>("auth.stepUpWindow");

function stepUpWindow(options: { readonly stepUpMaxAgeMs?: number | null; readonly now?: () => number }): AuthStepUpWindow {
  const maxAgeMs = options.stepUpMaxAgeMs === null ? undefined : (options.stepUpMaxAgeMs ?? AUTH_STEP_UP_MAX_MS);
  return { maxAgeMs, now: guardNow(options) };
}

/** The window the guard that established this request's identity measures a mark against, or `undefined` when no guard did. @internal */
export function authStepUpWindow(context: Parameters<Middleware>[0]): AuthStepUpWindow | undefined {
  return stepUpWindowCtx.getOptional(context);
}

const enrollmentMaxAgeCtx = createContextVar<number | null>("auth.enrollmentMaxAge");

/** The window an owed enrollment measures a step-up, or a sign-in, against: the pending-enrollment guard's own, else the length the identity's guard was given, or the default, as of `now`. @internal */
export function authEnrollmentWindow(context: Parameters<Middleware>[0], now: number): AuthStepUpWindow {
  const guarded = freshStepUpWindowCtx.getOptional(context);
  if (guarded !== undefined) return guarded;
  const maxAgeMs = enrollmentMaxAgeCtx.getOptional(context);
  return { maxAgeMs: maxAgeMs === undefined ? AUTH_FRESH_STEP_UP_MS : (maxAgeMs ?? undefined), now };
}

const freshStepUpWindowCtx = createContextVar<AuthStepUpWindow>("auth.freshStepUpWindow");

/** The window `requireFreshStepUp` measures a state-changing request's mark against, or `undefined` when it did not run. @internal */
export function authFreshStepUpWindow(context: Parameters<Middleware>[0]): AuthStepUpWindow | undefined {
  return freshStepUpWindowCtx.getOptional(context);
}

/** Whether `resolved` demands a second factor that a session marked `stepUpAt` has not proved inside `window`; no window proves nothing. @internal */
export function authStepUpOwed(resolved: AuthFactorResolution, stepUpAt: number | null, window: AuthStepUpWindow | undefined): boolean {
  const demanded = resolved.status === "step-up-required" || (resolved.status === "enrollment-required" && resolved.stepUpKinds.length > 0);
  return demanded && (window === undefined || !stepUpHolds(stepUpAt, window.maxAgeMs, window.now));
}

async function resolveFactorDemand<Bindings>(
  context: Parameters<Middleware>[0],
  identity: AuthIdentity,
  options: Pick<AuthEnrollmentGuardOptions<Bindings>, "factors">,
): Promise<AuthFactorResolution | undefined> {
  const held = authDemandCtx.getOptional(context);
  if (held !== undefined) return held;
  const factors = await options.factors(getAppContext<Bindings>(context));
  const read = confirmedKindsCtx.getOptional(context);
  const resolved = await factors.resolve(identity.userId, read?.userId === identity.userId ? read.kinds : undefined);
  if (!resolved.ok) return undefined;
  authDemandCtx.set(context, resolved.data);
  return resolved.data;
}

async function resolveAuthDemand<Bindings>(
  context: Parameters<Middleware>[0],
  identity: AuthIdentity,
  options: AuthEnrollmentGuardOptions<Bindings>,
): Promise<AuthDemand> {
  const resolved = await resolveFactorDemand(context, identity, options);
  if (resolved === undefined) return { status: "unknown" };
  // `resolve` reads confirmed factor rows and nothing else, so it answers `step-up-required` on
  // every request of a session that has already verified. The session's own mark is the memory it has not got.
  if (authStepUpOwed(resolved, identity.stepUpAt, stepUpWindow(options))) return { status: "step-up" };
  if (resolved.status === "enrollment-required") return { status: "enrollment", kinds: resolved.kinds };
  return { status: "none" };
}

function enrollmentTarget<Bindings>(options: AuthEnrollmentGuardOptions<Bindings>, kinds: readonly AuthFactorKind[]): string {
  const target = authEnrollTarget(options.enrollmentPaths, kinds);
  if (target !== undefined) return target;
  // A throw and not a redirect: a kind with no enrollment page has nowhere to send anyone, so a redirect would loop.
  throw new Error(
    `auth/web guard: this account owes an enrollment in ${kinds.join(", ") || "no offered factor"}, and \`enrollmentPaths.kinds\` names a page for none of them — ` +
      "add one per offered enrollable kind, or spell the whole record `listAuthEnrollmentPaths(paths.auth)`.",
  );
}

function assertEnrollmentPaths(operation: string, paths: AuthEnrollmentPaths): void {
  if (Object.values(paths.kinds).some((path) => path !== undefined)) return;
  throw new Error(
    `${operation}: \`enrollmentPaths.kinds\` names no enrollment page, so every owed enrollment would be refused with nowhere to go — spell it \`listAuthEnrollmentPaths(paths.auth)\`.`,
  );
}

/** Sends a signed-in user who still owes a factor enrollment or a step-up to the page that clears it. @public */
export function requireEnrollment<Bindings = Record<string, unknown>>(options: AuthEnrollmentGuardOptions<Bindings>): Middleware {
  assertStepUpMaxAge("requireEnrollment", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  assertEnrollmentPaths("requireEnrollment", options.enrollmentPaths);
  const returnParam = options.returnParam ?? "next";
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);

  return async (context, next) => {
    const identity = establishedIdentity(context, "requireEnrollment");

    const demand = await resolveAuthDemand(context, identity, options);
    if (demand.status === "enrollment") {
      const target = enrollmentTarget(options, demand.kinds);
      return refuse(options.medium, ENROLLMENT_OWED, 403, () => createAuthRedirect(context, withReturn(context, target, returnParam)));
    }
    if (demand.status === "step-up") {
      return refuse(options.medium, STEP_UP_OWED, 403, () => createAuthRedirect(context, withReturn(context, options.stepUpPath, returnParam)));
    }
    // Refused rather than redirected: an unknown demand cannot pick a remedy, and every remedy page
    // asks the same unavailable store, so a redirect here is a loop.
    if (demand.status === "unknown") return unavailable(context, options.medium, answer);
    return next();
  };
}

/** Admits a signed-in user only while they owe an enrollment. @public */
export function requirePendingEnrollment<Bindings = Record<string, unknown>>(options: AuthEnrollmentGuardOptions<Bindings>): Middleware {
  assertStepUpMaxAge("requirePendingEnrollment", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  assertEnrollmentPaths("requirePendingEnrollment", options.enrollmentPaths);
  const returnParam = options.returnParam ?? "next";
  const freshMaxAgeMs = freshStepUpMaxAge("requirePendingEnrollment", options);
  const answer = createRefusalAnswer<Bindings>(options.onRefuse);

  return async (context, next) => {
    // The enrollment handlers measure a step-up, or a sign-in, against the window the account pages use.
    freshStepUpWindowCtx.set(context, { maxAgeMs: freshMaxAgeMs ?? undefined, now: guardNow(options) });
    const identity = establishedIdentity(context, "requirePendingEnrollment");

    const demand = await resolveAuthDemand(context, identity, options);
    if (demand.status === "enrollment") return next();
    const returnTo = forwardedReturnPath(context, returnParam);
    // The whole point of this guard: a session owing a step-up may not mint the second factor that
    // would satisfy it, so it is sent to verify rather than admitted to enroll.
    if (demand.status === "step-up") {
      return refuse(options.medium, STEP_UP_OWED, 403, () =>
        createAuthRedirect(context, withReturn(context, options.stepUpPath, returnParam, returnTo)),
      );
    }
    if (demand.status === "unknown") return unavailable(context, options.medium, answer);
    return refuse(options.medium, NOTHING_OWED, 403, () => createAuthRedirect(context, returnTo ?? options.settledPath));
  };
}

function freshStepUpMaxAge(operation: string, options: Pick<AuthEnrollmentGuardOptions, "freshStepUpMaxAgeMs">): number | null {
  const maxAgeMs = options.freshStepUpMaxAgeMs === null ? null : (options.freshStepUpMaxAgeMs ?? AUTH_FRESH_STEP_UP_MS);
  assertStepUpMaxAge(operation, "freshStepUpMaxAgeMs", maxAgeMs);
  return maxAgeMs;
}

// Why only a state-changing request is held to it: AUTH_MOUNTING.md §2.
/** Demands a step-up inside the window on every state-changing request, redirecting to `stepUpPath` unless `onRefuse` answers the `step-up` refusal in place. @public */
export function requireFreshStepUp<Bindings = Record<string, unknown>>(options: AuthFreshStepUpOptions<Bindings>): Middleware {
  const maxAgeMs = freshStepUpMaxAge("requireFreshStepUp", options);
  const returnParam = options.returnParam ?? "next";
  const { onRefuse } = options;

  return async (context, next) => {
    const fresh: AuthStepUpWindow = { maxAgeMs: maxAgeMs ?? undefined, now: guardNow(options) };
    freshStepUpWindowCtx.set(context, fresh);
    if (maxAgeMs === null) return next();
    if (isSafeHttpMethod(context.method)) return next();

    const identity = establishedIdentity(context, "requireFreshStepUp");
    // Asked of a user holding no second factor too, who re-proves with the primary factor: without
    // it, a session cookie alone could move the address or enroll a factor.
    if (stepUpHolds(identity.stepUpAt, fresh.maxAgeMs, fresh.now)) return next();

    if (options.medium === "json") return createJsonResponse({ error: AUTH_STEP_UP_STALE }, 403);
    const returnTo = returnToPath(context);
    // Only the guard's own hook is asked: a chain hook answering every refusal, as `refuseAsFragment` does, would replace the redirect.
    const answered = await onRefuse?.(getAppContext<Bindings>(context), { guard: "step-up", status: 403, reason: "stale", returnTo });
    if (answered !== undefined) return answered;
    // 303 always: this is a mutation, and a 302 would have the browser replay it at the step-up page.
    return createAuthRedirect(context, withReturn(context, options.stepUpPath, returnParam, returnTo));
  };
}

function mapAt(routes: AuthRouteMaps, path: readonly string[]): RouteMap | undefined {
  const [builder, ...rest] = path;
  let current = routes[builder as keyof AuthRouteMaps];
  for (const key of rest) {
    const child = current?.[key];
    current = child === undefined || child instanceof Route ? undefined : child;
  }
  return current;
}

function ownRoutes(routeMap: RouteMap): Route[] {
  // Direct leaves only: a nested group registers its own stack, so covering its paths from the parent
  // would run the shared guards on it twice.
  return Object.values(routeMap).filter((value): value is Route => value instanceof Route);
}

function closingParen(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    if (source[index] === ")" && --depth === 0) return index;
  }
  throw new Error(`createAuthGuards: the route pattern \`${source}\` opens an optional segment it never closes.`);
}

function optionalForms(source: string): string[] {
  const open = source.indexOf("(");
  if (open === -1) return [source];
  const close = closingParen(source, open);
  const head = source.slice(0, open);
  const tails = optionalForms(source.slice(close + 1));
  return [...optionalForms(source.slice(open + 1, close)), ""].flatMap((inner) => tails.map((tail) => `${head}${inner}${tail}`));
}

/** Every form of every route `routeMap` holds, optional segments expanded and parameters kept, unrepeated. @internal */
export function listRouteForms(routeMap: RouteMap): string[] {
  const walk = (map: RouteMap): string[] =>
    Object.values(map).flatMap((value) => (value instanceof Route ? optionalForms(value.pattern.source) : walk(value)));
  return [...new Set(walk(routeMap))];
}

function mutates(routes: readonly Route[]): boolean {
  return routes.some((leaf) => !isSafeHttpMethod(leaf.method));
}

function assertGuardOrder(group: AuthRouteGroup): void {
  const auth = group.guards.indexOf("require-auth");
  for (const [index, guard] of group.guards.entries()) {
    if (guard === "require-auth" || guard === "resolve-auth" || guard === "require-approval" || (auth !== -1 && auth < index)) continue;
    throw new Error(
      `createAuthGuards: group \`${group.path.join(".")}\` lists \`${guard}\` without \`require-auth\` before it — that guard reads the identity \`requireAuth\` establishes, so in this order every request to the group fails instead of being authorized.`,
    );
  }
}

function assertRateLimitKeys(table: readonly AuthRouteGroup[], rateLimit: Readonly<Record<string, unknown>>): void {
  const known = table.map((group) => group.path.join("."));
  for (const key of Object.keys(rateLimit)) {
    if (known.includes(key)) continue;
    throw new Error(
      `createAuthGuards: \`rateLimit\` names \`${key}\`, which is no group in the table — key a limit by a group's dotted path: ${known.map((name) => `\`${name}\``).join(", ")}.`,
    );
  }
}

function coversNothing(table: readonly AuthRouteGroup[], group: AuthRouteGroup): string {
  const groupName = group.path.join(".");
  const subgroups = table
    .filter((other) => other.path.length === group.path.length + 1 && group.path.every((segment, index) => other.path[index] === segment))
    .map((other) => `\`${other.path.join(".")}\``);
  const remedy =
    subgroups.length === 0
      ? "remove it"
      : `every subgroup under it keys a limit of its own (${subgroups.join(", ")}), so remove it or drop a subgroup's key to inherit it`;
  return `createAuthGuards: \`rateLimit\` names \`${groupName}\`, whose \`routes\` map holds no route of its own and which no group inherits, so the limit would cover nothing — ${remedy}.`;
}

function leafHolders(routeMap: RouteMap, path: readonly string[]): { path: readonly string[]; leaf: string; pattern: string }[] {
  const entries = Object.entries(routeMap);
  const own = entries.find((entry): entry is [string, Route] => entry[1] instanceof Route);
  const held = own === undefined ? [] : [{ path, leaf: own[0], pattern: own[1].pattern.source }];
  return [...held, ...entries.flatMap(([key, value]) => (value instanceof Route ? [] : leafHolders(value, [...path, key])))];
}

function assertGroupCoverage(table: readonly AuthRouteGroup[], routes: AuthRouteMaps): void {
  const byName = new Map(table.map((group) => [group.path.join("."), group]));
  const holders = Object.entries(routes).flatMap(([builder, routeMap]: [string, RouteMap | undefined]) =>
    routeMap === undefined ? [] : leafHolders(routeMap, [builder]),
  );
  for (const holder of holders) {
    const mapName = holder.path.join(".");
    const route = `\`${mapName}.${holder.leaf}\` (\`${holder.pattern}\`)`;
    const group = byName.get(mapName);
    if (group === undefined) {
      throw new Error(
        `createAuthGuards: the route ${route} sits in \`${mapName}\`, which no group in the table names, so it would mount with no guard at all — add a group with \`path: ${JSON.stringify(holder.path)}\` to \`groups\`, or move the route into a grouped map.`,
      );
    }
    if (holder.path[0] !== "admin" || group.admitsNonAdmins === true) continue;
    if (group.guards.includes("require-admin") || group.guards.includes("require-approval")) continue;
    throw new Error(
      `createAuthGuards: the admin route ${route} falls in group \`${mapName}\`, which lists no \`require-admin\`, so a non-administrator reaches it — move it into a group listing \`require-admin\`, or set \`admitsNonAdmins: true\` on \`${mapName}\` if non-administrators are meant to.`,
    );
  }
}

type AuthGroupLimit<Bindings> = AuthGuardChainOptions<Bindings>["rateLimit"][string];

function nearestKeyed<Bindings>(rateLimit: AuthGuardChainOptions<Bindings>["rateLimit"], path: readonly string[]): string | undefined {
  for (let depth = path.length; depth > 0; depth--) {
    const name = path.slice(0, depth).join(".");
    if (rateLimit[name] !== undefined) return name;
  }
  return undefined;
}

function keyedPerRoute<Bindings>(limit: RateLimitOptions<Bindings>): RateLimitOptions<Bindings> {
  if (limit.keySuffix === deriveRouteKeySuffix) return limit;
  const { key, keySuffix, ...counted } = limit;
  if (key) return { ...counted, key: (c) => `${key(c)}:${deriveRouteKeySuffix(c)}` };
  if (keySuffix) return { ...counted, keySuffix: (c) => `${keySuffix(c)}:${deriveRouteKeySuffix(c)}` };
  return { ...counted, keySuffix: deriveRouteKeySuffix };
}

function inheritedLimit<Bindings>(limit: AuthGroupLimit<Bindings>): AuthGroupLimit<Bindings> {
  if (limit === false) return false;
  return Array.isArray(limit) ? limit.map((each) => keyedPerRoute(each)) : keyedPerRoute(limit as RateLimitOptions<Bindings>);
}

function stepUpWindows<Bindings>({
  stepUpMaxAgeMs,
  freshStepUpMaxAgeMs,
}: AuthGuardChainOptions<Bindings>["enrollment"]): Pick<AuthGuardOptions<Bindings>, "stepUpMaxAgeMs" | "freshStepUpMaxAgeMs"> {
  return { ...(stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs }), ...(freshStepUpMaxAgeMs === undefined ? {} : { freshStepUpMaxAgeMs }) };
}

/** The middleware one named guard of `group` mounts, built from the chain's options. @internal */
export function createAuthGuardMiddleware<Bindings>(
  name: AuthGuardName,
  options: Pick<AuthGuardChainOptions<Bindings>, "auth" | "enrollment" | "web" | "approval" | "onRefuse">,
  group: AuthRouteGroup,
): Middleware {
  const medium = group.medium;
  if (name === "resolve-auth")
    return resolveAuth({
      services: options.auth.services,
      ...(options.auth.now === undefined ? {} : { now: options.auth.now }),
      ...stepUpWindows(options.enrollment),
      medium,
      onRefuse: options.onRefuse,
    });
  if (name === "require-auth")
    return requireAuth({
      ...options.auth,
      ...webReturnParam(options.web),
      factors: options.enrollment.factors,
      stepUpPath: options.enrollment.stepUpPath,
      ...stepUpWindows(options.enrollment),
      ...(group.clearsStepUp === true ? { clearsStepUp: true } : {}),
      medium,
      onRefuse: options.onRefuse,
    });
  if (name === "require-admin") return requireAdmin<Bindings>({ onRefuse: medium === "json" ? refuseAsProblem<Bindings>() : options.onRefuse });
  if (name === "require-pending-enrollment")
    return requirePendingEnrollment({ ...deriveEnrollmentOptions(options), medium, onRefuse: options.onRefuse });
  if (name === "require-fresh-step-up") return requireFreshStepUp({ ...deriveEnrollmentOptions(options), medium });
  if (name === "require-approval") {
    const { approval } = options;
    return approval === undefined ? () => notFound(medium) : requireApproval(approval, { medium });
  }
  return requireEnrollment({ ...deriveEnrollmentOptions(options), medium, onRefuse: options.onRefuse });
}

/** The web options' `returnParam` as a guard option, or nothing where they name none. @internal */
export function webReturnParam<Bindings>(web: Pick<AuthWebOptions<Bindings>, "returnParam">): { readonly returnParam?: string } {
  return web.returnParam === undefined ? {} : { returnParam: web.returnParam };
}

/** The enrollment guards' options with the web options' `returnParam`. @internal */
export function deriveEnrollmentOptions<Bindings>(options: {
  readonly web: Pick<AuthWebOptions<Bindings>, "returnParam">;
  readonly enrollment: Omit<AuthEnrollmentGuardOptions<Bindings>, "returnParam">;
}): AuthEnrollmentGuardOptions<Bindings> {
  return { ...options.enrollment, ...webReturnParam(options.web) };
}

/** The `shape` every auth html form group carries: a non-safe request without a form `Content-Type` is answered 415. @internal */
export function createAuthFormShape(): Middleware[] {
  return [requireFormContentType()];
}

/** Builds the middleware-chain contribution that guards, origin-checks and rate-limits every auth route group. @public */
export function createAuthGuards<Bindings = Record<string, unknown>>(
  options: AuthGuardChainOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number } {
  const table = options.groups ?? AUTH_ROUTE_GROUPS;
  if (options.rateLimit === undefined) {
    throw new Error("createAuthGuards: no `rateLimit` was passed — key each group a limit, or set a group to `false` to mount it without one.");
  }
  assertRateLimitKeys(table, options.rateLimit);
  const groups: MiddlewareGuardGroup<Bindings>[] = [];
  const unkeyed: string[] = [];
  const routelessKeyed: AuthRouteGroup[] = [];
  const inherited = new Set<string>();
  const answerAsProblem = refuseAsProblem<Bindings>();
  for (const group of table) {
    assertGuardOrder(group);

    const groupName = group.path.join(".");
    // Every method counts against the limit: SECURITY_HARDENING.md §4e.
    const ownLimit = options.rateLimit[groupName];
    const routeMap = mapAt(options.routes, group.path);
    if (routeMap === undefined) {
      if (ownLimit !== undefined) {
        throw new Error(
          `createAuthGuards: \`rateLimit\` names \`${groupName}\` but \`routes\` holds no \`${groupName}\` map — pass the map that mounts those routes, or remove the limit.`,
        );
      }
      if (group.guards.length === 0) continue;
      throw new Error(
        `createAuthGuards: group \`${groupName}\` declares ${group.guards.length} guards but \`routes\` holds no \`${groupName}\` map — pass the map that mounts those routes, or the group ships with no guard at all.`,
      );
    }

    const routes = ownRoutes(routeMap);
    if (routes.length === 0) {
      if (ownLimit !== undefined) routelessKeyed.push(group);
      if (group.guards.length === 0) continue;
      throw new Error(
        `createAuthGuards: group \`${groupName}\` declares ${group.guards.length} guards but its \`routes\` map holds no route of its own — the guards would cover nothing, so every route meant for them is unguarded.`,
      );
    }

    const keyedBy = nearestKeyed(options.rateLimit, group.path);
    if (keyedBy === undefined) unkeyed.push(groupName);
    if (keyedBy !== undefined && keyedBy !== groupName) inherited.add(keyedBy);
    const declared = keyedBy === undefined ? undefined : options.rateLimit[keyedBy];
    const rateLimit = declared === undefined || keyedBy === groupName ? declared : inheritedLimit(declared);

    // An absent allowlist is not an opt-out: a mutating group with no `Origin`/`Referer` check
    // accepts a cross-site POST, and a consumer who omitted `origin` would never be told.
    if (options.origin === undefined && mutates(routes)) {
      throw new Error(
        `createAuthGuards: group \`${groupName}\` answers a state-changing method but no \`origin\` policy was passed — pass one, so a cross-site submission to it is refused.`,
      );
    }

    const origin = options.origin !== undefined && mutates(routes) ? options.origin : undefined;
    if (group.guards.length === 0 && origin === undefined && !rateLimit) continue;

    const paths = [...new Set(routes.map((leaf) => leaf.pattern.source))];
    const guards = [...group.guards.map((name) => createAuthGuardMiddleware(name, options, group)), markAuthGuarded];
    const onRefuse =
      group.medium === "json" ? answerAsProblem : withAuthCsrfRecovery(options.routes.auth, routes, authReturnParam(options.web), options.onRefuse);
    const shape = group.medium === "html" ? { shape: createAuthFormShape() } : {};
    groups.push({ paths, ...shape, ...(origin && { origin }), ...(rateLimit && { rateLimit }), guards, ...(onRefuse && { onRefuse }) });
  }
  const uninherited = routelessKeyed.find((group) => !inherited.has(group.path.join(".")));
  if (uninherited !== undefined) throw new Error(coversNothing(table, uninherited));
  if (unkeyed.length > 0) {
    throw new Error(
      `createAuthGuards: \`rateLimit\` leaves ${unkeyed.map((name) => `\`${name}\``).join(", ")} unlimited — key each group a limit, or set it to \`false\` to mount it without one.`,
    );
  }
  assertGroupCoverage(table, options.routes);
  const csrfCovers = [
    ...new Set(Object.values(options.routes).flatMap((routeMap: RouteMap | undefined) => (routeMap === undefined ? [] : listRouteForms(routeMap)))),
  ];
  return { guards: groups.map((group) => ({ ...group, csrfCovers })), sessionMaxAgeAtLeastMs: options.auth.services.absoluteLifetimeMs };
}
