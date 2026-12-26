import { readTurnstileKey, turnstileVerifyOptions } from "../../app/turnstile";
import { createContextVar } from "../../context/accessor";
import type { AppContext, ContextVar } from "../../context/types";
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT, TURNSTILE_FIELD_DEFAULT } from "../../form/constants";
import { issueCsrfToken } from "../../form/csrf";
import { csrfFieldCtx, csrfHeaderCtx } from "../../form/csrf-context";
import { sanitizeRedirectPath } from "../../http/redirect-path";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { isSerializedHttpsOrigin } from "../../security/url";
import { createAdminUserService } from "../admin/service";
import type { AuthFactorService, EnrollableFactorService, TotpAppFactorService, TotpReplaceableFactorService } from "../factors/types";
import { PASSKEY_CSRF_HEADER_DEFAULT } from "../passkey-contract";
import type { AuthFactorKind, PasskeyMode } from "../types";
import type {
  AuthConsoleSection,
  AuthPageFrame,
  AuthPerRequest,
  AuthRequestSurface,
  AuthTurnstileCheck,
  AuthTurnstileFlow,
  AuthTurnstileOptions,
  AuthWebOptions,
} from "./types";
import type { AuthBrand, AuthPasskeyContract, AuthTopBar, AuthTurnstileWidget } from "./views/types";

type AuthServicesMemo = ContextVar<Promise<AuthRequestSurface>>;

// warden-allow code-rules-module-state — a memo keyed by the options object it derives from, never by a request
const authServicesMemos = new WeakMap<object, AuthServicesMemo>();

function readServicesMemo(resolver: object): AuthServicesMemo {
  const held = authServicesMemos.get(resolver);
  if (held !== undefined) return held;
  const created = createContextVar<Promise<AuthRequestSurface>>("auth.services");
  authServicesMemos.set(resolver, created);
  return created;
}

/** This request's services from `options.resolveServices`, built once per resolver however many times this request asks for them. @internal */
export function authServices<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): Promise<AuthRequestSurface> {
  const authServicesCtx = readServicesMemo(options.resolveServices);
  const held = authServicesCtx.getOptional(c);
  if (held) return held;
  const built = Promise.resolve(options.resolveServices(c)).then((services) => ({
    ...services,
    admin: createAdminUserService({ users: services.admin }),
  }));
  authServicesCtx.set(c, built);
  return built;
}

function assertAuthPublicOrigin(operation: string, origin: string): string {
  if (isSerializedHttpsOrigin(origin)) return origin;
  throw new Error(
    `${operation}: \`publicOrigin\` must be the https origin browsers reach this Worker on, such as "https://example.com", with no path or trailing slash (got ${JSON.stringify(origin)}).`,
  );
}

/** Reads `publicOrigin` per request, the request's own origin without one; a string is checked once, a function on every call. @internal */
export function resolveAuthPublicOrigin<Bindings>(
  operation: string,
  publicOrigin: AuthPerRequest<Bindings, string> | undefined,
): (c: AppContext<Bindings>) => string {
  if (publicOrigin === undefined) return (c) => c.url.origin;
  if (typeof publicOrigin === "function") return (c) => assertAuthPublicOrigin(operation, publicOrigin(c));
  const origin = assertAuthPublicOrigin(operation, publicOrigin);
  return () => origin;
}

/** This request's clock. @internal */
export function authNow<Bindings>(options: AuthWebOptions<Bindings>): number {
  return options.now === undefined ? Date.now() : options.now();
}

/** Where a request with nothing outstanding is sent. @internal */
export function authSettledPath<Bindings>(options: AuthWebOptions<Bindings>): string {
  return options.settledPath ?? options.paths.account.passkeys();
}

/** The query parameter a return-to path rides under, `next` unless `returnParam` names another. @internal */
export function authReturnParam<Bindings>(options: Pick<AuthWebOptions<Bindings>, "returnParam">): string {
  return options.returnParam ?? "next";
}

/** The same-origin path this request carried under `returnParam`, or `null` where it carried none safe to follow. @internal */
export function authAskedReturn<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): string | null {
  const safe = sanitizeRedirectPath(c.url.searchParams.get(authReturnParam(options)), "");
  return safe === "" ? null : safe;
}

/** The same-origin path this request asked to return to, or the settled one. @internal */
export function authReturnPath<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>): string {
  return authAskedReturn(c, options) ?? authSettledPath(options);
}

/** `path` carrying this request's return-to, when it asked for one that is safe to follow. @internal */
export function authReturnQuery<Bindings>(c: AppContext<Bindings>, options: AuthWebOptions<Bindings>, path: string): string {
  const asked = authAskedReturn(c, options);
  return asked === null ? path : `${path}?${new URLSearchParams({ [authReturnParam(options)]: asked }).toString()}`;
}

/** The header and field a rendered form must carry its token on, each absent where the CSRF policy uses the default. @internal */
export function authCsrfNames<Bindings>(c: AppContext<Bindings>): { csrfHeader?: string; csrfField?: string } {
  const csrfHeader = csrfHeaderCtx.getOptional(c);
  const csrfField = csrfFieldCtx.getOptional(c);
  return {
    ...(csrfHeader === undefined || csrfHeader === CSRF_HEADER_DEFAULT ? {} : { csrfHeader }),
    ...(csrfField === undefined || csrfField === CSRF_FIELD_DEFAULT ? {} : { csrfField }),
  };
}

/** The top bar drawing `brand` on a page `resolveAuthView` does not resolve, absent with no brand to draw. @internal */
export function authBrandTopBar(brand: AuthBrand | undefined): { topBar?: AuthTopBar } {
  return brand === undefined ? {} : { topBar: { brand } };
}

/** The plain-text 404 an auth page or submission answers where its route has nothing to serve. @internal */
export function notFound(): Response {
  return new Response("Not Found", { status: 404 });
}

/** The plain-text 503 an auth page or submission answers when a store or service behind it is down. @internal */
export function unavailable(): Response {
  return new Response("Service Unavailable", { status: 503 });
}

/** The enrollable factor `kind` names, or the refusal a deployment not offering it must answer. @internal */
export function authEnrollable(services: AuthRequestSurface, kind: AuthFactorKind): Result<EnrollableFactorService, Response> {
  const service = services.factors.find(kind);
  if (service === undefined || service.enrollment !== "explicit") return err(notFound());
  return ok(service);
}

function peeksEnrollment(service: AuthFactorService): service is TotpAppFactorService {
  return (
    service.kind === "totp-app" && service.enrollment === "explicit" && "peekEnrollment" in service && typeof service.peekEnrollment === "function"
  );
}

/** The offered authenticator-app factor that can show a pending secret, or the 404 a deployment without one answers. @internal */
export function authTotpApp(services: AuthRequestSurface): Result<TotpAppFactorService, Response> {
  const service = services.factors.find("totp-app");
  return service !== undefined && peeksEnrollment(service) ? ok(service) : err(notFound());
}

function replacesSecret(service: AuthFactorService): service is TotpReplaceableFactorService {
  return (
    peeksEnrollment(service) &&
    "beginReplacement" in service &&
    typeof service.beginReplacement === "function" &&
    "peekReplacement" in service &&
    typeof service.peekReplacement === "function"
  );
}

/** The offered authenticator-app factor where it can replace a confirmed secret in place, or the 404 a deployment without one answers. @internal */
export function authReplaceableTotp(services: AuthRequestSurface): Result<TotpReplaceableFactorService, Response> {
  const service = services.factors.find("totp-app");
  return service !== undefined && replacesSecret(service) ? ok(service) : err(notFound());
}

/** Mints the path-bound tokens a ceremony needs and packs them with the contract the controller reads. @internal */
export async function authPasskeyContract<Bindings>(
  c: AppContext<Bindings>,
  mode: PasskeyMode,
  optionsPath: string,
  verifyPath: string,
  redirect: string,
): Promise<AuthPasskeyContract> {
  const csrfHeader = csrfHeaderCtx.getOptional(c);
  return {
    mode,
    optionsPath,
    verifyPath,
    optionsToken: await issueCsrfToken(c, optionsPath),
    verifyToken: await issueCsrfToken(c, verifyPath),
    redirect,
    ...(csrfHeader !== undefined && csrfHeader !== PASSKEY_CSRF_HEADER_DEFAULT ? { csrfHeader } : {}),
  };
}

/** The Turnstile action each guarded form is bound to. @internal */
export const AUTH_TURNSTILE_ACTIONS: Readonly<Record<AuthTurnstileFlow, string>> = {
  signin: "auth-signin",
  signup: "auth-signup",
  verify: "auth-verify",
  resend: "auth-resend",
  emailChange: "auth-email-change",
};

/** `options.turnstile`, throwing a message naming `caller` when a caller cast past the type left it out. @internal */
export function requireAuthTurnstile<Bindings>(caller: string, options: AuthWebOptions<Bindings>): AuthTurnstileOptions<Bindings> {
  if (options.turnstile === undefined) {
    throw new Error(
      `${caller}: no \`turnstile\` was passed — each form that mails or checks a code is open to anyone who knows an address, so pass \`turnstile: {}\` and each try costs a solved challenge.`,
    );
  }
  return options.turnstile;
}

/** The widget a form guarded by `turnstile` renders under `action`. @internal */
export async function turnstileWidgetFor<Bindings>(
  c: AppContext<Bindings>,
  turnstile: Pick<AuthTurnstileOptions<Bindings>, "keys">,
  action: string,
): Promise<AuthTurnstileWidget> {
  const { keys } = turnstile;
  const siteKey = await readTurnstileKey(c, "siteKey", keys && (async () => (await keys(c)).siteKey));
  return { siteKey, action };
}

/** The check a submission guarded by `turnstile` must pass under `action`. @internal */
export async function turnstileCheckFor<Bindings>(
  c: AppContext<Bindings>,
  turnstile: Pick<AuthTurnstileOptions<Bindings>, "keys" | "verify">,
  action: string,
): Promise<AuthTurnstileCheck> {
  const { keys } = turnstile;
  const secretKey = await readTurnstileKey(c, "secretKey", keys && (async () => (await keys(c)).secretKey));
  return {
    secretKey,
    verify: { ...turnstileVerifyOptions(c, turnstile.verify?.(c)), expectedAction: action, tokenField: TURNSTILE_FIELD_DEFAULT },
  };
}

/** The widget `flow`'s form renders. @internal */
export async function authTurnstileWidget<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  flow: AuthTurnstileFlow,
): Promise<AuthTurnstileWidget> {
  return turnstileWidgetFor(c, requireAuthTurnstile("auth/web", options), AUTH_TURNSTILE_ACTIONS[flow]);
}

/** The check `flow`'s submission must pass. @internal */
export async function authTurnstileCheck<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  flow: AuthTurnstileFlow,
): Promise<AuthTurnstileCheck> {
  return turnstileCheckFor(c, requireAuthTurnstile("auth/web", options), AUTH_TURNSTILE_ACTIONS[flow]);
}

/** The console's frame for an admin page of `section`, or `undefined` where the deployment mounts none. @internal */
export function authConsoleFrame<Bindings>(
  c: AppContext<Bindings>,
  options: AuthWebOptions<Bindings>,
  section: AuthConsoleSection,
): AuthPageFrame | undefined {
  const { console: mounted } = options;
  return mounted === undefined ? undefined : (content) => mounted.frame(c, section, content);
}
