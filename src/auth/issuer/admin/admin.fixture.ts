import { Forge } from "../../../app/forge-app";
import { applyMiddlewareChain } from "../../../app/middleware-chain";
import { createPageShell } from "../../../app/shell";
import { getAppContext } from "../../../context/types";
import { importKeyRing } from "../../../crypto/keyring/ring";
import { CSRF_FIELD_DEFAULT } from "../../../form/constants";
import { issueCsrfToken } from "../../../form/csrf";
import { err, ok } from "../../../result/result";
import type { RateLimit } from "../../../security/types";
import { createAnonymousSession } from "../../../session/anonymous";
import { generateUuidv7 } from "../../../storage/db/uuid";
import { nullLogger } from "../../../testing/context";
import { mapHandler } from "../../../testing/route";
import { AuthStoreError } from "../../errors";
import type { AuthSecondFactorKind } from "../../factors/types";
import type { AuthUser } from "../../types";
import { requireAuth } from "../../web/guards";
import { listAuthEnrollmentPaths } from "../../web/paths";
import type { AuthWebOptions } from "../../web/types";
import {
  FAKE_RATE_LIMITS,
  createFakeAdminUserStore,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthUser,
  createFakeAuthUserStore,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  fakeLimiterContribution,
  signedInSession,
} from "../../web/web.fixture";
import type { AuthClient, AuthClientGrant, AuthClientGrantStore, AuthClientStore } from "../types";
import { createAuthIssuerAdminGuards } from "./guards";
import { registerAuthIssuerAdmin } from "./register";
import { defineAuthIssuerAdminRoutes } from "./routes";
import type { AuthIssuerAdminStores } from "./types";

/** The bindings the admin mount reads. @internal */
export interface IssuerAdminEnv extends Record<string, unknown> {
  readonly SESSION_SECRET: string;
  readonly CSRF_SECRET: string;
  readonly LIMITER: RateLimit;
}

/** The administrator every test signs in as. @internal */
export const fixedAda = createFakeAuthUser({
  id: "01920000-0000-7000-8000-00000000000a",
  email: "ada@example.com",
  emailKey: "ada@example.com",
  isAdmin: true,
});

/** The account access is granted to, and the non-administrator the refusals are tested with. @internal */
export const fixedGrace = createFakeAuthUser({
  id: "01920000-0000-7000-8000-00000000000b",
  email: "grace@example.com",
  emailKey: "grace@example.com",
});

/** The registered app the tests manage. @internal */
export const NOTES: AuthClient = {
  id: "01920000-0000-7000-8000-000000000001",
  slug: "notes",
  name: "Notes",
  redirectUris: ["https://notes.example.test/auth/callback"],
  postLogoutUris: ["https://notes.example.test/"],
  secretHash: new Uint8Array(32),
  previousSecretHash: null,
  disabledAt: null,
  createdAt: 1,
  updatedAt: 1,
};

/** The origin every test request is sent from, and the one the mount allows. @internal */
export const ISSUER_ADMIN_ORIGIN = "http://localhost";

/** The routes the mount registers, under `/admin` as the embedded admin pages sit. @internal */
export const adminRoutes = defineAuthIssuerAdminRoutes("/admin");

/** Which store the fake answers every call of with an error. @internal */
export type IssuerAdminFailing = "clients" | "grants" | null;

/** In-memory admin stores over `clients` and `grants`, each kept in a map a test reads back. @internal */
export function createFakeIssuerAdminStores(
  clients: readonly AuthClient[] = [NOTES],
  grants: readonly AuthClientGrant[] = [],
  failing: IssuerAdminFailing = null,
): AuthIssuerAdminStores & { readonly clientRows: Map<string, AuthClient>; readonly grantRows: Map<string, AuthClientGrant> } {
  const clientRows = new Map(clients.map((client) => [client.id, client]));
  const grantRows = new Map(grants.map((grant) => [`${grant.userId}/${grant.clientId}`, grant]));
  const down = (operation: string) => err(new AuthStoreError("unavailable", operation));
  const change = async (id: string, operation: string, update: (client: AuthClient) => AuthClient) => {
    if (failing === "clients") return down(operation);
    const held = clientRows.get(id);
    if (held !== undefined) clientRows.set(id, update(held));
    return ok(held !== undefined);
  };
  const clientStore: AuthClientStore = {
    create: async (input, at) => {
      if (failing === "clients") return down("clients.create");
      const client = { ...input, id: generateUuidv7(), previousSecretHash: null, disabledAt: null, createdAt: at, updatedAt: at };
      clientRows.set(client.id, client);
      return ok(client);
    },
    findById: async (id) => (failing === "clients" ? down("clients.findById") : ok(clientRows.get(id) ?? null)),
    findBySlug: async (slug) =>
      failing === "clients" ? down("clients.findBySlug") : ok([...clientRows.values()].find((client) => client.slug === slug) ?? null),
    list: async (page = {}) => {
      if (failing === "clients") return down("clients.list");
      const sorted = [...clientRows.values()].sort((left, right) => left.slug.localeCompare(right.slug));
      return ok(sorted.filter((client) => page.after === undefined || client.slug > page.after).slice(0, page.limit ?? 50));
    },
    setUris: (id, uris, at) => change(id, "clients.setUris", (client) => ({ ...client, ...uris, updatedAt: at })),
    rotateSecret: async (id, secretHash, at) => {
      if (failing === "clients") return down("clients.rotateSecret");
      const held = clientRows.get(id);
      if (held === undefined) return ok("not-found");
      if (held.previousSecretHash !== null) return ok("previous-secret-live");
      clientRows.set(id, { ...held, previousSecretHash: held.secretHash, secretHash, updatedAt: at });
      return ok("changed");
    },
    retirePreviousSecret: (id, at) =>
      change(id, "clients.retirePreviousSecret", (client) => ({ ...client, previousSecretHash: null, updatedAt: at })),
    setDisabled: (id, disabled, at) =>
      change(id, "clients.setDisabled", (client) => ({ ...client, disabledAt: disabled ? at : null, updatedAt: at })),
  };
  const grantStore: AuthClientGrantStore = {
    put: async (member, role, at) => {
      if (failing === "grants") return down("clientGrants.put");
      const key = `${member.userId}/${member.clientId}`;
      grantRows.set(key, { ...member, role, createdAt: grantRows.get(key)?.createdAt ?? at, updatedAt: at });
      return ok();
    },
    find: async (member) => (failing === "grants" ? down("clientGrants.find") : ok(grantRows.get(`${member.userId}/${member.clientId}`) ?? null)),
    listByUser: async (userId, page = {}) => {
      if (failing === "grants") return down("clientGrants.listByUser");
      const held = [...grantRows.values()]
        .filter((grant) => grant.userId === userId)
        .sort((left, right) => left.clientId.localeCompare(right.clientId));
      return ok(held.filter((grant) => page.after === undefined || grant.clientId > page.after).slice(0, page.limit ?? 50));
    },
    listByClient: async (clientId, page = {}) => {
      if (failing === "grants") return down("clientGrants.listByClient");
      const held = [...grantRows.values()]
        .filter((grant) => grant.clientId === clientId)
        .sort((left, right) => left.userId.localeCompare(right.userId));
      return ok(held.filter((grant) => page.after === undefined || grant.userId > page.after).slice(0, page.limit ?? 50));
    },
    revoke: async (member) => (failing === "grants" ? down("clientGrants.revoke") : ok(grantRows.delete(`${member.userId}/${member.clientId}`))),
  };
  return { clients: clientStore, grants: grantStore, clientRows, grantRows };
}

/** What a test mounts the admin pages with: the stores, the account `/test/signin` signs in, and the step-up mark it stamps. @internal */
export interface IssuerAdminMountOptions {
  readonly stores?: FakeIssuerAdminStores | undefined;
  readonly users?: readonly AuthUser[] | undefined;
  readonly userId?: string | undefined;
  /** Defaults to now, a fresh step-up; `null` signs in with none. */
  readonly stepUpAt?: number | null | undefined;
  /** The origin the mount allows submissions from. Defaults to `ISSUER_ADMIN_ORIGIN`. */
  readonly origin?: string | undefined;
  /** The web options' `returnParam` the guards read. Defaults to none, so `next`. */
  readonly returnParam?: string | undefined;
  /** The second factors every account must enroll. Defaults to none. */
  readonly mandatory?: readonly AuthSecondFactorKind[] | undefined;
  /** `false` guards the pages with `requireAuth` alone, as a host chain lacking `requireAdmin` would. Defaults to the full admin group. */
  readonly requireAdmin?: false | undefined;
}

/** The in-memory stores `fakeIssuerAdminStores` builds, with the maps a test reads back. @internal */
export type FakeIssuerAdminStores = ReturnType<typeof createFakeIssuerAdminStores>;

/** The admin pages mounted as a host mounts them, with `GET /test/signin` signing `options.userId`, else `fixedAda`, in. @internal */
export function mountIssuerAdmin(options: IssuerAdminMountOptions = {}) {
  const users = options.users ?? [fixedAda, fixedGrace];
  const sessions = createFakeAuthSessionStore(users);
  const services = createFakeAuthServicesResolver<IssuerAdminEnv>({
    sessions,
    users: createFakeAuthUserStore(users),
    admin: createFakeAdminUserStore(users),
  });
  const web: AuthWebOptions<IssuerAdminEnv> = { ...createFakeAuthWebOptions(), resolveServices: services, now: undefined };
  const stores = options.stores ?? createFakeIssuerAdminStores();
  const returnParam = options.returnParam === undefined ? {} : { returnParam: options.returnParam };
  const auth = { services, signinPath: web.paths.auth.signin() };
  const factors = () => createFakeFactorRegistry(options.mandatory ?? [], options.mandatory);
  const stepUpPath = web.paths.auth.verify.show();
  const contribution = createAuthIssuerAdminGuards<IssuerAdminEnv>({
    routes: adminRoutes,
    auth,
    web: returnParam,
    enrollment: { factors, enrollmentPaths: listAuthEnrollmentPaths(web.paths.auth), stepUpPath, settledPath: "/" },
    origin: { allowedOrigins: [options.origin ?? ISSUER_ADMIN_ORIGIN] },
    rateLimit: { binding: "LIMITER" },
  });
  const authOnly = (full: typeof contribution): typeof contribution => ({
    ...full,
    guards: full.guards.map((group) => ({
      ...group,
      guards: [requireAuth<IssuerAdminEnv>({ ...auth, ...returnParam, factors, stepUpPath, medium: "html" })],
    })),
  });
  const app = new Forge<IssuerAdminEnv>(nullLogger);
  app.setShell(createPageShell({ stylesheet: "/assets/app.css" }));
  applyMiddlewareChain<IssuerAdminEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"] },
    trustCfHeaders: true,
    rateLimits: FAKE_RATE_LIMITS,
    session: createAnonymousSession<IssuerAdminEnv>({ ring: (bindings) => importKeyRing([bindings.SESSION_SECRET]), storage: "cookie" }),
    csrf: { ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]), subject: "session" },
    contributions: [fakeLimiterContribution, options.requireAdmin === false ? authOnly(contribution) : contribution],
  });
  registerAuthIssuerAdmin(app, adminRoutes, { auth: web, stores: () => stores });
  const stepUpAt = options.stepUpAt === undefined ? Date.now() : (options.stepUpAt ?? undefined);
  mapHandler(app, "GET", "/test/signin", {
    middleware: [signedInSession(sessions, options.userId ?? fixedAda.id, stepUpAt)],
    handler: () => new Response(null, { status: 204 }),
  });
  // A token for any path, so a refusal past the CSRF check can be proved on a page the visitor cannot open.
  mapHandler(app, "GET", "/test/token", async (context) => {
    const c = getAppContext<IssuerAdminEnv>(context);
    return new Response(await issueCsrfToken(c, c.url.searchParams.get("for") ?? "/"));
  });
  return { app, stores, sessions };
}

/** The bindings every test request is served with. @internal */
export const ISSUER_ADMIN_BINDINGS: IssuerAdminEnv = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
};

/** The CSRF token the form posting to `action` in `html` carries, or `""` when it renders none. @internal */
export function tokenFor(html: string, action: string): string {
  const form = html.indexOf(`action="${action}"`);
  if (form === -1) return "";
  return new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(html.slice(form))?.[1] ?? "";
}

/** One browser over `app`, keeping its session cookie. @internal */
export function issuerAdminBrowser(app: Forge<IssuerAdminEnv>) {
  let cookie = "";
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = {
      "cf-connecting-ip": "203.0.113.7",
      ...(init.headers as Record<string, string> | undefined),
      ...(cookie === "" ? {} : { cookie }),
    };
    const res = await app.request(path, { ...init, headers }, ISSUER_ADMIN_BINDINGS);
    const set = res.headers.getSetCookie().find((value) => value.startsWith("__Host-session="));
    if (set !== undefined) cookie = set.split(";")[0] ?? cookie;
    return res;
  }
  function post(path: string, fields: Record<string, string>, origin = ISSUER_ADMIN_ORIGIN): Promise<Response> {
    return send(path, {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  }
  async function submit(page: string, action: string, fields: Record<string, string> = {}): Promise<Response> {
    const html = await (await send(page)).text();
    return post(action, { [CSRF_FIELD_DEFAULT]: tokenFor(html, action), ...fields });
  }
  async function postWithToken(action: string, fields: Record<string, string> = {}): Promise<Response> {
    const token = await (await send(`/test/token?for=${encodeURIComponent(action)}`)).text();
    return post(action, { [CSRF_FIELD_DEFAULT]: token, ...fields });
  }
  return { get: (path: string) => send(path), post, submit, postWithToken, signIn: () => send("/test/signin") };
}
