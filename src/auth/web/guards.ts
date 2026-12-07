import type { Middleware } from "@remix-run/fetch-router";
import { Route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";

import { refuseAsProblem } from "../../app/refusal";
import type { MiddlewareGuardGroup } from "../../app/types";
import { createContextVar } from "../../context/accessor";
import type { RefuseHook } from "../../context/types";
import { getAppContext } from "../../context/types";
import { signWithKeyRing, verifyWithKeyRing } from "../../crypto/keyring/sign";
import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecodeOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { isSafeHttpMethod } from "../../http/method";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { createJsonResponse } from "../../http/response";
import { readHxCurrentUrl } from "../../render/htmx/htmx-headers";
import { isHxRequest } from "../../render/htmx/hx-request";
import { deriveRouteKeySuffix } from "../../security/rate-limit";
import { composeRefuseHooks, createRefusalAnswer } from "../../security/refusal";
import type { RateLimitOptions } from "../../security/types";
import { sessionCtx } from "../../session/session";
import { AUTH_FRESH_STEP_UP_MS, AUTH_SESSION_MAX_MS, AUTH_STEP_UP_MAX_MS } from "../config";
import type { AuthFactorResolution } from "../factors/types";
import { authLimit } from "../limits";
import type { AuthAccessToken, AuthFactorKind } from "../types";
import { authCtx, hasAuthSessionToken, NO_SESSION, resolveApprovalMark, resolveAuthIdentity } from "./identity";
import { APPROVAL_RETURN_PARAM, authEnrolTarget } from "./paths";
import { createAuthRedirect } from "./redirect";
import { AUTH_ROUTE_GROUPS } from "./routes";
import type { AccessTokenGuardOptions, Approval, AuthIdentity } from "./types";
import type { AuthGuardName, AuthMedium, AuthRouteGroup } from "./types";
import type {
  AuthAdminGuardOptions,
  AuthEnrolmentGuardOptions,
  AuthEnrolmentPaths,
  AuthGuardChainOptions,
  AuthGuardOptions,
  AuthRouteMaps,
} from "./types";

const NOT_SIGNED_IN = "Not signed in.";
const ENROLMENT_OWED = "This account still owes a factor enrolment.";
const STEP_UP_OWED = "This account owes a step-up verification.";
const STEP_UP_STALE = "This change needs a fresh verification.";

const NOTHING_OWED = "This account owes no factor enrolment.";
const UNAVAILABLE = "Service Unavailable";
const NOT_FOUND = "Not Found";
const APPROVAL_OWED = "This needs an administrator's approval.";

const MIN_STEP_UP_MAX_AGE_MS = 1_000;

const authDemandCtx = createContextVar<AuthFactorResolution>("auth.demand");

// A group that answers in JSON is refused in JSON: a browser controller posting a ceremony step
// cannot read an HTML sign-in page, and follows the redirect only to parse the wrong document.
function refuse(medium: AuthMedium | undefined, message: string, status: number, html: () => Response): Response {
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

  if (!hasAuthSessionToken(session)) return null;
  const resolved = await resolveAuthIdentity(session, await options.services.sessions(getAppContext<Bindings>(context)), guardNow(options));
  return resolved.ok ? resolved.data : undefined;
}

function replayableMethod(context: Parameters<Middleware>[0]): boolean {
  const method = context.method;
  return method === "GET" || method === "HEAD";
}

// An htmx request's own URL is a fragment endpoint, not a page, so the return-to is the page it was
// sent from; a mutation's URL has no GET handler to arrive back at.
function returnToPath(context: Parameters<Middleware>[0]): string | null {
  if (!isHxRequest(context)) {
    return replayableMethod(context) ? sanitizeRedirectPath(`${context.url.pathname}${context.url.search}`, "/") : null;
  }
  const current = readHxCurrentUrl(context);
  if (!URL.canParse(current)) return null;
  const page = new URL(current);
  if (page.origin !== context.url.origin) return null;
  return sanitizeRedirectPath(`${page.pathname}${page.search}`, "/");
}

function redirectWithReturn(context: Parameters<Middleware>[0], path: string, returnParam: string): Response {
  const target = new URL(path, context.url);
  const returnTo = returnToPath(context);
  if (returnTo !== null) target.searchParams.set(returnParam, returnTo);
  return createAuthRedirect(context, `${target.pathname}${target.search}`, replayableMethod(context) ? 302 : 303);
}

function notFound(medium: AuthMedium | undefined): Response {
  return refuse(medium, NOT_FOUND, 404, () => new Response(NOT_FOUND, { status: 404 }));
}

function unavailable(medium: AuthMedium | undefined): Response {
  return refuse(medium, UNAVAILABLE, 503, () => new Response(UNAVAILABLE, { status: 503 }));
}

/** Establishes the request's identity from the session, sending an anonymous request to sign-in. @public */
export function requireAuth<Bindings = Record<string, unknown>>(options: AuthGuardOptions<Bindings>): Middleware {
  assertServices("requireAuth", options.services);
  assertStepUpMaxAge("requireAuth", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  const returnParam = options.returnParam ?? "next";
  return async (context, next) => {
    const identity = await establishIdentity<Bindings>(context, options);
    if (identity === undefined) return unavailable(options.medium);
    if (identity === null) {
      return refuse(options.medium, NOT_SIGNED_IN, 401, () => redirectWithReturn(context, options.signinPath, returnParam));
    }

    establish(context, identity, options);

    // The session is established before the second factor is proved, so without this the owed
    // step-up is only enforced by the groups that happen to list an enrolment guard.
    if (options.clearsStepUp !== true) {
      const resolved = await resolveFactorDemand(context, identity, options);
      if (resolved === undefined) return unavailable(options.medium);
      if (authStepUpOwed(resolved, identity.stepUpAt, stepUpWindow(options))) {
        return refuse(options.medium, STEP_UP_OWED, 403, () => createAuthRedirect(context, options.stepUpPath));
      }
    }

    authRequiredCtx.set(context, true);
    return next();
  };
}

/** Establishes the request's identity when the session carries one, and admits an anonymous request unchanged. @public */
export function resolveAuth<Bindings = Record<string, unknown>>(
  options: Pick<AuthGuardOptions<Bindings>, "services" | "stepUpMaxAgeMs" | "now">,
): Middleware {
  assertServices("resolveAuth", options.services);
  assertStepUpMaxAge("resolveAuth", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  return async (context, next) => {
    const identity = await establishIdentity<Bindings>(context, options);
    if (identity === undefined) return unavailable(undefined);
    if (identity !== null) establish(context, identity, options);
    return next();
  };
}

function establish(context: Parameters<Middleware>[0], identity: AuthIdentity, options: Pick<AuthGuardOptions, "stepUpMaxAgeMs" | "now">): void {
  authCtx.set(context, identity);
  stepUpWindowCtx.set(context, stepUpWindow(options));
}

// `resolveAuth` establishes an identity too, but never judges its owed step-up, so an identity
// alone is no proof the request was authorized: only `requireAuth`'s admission is.
const authRequiredCtx = createContextVar<true>("auth.required");

/** Whether `requireAuth` admitted this request, an identity `resolveAuth` alone established being no admission. @internal */
export function authAdmitted(context: Parameters<Middleware>[0]): boolean {
  return authRequiredCtx.getOptional(context) === true;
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
    c.method.toUpperCase() === "POST" &&
    c.url.pathname === signoutPath
      ? createAuthRedirect(c, confirmPath)
      : undefined;
}

/** `onRefuse` behind the sign-out recovery, for the group whose own routes hold `auth`'s sign-out and its confirm page. */
function withSignoutRecovery<Bindings>(
  auth: RouteMap | undefined,
  routes: readonly Route[],
  onRefuse: RefuseHook<Bindings> | undefined,
): RefuseHook<Bindings> | undefined {
  const signout = auth?.["signout"];
  const confirm = auth?.["signoutConfirm"];
  if (!(signout instanceof Route) || !(confirm instanceof Route) || !routes.includes(signout)) return onRefuse;
  const recover = signoutCsrfRecovery<Bindings>(signout.href(), confirm.href());
  return composeRefuseHooks(recover, onRefuse);
}

/** The administrator code `approval` reads for this request, or `undefined` when none is configured. @internal */
export function approvalCode<Bindings>(context: Parameters<Middleware>[0], approval: Approval<Bindings>): string | undefined {
  const code = approval.code(getAppContext<Bindings>(context));
  return code === undefined || code === "" ? undefined : code;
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

/** Admits a request only on a valid `Authorization: Bearer` access token holding every listed scope, refusing per RFC 6750. @public */
export function requireBearer<Scope extends string, Bindings = Record<string, unknown>>(
  options: AccessTokenGuardOptions<Scope, Bindings>,
): Middleware {
  const required = options.scopes ?? [];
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
  | { readonly status: "enrolment"; readonly kinds: readonly AuthFactorKind[] }
  | { readonly status: "step-up" }
  | { readonly status: "unknown" };

function assertStepUpMaxAge(operation: string, option: string, requested: number | null | undefined): void {
  if (requested === undefined || requested === null) return;
  authLimit(operation, option, requested, {
    fallback: MIN_STEP_UP_MAX_AGE_MS,
    min: MIN_STEP_UP_MAX_AGE_MS,
    max: AUTH_SESSION_MAX_MS,
    unit: "millisecond",
    floor: "a window no mark can be inside makes every step-up owe another one",
    ceiling: "no session outlives the longest absolute lifetime, so pass `null` for a step-up that lasts the session",
  });
}

function assertServices<Bindings>(operation: string, services: AuthGuardOptions<Bindings>["services"] | undefined): void {
  if (typeof services === "function") return;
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

// The verify page reads the window of the guard that established the identity rather than a setting
// of its own: were the two to judge a mark differently, a stale one would bounce between verify and enrol.
/** The window the guard that established this request's identity measures a mark against, or `undefined` when no guard did. @internal */
export function authStepUpWindow(context: Parameters<Middleware>[0]): AuthStepUpWindow | undefined {
  return stepUpWindowCtx.getOptional(context);
}

const freshStepUpWindowCtx = createContextVar<AuthStepUpWindow>("auth.freshStepUpWindow");

/** The window `requireFreshStepUp` measures a state-changing request's mark against, or `undefined` when it did not run. @internal */
export function authFreshStepUpWindow(context: Parameters<Middleware>[0]): AuthStepUpWindow | undefined {
  return freshStepUpWindowCtx.getOptional(context);
}

/** Whether `resolved` demands a second factor that a session marked `stepUpAt` has not proved inside `window`; no window proves nothing. @internal */
export function authStepUpOwed(resolved: AuthFactorResolution, stepUpAt: number | null, window: AuthStepUpWindow | undefined): boolean {
  const demanded = resolved.status === "step-up-required" || (resolved.status === "enrolment-required" && resolved.stepUpKinds.length > 0);
  return demanded && (window === undefined || !stepUpHolds(stepUpAt, window.maxAgeMs, window.now));
}

async function resolveFactorDemand<Bindings>(
  context: Parameters<Middleware>[0],
  identity: AuthIdentity,
  options: Pick<AuthEnrolmentGuardOptions<Bindings>, "factors">,
): Promise<AuthFactorResolution | undefined> {
  const held = authDemandCtx.getOptional(context);
  if (held !== undefined) return held;
  const factors = await options.factors(getAppContext<Bindings>(context));
  const resolved = await factors.resolve(identity.userId);
  if (!resolved.ok) return undefined;
  authDemandCtx.set(context, resolved.data);
  return resolved.data;
}

async function resolveAuthDemand<Bindings>(
  context: Parameters<Middleware>[0],
  identity: AuthIdentity,
  options: AuthEnrolmentGuardOptions<Bindings>,
): Promise<AuthDemand> {
  const resolved = await resolveFactorDemand(context, identity, options);
  if (resolved === undefined) return { status: "unknown" };
  // `resolve` reads confirmed factor rows and nothing else, so it answers `step-up-required` on
  // every request of a session that has already verified. The session's own mark is the memory it has not got.
  if (authStepUpOwed(resolved, identity.stepUpAt, stepUpWindow(options))) return { status: "step-up" };
  if (resolved.status === "enrolment-required") return { status: "enrolment", kinds: resolved.kinds };
  return { status: "none" };
}

// A throw and not a redirect: a kind nothing can be enrolled on has no page to send anyone to, so
// redirecting is the loop this exists to prevent.
function enrolmentTarget<Bindings>(options: AuthEnrolmentGuardOptions<Bindings>, kinds: readonly AuthFactorKind[]): string {
  const target = authEnrolTarget(options.enrolmentPaths, kinds);
  if (target !== undefined) return target;
  throw new Error(
    `auth/web guard: this account owes an enrolment in ${kinds.join(", ") || "no offered factor"}, and \`enrolmentPaths.kinds\` names a page for none of them — ` +
      "add one per offered enrollable kind, or spell the whole record `listAuthEnrolmentPaths(paths.auth)`.",
  );
}

function assertEnrolmentPaths(operation: string, paths: AuthEnrolmentPaths): void {
  if (Object.values(paths.kinds).some((path) => path !== undefined)) return;
  throw new Error(
    `${operation}: \`enrolmentPaths.kinds\` names no enrolment page, so every owed enrolment would be refused with nowhere to go — spell it \`listAuthEnrolmentPaths(paths.auth)\`.`,
  );
}

/** Sends a signed-in user who still owes a factor enrolment or a step-up to the page that clears it. @public */
export function requireEnrolment<Bindings = Record<string, unknown>>(options: AuthEnrolmentGuardOptions<Bindings>): Middleware {
  assertStepUpMaxAge("requireEnrolment", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  assertEnrolmentPaths("requireEnrolment", options.enrolmentPaths);

  return async (context, next) => {
    const identity = establishedIdentity(context, "requireEnrolment");

    const demand = await resolveAuthDemand(context, identity, options);
    if (demand.status === "enrolment") {
      const target = enrolmentTarget(options, demand.kinds);
      return refuse(options.medium, ENROLMENT_OWED, 403, () => createAuthRedirect(context, target));
    }
    if (demand.status === "step-up") return refuse(options.medium, STEP_UP_OWED, 403, () => createAuthRedirect(context, options.stepUpPath));
    // Refused rather than redirected: an unknown demand cannot pick a remedy, and every remedy page
    // asks the same unavailable store, so a redirect here is a loop.
    if (demand.status === "unknown") return unavailable(options.medium);
    return next();
  };
}

/** Admits a signed-in user only while they genuinely owe an enrolment, so an owed step-up cannot be enrolled around. @public */
export function requirePendingEnrolment<Bindings = Record<string, unknown>>(options: AuthEnrolmentGuardOptions<Bindings>): Middleware {
  assertStepUpMaxAge("requirePendingEnrolment", "stepUpMaxAgeMs", options.stepUpMaxAgeMs);
  assertEnrolmentPaths("requirePendingEnrolment", options.enrolmentPaths);

  return async (context, next) => {
    const identity = establishedIdentity(context, "requirePendingEnrolment");

    const demand = await resolveAuthDemand(context, identity, options);
    if (demand.status === "enrolment") return next();
    // The whole point of this guard: a session owing a step-up may not mint the second factor that
    // would satisfy it, so it is sent to verify rather than admitted to enrol.
    if (demand.status === "step-up") return refuse(options.medium, STEP_UP_OWED, 403, () => createAuthRedirect(context, options.stepUpPath));
    if (demand.status === "unknown") return unavailable(options.medium);
    return refuse(options.medium, NOTHING_OWED, 403, () => createAuthRedirect(context, options.settledPath));
  };
}

// Only a state-changing request is held to it: reading the page that offers the action is not the
// action, and gating the `GET` would leave a visitor unable to reach the form that clears the demand.
/** Demands a step-up inside the window on every state-changing request. @public */
export function requireFreshStepUp<Bindings = Record<string, unknown>>(options: AuthEnrolmentGuardOptions<Bindings>): Middleware {
  const maxAgeMs = options.freshStepUpMaxAgeMs === null ? null : (options.freshStepUpMaxAgeMs ?? AUTH_FRESH_STEP_UP_MS);
  assertStepUpMaxAge("requireFreshStepUp", "freshStepUpMaxAgeMs", maxAgeMs);

  return (context, next) => {
    const fresh: AuthStepUpWindow = { maxAgeMs: maxAgeMs ?? undefined, now: guardNow(options) };
    freshStepUpWindowCtx.set(context, fresh);
    if (maxAgeMs === null) return next();
    if (isSafeHttpMethod(context.method)) return next();

    const identity = establishedIdentity(context, "requireFreshStepUp");
    // Asked of a user holding no second factor too, who re-proves with the primary factor: without
    // it, a session cookie alone could move the address or enrol a factor.
    if (stepUpHolds(identity.stepUpAt, fresh.maxAgeMs, fresh.now)) return next();

    // 303 always: this is a mutation, and a 302 would have the browser replay it at the step-up page.
    return refuse(options.medium, STEP_UP_STALE, 403, () => createAuthRedirect(context, options.stepUpPath));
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

// Direct leaves only: a nested group registers its own stack, so covering its paths from the parent
// would run the shared guards on it twice.
function ownRoutes(routeMap: RouteMap): Route[] {
  return Object.values(routeMap).filter((value): value is Route => value instanceof Route);
}

/** Index of the `)` closing the `(` at `open`. */
function closingParen(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    if (source[index] === ")" && --depth === 0) return index;
  }
  throw new Error(`createAuthGuards: the route pattern \`${source}\` opens an optional segment it never closes.`);
}

/** Every form `source` serves, each optional segment both kept and dropped, nested ones in every combination. */
function optionalForms(source: string): string[] {
  const open = source.indexOf("(");
  if (open === -1) return [source];
  const close = closingParen(source, open);
  const head = source.slice(0, open);
  const tails = optionalForms(source.slice(close + 1));
  return [...optionalForms(source.slice(open + 1, close)), ""].flatMap((inner) => tails.map((tail) => `${head}${inner}${tail}`));
}

/** `form` with each `:param` and `*wildcard` filled with its own name, and a nameless `*` with `_`. */
function filled(form: string): string {
  return form.replaceAll(/[:*](\w+)/g, "$1").replaceAll("*", "_");
}

/** Sample URLs for every leaf of `routeMap`, nested maps included: one per form an optional segment gives, each capture filled with a sample. */
function sampleUrls(routeMap: RouteMap): string[] {
  return Object.values(routeMap).flatMap((value) => (value instanceof Route ? optionalForms(value.pattern.source).map(filled) : sampleUrls(value)));
}

function mutates(routes: readonly Route[]): boolean {
  return routes.some((leaf) => !isSafeHttpMethod(leaf.method));
}

function assertGuardOrder(group: AuthRouteGroup): void {
  const auth = group.guards.indexOf("require-auth");
  for (const [index, guard] of group.guards.entries()) {
    if (guard === "require-auth" || guard === "resolve-auth" || guard === "require-approval" || (auth !== -1 && auth < index)) continue;
    throw new Error(
      `createAuthGuards: group \`${group.path.join(".")}\` lists \`${guard}\` without \`require-auth\` before it — that guard reads the identity \`requireAuth\` establishes, so in this order every request to the group fails instead of being authorised.`,
    );
  }
}

function assertRateLimitKeys(table: readonly AuthRouteGroup[], rateLimit: Readonly<Record<string, unknown>> | undefined): void {
  const known = table.map((group) => group.path.join("."));
  for (const key of Object.keys(rateLimit ?? {})) {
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

const ELEVATE_GROUP = "admin.elevate";

/** Every map under `routeMap` holding a route of its own, as its key path and its first leaf's key and pattern. */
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
    if (holder.path[0] !== "admin" || mapName === ELEVATE_GROUP || group.admitsNonAdmins === true) continue;
    if (group.guards.includes("require-admin")) continue;
    throw new Error(
      `createAuthGuards: the admin route ${route} falls in group \`${mapName}\`, which lists no \`require-admin\`, so a non-administrator reaches it — move it into a group listing \`require-admin\`, or set \`admitsNonAdmins: true\` on \`${mapName}\` if non-administrators are meant to.`,
    );
  }
}

type AuthGroupLimit<Bindings> = NonNullable<AuthGuardChainOptions<Bindings>["rateLimit"]>[string];

function nearestKeyed<Bindings>(rateLimit: NonNullable<AuthGuardChainOptions<Bindings>["rateLimit"]>, path: readonly string[]): string | undefined {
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

function guardMiddleware<Bindings>(
  name: AuthGuardName,
  options: Pick<AuthGuardChainOptions<Bindings>, "auth" | "enrolment" | "approval" | "onRefuse">,
  group: AuthRouteGroup,
): Middleware {
  const medium = group.medium;
  if (name === "resolve-auth")
    return resolveAuth({
      services: options.auth.services,
      ...(options.auth.now === undefined ? {} : { now: options.auth.now }),
      ...(options.enrolment.stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs: options.enrolment.stepUpMaxAgeMs }),
    });
  if (name === "require-auth")
    return requireAuth({
      ...options.auth,
      factors: options.enrolment.factors,
      stepUpPath: options.enrolment.stepUpPath,
      ...(options.enrolment.stepUpMaxAgeMs === undefined ? {} : { stepUpMaxAgeMs: options.enrolment.stepUpMaxAgeMs }),
      ...(group.clearsStepUp === true ? { clearsStepUp: true } : {}),
      medium,
    });
  if (name === "require-admin") return requireAdmin<Bindings>({ onRefuse: options.onRefuse });
  if (name === "require-pending-enrolment") return requirePendingEnrolment({ ...options.enrolment, medium });
  if (name === "require-fresh-step-up") return requireFreshStepUp({ ...options.enrolment, medium });
  if (name === "require-approval") {
    const { approval } = options;
    return approval === undefined ? () => notFound(medium) : requireApproval(approval, { medium });
  }
  return requireEnrolment({ ...options.enrolment, medium });
}

/** The contribution wiring the guard stack the group table declares for every group, plus the configured origin protection on every group that mutates and the rate limit `rateLimit` keys it or its nearest keyed ancestor, keyed per route when inherited, which must cover every group holding a route of its own once passed; every map holding a route needs a group of its own, and an `admin` one `require-admin` unless it sets `admitsNonAdmins` or is `admin.elevate`; it needs the session cookie to outlive `auth.services`' absolute lifetime, and every group carries as `csrfCovers` every route `routes` maps. @public */
export function createAuthGuards<Bindings = Record<string, unknown>>(
  options: AuthGuardChainOptions<Bindings>,
): { readonly guards: readonly MiddlewareGuardGroup<Bindings>[]; readonly sessionMaxAgeAtLeastMs: number } {
  const table = options.groups ?? AUTH_ROUTE_GROUPS;
  assertRateLimitKeys(table, options.rateLimit);
  const groups: MiddlewareGuardGroup<Bindings>[] = [];
  const unkeyed: string[] = [];
  const routelessKeyed: AuthRouteGroup[] = [];
  const inherited = new Set<string>();
  const answerAsProblem = refuseAsProblem<Bindings>();
  for (const group of table) {
    assertGuardOrder(group);

    const groupName = group.path.join(".");
    // Every method, not only the mutating ones: an unauthenticated `GET` of the sign-in page is as
    // cheap to flood as its `POST`, and the group's own limits are the consumer's to pick.
    const ownLimit = options.rateLimit?.[groupName];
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

    const keyedBy = options.rateLimit === undefined ? undefined : nearestKeyed(options.rateLimit, group.path);
    if (options.rateLimit !== undefined && keyedBy === undefined) unkeyed.push(groupName);
    if (keyedBy !== undefined && keyedBy !== groupName) inherited.add(keyedBy);
    const declared = keyedBy === undefined ? undefined : options.rateLimit?.[keyedBy];
    const rateLimit = declared === undefined || keyedBy === groupName ? declared : inheritedLimit(declared);

    // An absent allowlist is not an opt-out: a mutating group with no `Origin`/`Referer` check
    // accepts a cross-site POST, and a consumer who omitted `origin` would never be told.
    if (options.origin === undefined && mutates(routes)) {
      throw new Error(
        `createAuthGuards: group \`${groupName}\` answers a state-changing method but no \`origin\` policy was passed — pass one, so a cross-site submission to it is refused.`,
      );
    }

    const origin = options.origin !== undefined && mutates(routes) ? options.origin : undefined;
    // A group with no guards still earns a stack when it mutates and an allowlist was configured:
    // the sign-in and passkey POSTs carry no identity, so this is their only cross-origin defence.
    if (group.guards.length === 0 && origin === undefined && !rateLimit) continue;

    const paths = [...new Set(routes.map((leaf) => leaf.pattern.source))];
    const guards = group.guards.map((name) => guardMiddleware(name, options, group));
    const onRefuse = group.medium === "json" ? answerAsProblem : withSignoutRecovery(options.routes.auth, routes, options.onRefuse);
    groups.push({
      paths,
      ...(origin && { origin }),
      ...(rateLimit && { rateLimit }),
      ...(guards.length > 0 && { guards }),
      ...(onRefuse && { onRefuse }),
    });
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
    ...new Set(Object.values(options.routes).flatMap((routeMap: RouteMap | undefined) => (routeMap === undefined ? [] : sampleUrls(routeMap)))),
  ];
  return { guards: groups.map((group) => ({ ...group, csrfCovers })), sessionMaxAgeAtLeastMs: options.auth.services.absoluteLifetimeMs };
}
