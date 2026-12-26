import type { Forge } from "../../app/forge-app";
import { requireAuth, resolveAuth } from "../web/guards";
import { renderAuthNav } from "../web/nav";
import { AUTH_RETURN_PARAM, authWithQuery } from "../web/paths";
import type { AuthGuardOptions } from "../web/types";
import { relyingFallbackLogger } from "./back-channel";
import { checkAuthUserExists, markAuthDeletionGapReconciled, syncAuthDeletions } from "./deletions";
import { createAuthRelyingGuards } from "./guards";
import { registerAuthRelying } from "./register";
import { requireClientRole } from "./roles";
import { createAuthRelyingServices } from "./services";
import { assertAuthRelyingPath } from "./settings";
import type {
  AuthDeletionSyncOptions,
  AuthDeletionSyncReport,
  AuthRelyingKit,
  AuthRelyingGlobalSignOut,
  AuthRelyingKitOptions,
  AuthRelyingRouteOptions,
} from "./types";

const OPERATION = "createAuthRelying";

function defined<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]: V });
}

function globalSignOut(global: boolean | "back-channel" | undefined): { readonly global?: AuthRelyingGlobalSignOut } {
  if (global === false) return {};
  return { global: global === "back-channel" ? "back-channel" : true };
}

/** Mounts central mode from one set of options: the guards' contribution, the routes, the guards, the nav, the account page and the deletion cron, each built from the lower exports. @public */
export function createAuthRelying<Bindings extends object = Record<string, unknown>>(
  options: AuthRelyingKitOptions<Bindings>,
): AuthRelyingKit<Bindings> {
  const accountPath = assertAuthRelyingPath(OPERATION, "issuerPaths.account", options.issuerPaths?.account ?? "/account");
  const services = createAuthRelyingServices<Bindings>({
    issuer: options.issuer,
    binding: (c) => options.binding(c.env),
    clientId: options.clientId,
    clientSecret: (c) => options.clientSecret(c.env),
    ...defined("cacheMs", options.cacheMs),
    ...defined("timeoutMs", options.timeoutMs),
    ...defined("logger", options.logger),
  });
  const { routes, issuer } = options;
  const contribution = createAuthRelyingGuards<Bindings>({
    routes,
    services,
    origin: options.origin,
    rateLimit: options.rateLimit,
    ...defined("onRefuse", options.onRefuse),
  });
  const accountHref = `${issuer}${authWithQuery(accountPath, AUTH_RETURN_PARAM, options.clientId)}`;
  const nav = renderAuthNav({ ...options.nav, signoutPath: routes.signout.href(), accountHref });
  const returnParam = options.returnParam ?? "next";
  const routeOptions: AuthRelyingRouteOptions<Bindings> = {
    services,
    issuerPaths: { authorize: options.issuerPaths?.authorize, signout: options.issuerPaths?.signout },
    returnParam,
    signOut: { ...defined("keepVisitorData", options.signOut?.keepVisitorData), ...globalSignOut(options.signOut?.global) },
    ...defined("timeoutMs", options.timeoutMs),
    ...defined("logger", options.logger),
    ...defined("stepUpMaxAgeMs", options.stepUpMaxAgeMs),
    ...defined("settledPath", options.settledPath),
    ...defined("signedOutPath", options.signedOutPath),
    ...defined("returnDenials", options.returnDenials),
    ...defined("publicOrigin", options.publicOrigin),
    ...defined("onFailure", options.onFailure),
  };

  function register(app: Forge<Bindings>): void {
    registerAuthRelying(app, routes, routeOptions);
  }

  function requireSignedIn(guard: Pick<AuthGuardOptions<Bindings>, "medium" | "onRefuse"> = {}) {
    return requireAuth<Bindings>({
      services,
      factors: services.factors,
      signinPath: routes.signin.href(),
      stepUpPath: routes.stepUp.href(),
      returnParam,
      ...defined("medium", guard.medium),
      ...defined("onRefuse", guard.onRefuse),
    });
  }

  function resolveSignedIn(guard: Pick<AuthGuardOptions<Bindings>, "onRefuse"> = {}) {
    return resolveAuth<Bindings>({ services, ...defined("onRefuse", guard.onRefuse) });
  }

  async function scheduled(env: Bindings): Promise<AuthDeletionSyncReport> {
    const { deletions } = options;
    const clientSecret = await options.clientSecret(env);
    const db = deletions.db(env);
    const binding = options.binding(env);
    const now = deletions.now ?? Date.now;
    const logger = deletions.logger?.(env);
    const sync: AuthDeletionSyncOptions = {
      binding,
      clientId: options.clientId,
      clientSecret,
      db,
      onDeletions: (listed) => deletions.onDeletions(listed, env),
      ...defined("maxPages", deletions.maxPages),
      ...defined("timeoutMs", options.timeoutMs),
      ...defined("now", deletions.now),
      ...defined("logger", logger),
    };
    const report = await syncAuthDeletions(sync);
    const { oldest } = report;
    if (report.failedAt !== "gap" || oldest === undefined || deletions.reconcileGap === undefined) return report;
    const reconciled = await deletions.reconcileGap({
      env,
      oldest,
      userExists: (userId) =>
        checkAuthUserExists({ binding, clientId: options.clientId, clientSecret, ...defined("timeoutMs", options.timeoutMs) }, userId),
    });
    if (reconciled !== true) return report;
    const marked = await markAuthDeletionGapReconciled(db, oldest, now());
    if (!marked.ok) {
      const log = logger ?? relyingFallbackLogger;
      log.error("auth relying deletion gap mark failed", { code: marked.error.code, operation: marked.error.operation });
      await log.flush();
      return report;
    }
    return syncAuthDeletions(sync);
  }

  return { contribution, register, resolveSignedIn, requireSignedIn, requireRole: requireClientRole, nav, accountUrl: accountHref, scheduled };
}
