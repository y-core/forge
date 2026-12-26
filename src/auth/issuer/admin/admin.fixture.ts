import { Forge } from "../../../app/forge-app";
import { applyMiddlewareChain } from "../../../app/middleware-chain";
import { createPageShell } from "../../../app/shell";
import { getAppContext } from "../../../context/types";
import type { RefuseHook } from "../../../context/types";
import { importKeyRing } from "../../../crypto/keyring/ring";
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT } from "../../../form/constants";
import { issueCsrfToken } from "../../../form/csrf";
import { err, ok } from "../../../result/result";
import type { RateLimit } from "../../../security/types";
import { createAnonymousSession } from "../../../session/anonymous";
import { generateUuidv7 } from "../../../storage/db/uuid";
import { nullLogger } from "../../../testing/context";
import { readAttributeValues } from "../../../testing/markup";
import { mapHandler } from "../../../testing/route";
import { acceptsClientRole } from "../../clients/registration";
import { AuthStoreError } from "../../errors";
import type { AuthSecondFactorKind } from "../../factors/types";
import { normalizeEmail } from "../../stores/email";
import type { AdminUserStore, AuthSecurityEventStore, AuthSessionStore, AuthUser, UserStore } from "../../types";
import { AUTH_FORM_MAX_BYTES } from "../../web/actions";
import { createAuthGuards, requireAuth } from "../../web/guards";
import { listAuthEnrollmentPaths } from "../../web/paths";
import { registerAdmin } from "../../web/register";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "../../web/routes";
import type { AuthWebOptions } from "../../web/types";
import {
  FAKE_RATE_LIMITS,
  FAKE_UNLIMITED_GROUPS,
  approvedSession,
  createFakeAdminUserStore,
  createFakeAuthIcon,
  createFakeApproval,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthUser,
  createFakeAuthUserStore,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  createFakeSecurityEventStore,
  fakeLimiterContribution,
  signedInSession,
} from "../../web/web.fixture";
import { AUTH_CLIENT_INVITATION_TTL_MS } from "../stores/invitations";
import type {
  AuthClient,
  AuthClientEvent,
  AuthClientEventStore,
  AuthClientGrant,
  AuthClientGrantStore,
  AuthClientInvitation,
  AuthClientInvitationStore,
  AuthClientStore,
  AuthClientWriteStamp,
  AuthIssuerConsoleStore,
} from "../types";
import { createAuthIssuerConsole } from "./console";
import { createAuthIssuerAdminGuards } from "./guards";
import { registerAuthIssuerAdmin } from "./register";
import { defineAuthIssuerAdminRoutes } from "./routes";
import type { AuthIssuerAdminStores, AuthIssuerAdminViews } from "./types";

interface IssuerAdminEnv extends Record<string, unknown> {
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
  access: { policy: "invite" },
  roles: [],
  createdAt: 1,
  updatedAt: 1,
};

/** The origin every test request is sent from, and the one the mount allows. @internal */
export const ISSUER_ADMIN_ORIGIN = "http://localhost";

/** The routes the mount registers, under `/admin` as the embedded admin pages sit. @internal */
export const adminRoutes = defineAuthIssuerAdminRoutes("/admin");

// At the mounts `createFakeAuthWebPaths` builds its hrefs over.
const webRoutes = { auth: defineAuthRoutes("/auth"), account: defineAccountRoutes("/account"), admin: defineAdminRoutes("/admin") };

/** A console store of an empty deployment with one administrator, answering `overrides` in place of its own reads. @internal */
export function createFakeIssuerConsoleStore(overrides: Partial<AuthIssuerConsoleStore> = {}): AuthIssuerConsoleStore {
  return {
    readOverview: async () => ok({ users: 1, admins: 1, apps: 0, liveSessions: 1, pendingInvitations: 0, lockedUsers: 0, flaggedApps: [] }),
    listSessions: async () => ok([]),
    countClients: async (_at, ids) => ok(new Map(ids.map((id) => [id, { members: 0, liveSessions: 0 }]))),
    listAccess: async () => ok(new Map()),
    listSessionApps: async () => ok(new Map()),
    ...overrides,
  };
}

type IssuerAdminFailing = "clients" | "grants" | "invitations" | "events" | null;

/** In-memory admin stores over `clients`, `grants`, `events` and `invitations`, inviting an account of `unverified` in place of a grant, each kept where a test reads it back, recording every write's stamp in `stamps`. @internal */
export function createFakeIssuerAdminStores(
  clients: readonly AuthClient[] = [NOTES],
  grants: readonly AuthClientGrant[] = [],
  failing: IssuerAdminFailing = null,
  events: readonly AuthClientEvent[] = [],
  invitations: readonly AuthClientInvitation[] = [],
  unverified: readonly AuthUser[] = [],
): AuthIssuerAdminStores & {
  readonly clientRows: Map<string, AuthClient>;
  readonly grantRows: Map<string, AuthClientGrant>;
  readonly invitationRows: Map<string, AuthClientInvitation>;
  readonly stamps: AuthClientWriteStamp[];
} {
  const clientRows = new Map(clients.map((client) => [client.id, client]));
  const grantRows = new Map(grants.map((grant) => [`${grant.userId}/${grant.clientId}`, grant]));
  const invitationRows = new Map(invitations.map((invitation) => [invitation.id, invitation]));
  const stamps: AuthClientWriteStamp[] = [];
  const down = (operation: string) => err(new AuthStoreError("unavailable", operation));
  const change = async (id: string, operation: string, stamp: AuthClientWriteStamp, update: (client: AuthClient) => AuthClient) => {
    stamps.push(stamp);
    if (failing === "clients") return down(operation);
    const held = clientRows.get(id);
    if (held !== undefined) clientRows.set(id, update(held));
    return ok(held !== undefined);
  };
  const clientStore: AuthClientStore = {
    create: async (input, stamp) => {
      stamps.push(stamp);
      if (failing === "clients") return down("clients.create");
      const { at } = stamp;
      const client = {
        ...input,
        roles: input.roles ?? [],
        id: generateUuidv7(),
        previousSecretHash: null,
        disabledAt: null,
        createdAt: at,
        updatedAt: at,
      };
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
    setUris: (id, uris, stamp) => change(id, "clients.setUris", stamp, (client) => ({ ...client, ...uris, updatedAt: stamp.at })),
    rotateSecret: async (id, secretHash, stamp) => {
      stamps.push(stamp);
      if (failing === "clients") return down("clients.rotateSecret");
      const held = clientRows.get(id);
      if (held === undefined) return ok("not-found");
      if (held.previousSecretHash !== null) return ok("previous-secret-live");
      clientRows.set(id, { ...held, previousSecretHash: held.secretHash, secretHash, updatedAt: stamp.at });
      return ok("changed");
    },
    retirePreviousSecret: (id, stamp) =>
      change(id, "clients.retirePreviousSecret", stamp, (client) => ({ ...client, previousSecretHash: null, updatedAt: stamp.at })),
    setDisabled: (id, disabled, stamp) =>
      change(id, "clients.setDisabled", stamp, (client) => ({ ...client, disabledAt: disabled ? stamp.at : null, updatedAt: stamp.at })),
    setAccess: async (id, access, stamp) => {
      const held = clientRows.get(id);
      if (held !== undefined && access.policy === "open" && !acceptsClientRole(held.roles, access.defaultRole)) return ok("role-unlisted");
      const set = await change(id, "clients.setAccess", stamp, (client) => ({ ...client, access, updatedAt: stamp.at }));
      return set.ok ? ok(set.data ? "written" : "not-found") : set;
    },
    setRoles: async (id, roles, stamp) => {
      const access = clientRows.get(id)?.access;
      const invited = [...invitationRows.values()].filter((invitation) => invitation.expiresAt > stamp.at);
      const held = [...grantRows.values(), ...invited].filter((holder) => holder.clientId === id).map((holder) => holder.role);
      const inUse = [...new Set(access?.policy === "open" ? [...held, access.defaultRole] : held)].filter(
        (role) => !acceptsClientRole(roles, role),
      );
      if (inUse.length > 0) return ok({ status: "roles-in-use", inUse: inUse.sort() });
      const set = await change(id, "clients.setRoles", stamp, (client) => ({ ...client, roles, updatedAt: stamp.at }));
      return set.ok ? ok({ status: set.data ? "written" : "not-found" }) : set;
    },
  };
  const grantStore: AuthClientGrantStore = {
    put: async (member, role, stamp) => {
      stamps.push(stamp);
      if (failing === "grants") return down("clientGrants.put");
      if (!acceptsClientRole(clientRows.get(member.clientId)?.roles ?? [], role)) return ok("role-unlisted");
      const key = `${member.userId}/${member.clientId}`;
      const invitee = unverified.find((user) => user.id === member.userId);
      if (invitee !== undefined) {
        grantRows.delete(key);
        const id = generateUuidv7();
        const { at, adminId } = stamp;
        const expiresAt = at + AUTH_CLIENT_INVITATION_TTL_MS;
        invitationRows.set(id, { id, clientId: member.clientId, email: invitee.emailKey, role, adminId, createdAt: at, expiresAt });
        return ok("invited");
      }
      grantRows.set(key, { ...member, role, createdAt: grantRows.get(key)?.createdAt ?? stamp.at, updatedAt: stamp.at });
      return ok("written");
    },
    find: async (member) => (failing === "grants" ? down("clientGrants.find") : ok(grantRows.get(`${member.userId}/${member.clientId}`) ?? null)),
    grantOpenDefault: async (member, at) => {
      if (failing === "grants") return down("clientGrants.grantOpenDefault");
      const key = `${member.userId}/${member.clientId}`;
      const existing = grantRows.get(key);
      if (existing !== undefined) return ok(existing);
      const client = clientRows.get(member.clientId);
      if (client === undefined || client.access.policy !== "open" || client.disabledAt !== null) return ok(null);
      const grant = { ...member, role: client.access.defaultRole, createdAt: at, updatedAt: at };
      grantRows.set(key, grant);
      return ok(grant);
    },
    claimInvitation: async () => ok(null),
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
    revoke: async (member, stamp) => {
      stamps.push(stamp);
      return failing === "grants" ? down("clientGrants.revoke") : ok(grantRows.delete(`${member.userId}/${member.clientId}`));
    },
  };
  const invitationStore: AuthClientInvitationStore = {
    invite: async ({ clientId, email }, role, stamp) => {
      stamps.push(stamp);
      if (failing === "invitations") return down("clientInvitations.invite");
      if (!acceptsClientRole(clientRows.get(clientId)?.roles ?? [], role)) return ok("role-unlisted");
      const id = generateUuidv7();
      const expiresAt = stamp.at + AUTH_CLIENT_INVITATION_TTL_MS;
      invitationRows.set(id, { id, clientId, email: normalizeEmail(email), role, adminId: stamp.adminId, createdAt: stamp.at, expiresAt });
      return ok("written");
    },
    listByClient: async (clientId, at, page = {}) => {
      if (failing === "invitations") return down("clientInvitations.listByClient");
      const held = [...invitationRows.values()]
        .filter((invitation) => invitation.clientId === clientId && invitation.expiresAt > at)
        .sort((left, right) => right.id.localeCompare(left.id));
      return ok(held.filter((invitation) => page.after === undefined || invitation.id < page.after).slice(0, page.limit ?? 50));
    },
    cancel: async ({ clientId, id }, stamp) => {
      stamps.push(stamp);
      if (failing === "invitations") return down("clientInvitations.cancel");
      return ok(invitationRows.get(id)?.clientId === clientId && invitationRows.delete(id));
    },
  };
  const eventStore: AuthClientEventStore = {
    list: async (page = {}) => {
      if (failing === "events") return down("clientEvents.list");
      const { after, limit = 50, byAdmin } = page;
      const held = events
        .filter((event) => (!byAdmin || event.adminId !== null) && (after === undefined || event.id < after))
        .sort((left, right) => right.id.localeCompare(left.id));
      return ok(held.slice(0, limit).map((event) => ({ ...event, clientName: clientRows.get(event.clientId)?.name ?? "" })));
    },
    listByClient: async (clientId, page = {}) => {
      if (failing === "events") return down("clientEvents.listByClient");
      const held = events.filter((event) => event.clientId === clientId).sort((left, right) => right.id.localeCompare(left.id));
      return ok(held.filter((event) => page.after === undefined || event.id < page.after).slice(0, page.limit ?? 50));
    },
  };
  const tombstones = { list: async () => ok([]) };
  return {
    clients: clientStore,
    grants: grantStore,
    invitations: invitationStore,
    events: eventStore,
    console: createFakeIssuerConsoleStore(),
    tombstones,
    clientRows,
    grantRows,
    invitationRows,
    stamps,
  };
}

/** What a test mounts the admin pages with: the stores, the account `/test/signin` signs in, and the step-up mark it stamps. @internal */
export interface IssuerAdminMountOptions {
  readonly stores?: FakeIssuerAdminStores | undefined;
  readonly users?: readonly AuthUser[] | undefined;
  /** What the administrative store answers in place of its reads over `users`, as a store that cannot say would. Defaults to none. */
  readonly adminUsers?: Partial<AdminUserStore> | undefined;
  /** What the user store answers in place of its reads over `users`, as a store that cannot say would. Defaults to none. */
  readonly userStore?: Partial<UserStore> | undefined;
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
  /** The admin views the mount overrides. Defaults to none, so forge's own. */
  readonly views?: AuthIssuerAdminViews | undefined;
  /** What the session store answers in place of its reads over `users`, as a store that cannot be read would. Defaults to none. */
  readonly sessions?: Partial<AuthSessionStore> | undefined;
  /** The security events the activity pages read. Defaults to none recorded. */
  readonly events?: AuthSecurityEventStore | undefined;
  /** What the console's store answers, which also mounts the auth host's own user pages beside the app pages. Defaults to no console. */
  readonly console?: Partial<AuthIssuerConsoleStore> | undefined;
  /** Mounts the auth host's own user pages though no console is. Defaults to off. */
  readonly userPages?: true | undefined;
  /** The refusal hook the guards answer through. Defaults to none. */
  readonly onRefuse?: RefuseHook<IssuerAdminEnv> | undefined;
}

type FakeIssuerAdminStores = ReturnType<typeof createFakeIssuerAdminStores>;

/** The admin pages mounted as a host mounts them, with `GET /test/signin` signing `options.userId`, else `fixedAda`, in. @internal */
export function mountIssuerAdmin(options: IssuerAdminMountOptions = {}) {
  const users = options.users ?? [fixedAda, fixedGrace];
  const sessions = { ...createFakeAuthSessionStore(users), ...options.sessions };
  const services = createFakeAuthServicesResolver<IssuerAdminEnv>({
    sessions,
    users: { ...createFakeAuthUserStore(users), ...options.userStore },
    admin: createFakeAdminUserStore(users, options.adminUsers),
    events: options.events ?? createFakeSecurityEventStore([]),
  });
  const mountsUsers = options.console !== undefined || options.userPages === true;
  const consoleStore = createFakeIssuerConsoleStore(options.console);
  const fake = createFakeAuthWebOptions();
  const icon = createFakeAuthIcon();
  const web: AuthWebOptions<IssuerAdminEnv> = {
    ...fake,
    icon,
    resolveServices: services,
    now: undefined,
    ...(options.console === undefined
      ? {}
      : { console: createAuthIssuerConsole({ routes: adminRoutes, paths: fake.paths, store: () => consoleStore, icon: () => null }) }),
  };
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
    ...(options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse }),
  });
  const webContribution = createAuthGuards<IssuerAdminEnv>({
    routes: webRoutes,
    auth,
    web,
    enrollment: { factors, enrollmentPaths: listAuthEnrollmentPaths(web.paths.auth), stepUpPath, settledPath: "/" },
    origin: { allowedOrigins: [ISSUER_ADMIN_ORIGIN] },
    rateLimit: FAKE_UNLIMITED_GROUPS,
    approval: createFakeApproval(),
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
    contributions: [
      fakeLimiterContribution,
      ...(mountsUsers ? [webContribution] : []),
      options.requireAdmin === false ? authOnly(contribution) : contribution,
    ],
  });
  if (mountsUsers) registerAdmin(app, webRoutes.admin, web);
  registerAuthIssuerAdmin(app, adminRoutes, { auth: web, stores: () => stores, icon, views: options.views });
  const stepUpAt = options.stepUpAt === undefined ? Date.now() : (options.stepUpAt ?? undefined);
  mapHandler(app, "GET", "/test/signin", {
    middleware: [signedInSession(sessions, options.userId ?? fixedAda.id, stepUpAt), approvedSession()],
    handler: () => new Response(null, { status: 204 }),
  });
  // A token for any path, so a refusal past the CSRF check can be proved on a page the visitor cannot open.
  mapHandler(app, "GET", "/test/token", async (context) => {
    const c = getAppContext<IssuerAdminEnv>(context);
    return new Response(await issueCsrfToken(c, c.url.searchParams.get("for") ?? "/"));
  });
  return { app, stores, sessions, web };
}

/** The bindings every test request is served with. @internal */
export const ISSUER_ADMIN_BINDINGS: IssuerAdminEnv = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
};

function tokenFor(html: string, action: string): string {
  const form = html.indexOf(`action="${action}"`);
  if (form === -1) return "";
  return new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(html.slice(form))?.[1] ?? "";
}

function formPaddedInCsrfField(fields: Record<string, string>, bytes: number): string {
  const prefix = new URLSearchParams({ ...fields, [CSRF_FIELD_DEFAULT]: "" }).toString();
  return prefix + "x".repeat(bytes - prefix.length);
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
  async function postSizedWithHeaderToken(
    action: string,
    fields: Record<string, string>,
    bytes: number = AUTH_FORM_MAX_BYTES + 1,
  ): Promise<Response> {
    const token = await (await send(`/test/token?for=${encodeURIComponent(action)}`)).text();
    return send(action, {
      method: "POST",
      headers: { origin: ISSUER_ADMIN_ORIGIN, "content-type": "application/x-www-form-urlencoded", [CSRF_HEADER_DEFAULT]: token },
      body: formPaddedInCsrfField(fields, bytes),
    });
  }
  // The token travels in its header, so the pages' check of the administrator is behind the body's first byte.
  async function postHeld(action: string, fields: Record<string, string>, whileHeld: () => Promise<void>): Promise<Response> {
    const token = await (await send(`/test/token?for=${encodeURIComponent(action)}`)).text();
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        async pull(controller) {
          await whileHeld();
          controller.enqueue(new TextEncoder().encode(new URLSearchParams(fields).toString()));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return send(action, {
      method: "POST",
      headers: { origin: ISSUER_ADMIN_ORIGIN, "content-type": "application/x-www-form-urlencoded", [CSRF_HEADER_DEFAULT]: token },
      body,
      duplex: "half",
    } as RequestInit);
  }
  const fragment = (path: string) => send(path, { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
  return {
    get: (path: string) => send(path),
    fragment,
    post,
    submit,
    postWithToken,
    postSizedWithHeaderToken,
    postHeld,
    signIn: () => send("/test/signin"),
  };
}

function headOf(res: Response) {
  return {
    status: res.status,
    names: [...new Set(res.headers.keys())].sort(),
    contentType: res.headers.get("content-type"),
    cacheControl: res.headers.get("cache-control"),
  };
}

/** Drives one request through a default mount and one overriding `views`, each signed in as `fixedAda` over its own `stores()`. @internal */
export async function serveWithAndWithout(
  views: AuthIssuerAdminViews,
  drive: (browser: ReturnType<typeof issuerAdminBrowser>) => Promise<Response>,
  stores: () => FakeIssuerAdminStores = () => createFakeIssuerAdminStores(),
) {
  const fallback = issuerAdminBrowser(mountIssuerAdmin({ stores: stores() }).app);
  await fallback.signIn();
  const fallbackRes = await drive(fallback);
  const mounted = mountIssuerAdmin({ stores: stores(), views });
  const own = issuerAdminBrowser(mounted.app);
  await own.signIn();
  const ownRes = await drive(own);
  return {
    fallback: { head: headOf(fallbackRes), refs: readAttributeValues(await fallbackRes.text(), "data-ref") },
    own: { head: headOf(ownRes), body: await ownRes.text() },
    browser: own,
    stores: mounted.stores,
    web: mounted.web,
  };
}
