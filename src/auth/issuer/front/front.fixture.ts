import { Forge } from "../../../app/forge-app";
import { applyMiddlewareChain } from "../../../app/middleware-chain";
import { createPageShell } from "../../../app/shell";
import type { RefuseHook } from "../../../context/types";
import { importKeyRing } from "../../../crypto/keyring/ring";
import { CSRF_FIELD_DEFAULT } from "../../../form/constants";
import { jsx } from "../../../render/jsx/jsx-runtime";
import type { FC } from "../../../render/jsx/types";
import { err, ok } from "../../../result/result";
import type { RateLimit } from "../../../security/types";
import { createAnonymousSession } from "../../../session/anonymous";
import { nullLogger } from "../../../testing/context";
import { mapHandler } from "../../../testing/route";
import { AuthStoreError } from "../../errors";
import type { AuthFactorRegistry } from "../../factors/types";
import type { AuthSessionStore } from "../../types";
import { listAuthEnrollmentPaths } from "../../web/paths";
import type { AuthPerRequest, AuthWebOptions } from "../../web/types";
import {
  FAKE_RATE_LIMITS,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthUser,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  fakeLimiterContribution,
  signedInSession,
} from "../../web/web.fixture";
import type { AuthClient, AuthClientMember, AuthCodeGrant } from "../types";
import { createAuthIssuerGuards } from "./guards";
import { registerAuthIssuer } from "./register";
import { defineAuthIssuerRoutes } from "./routes";
import type { AuthIssuerStores, AuthIssuerViews } from "./types";

/** A view override recording every props object it is handed, rendering `<main data-view="own">own page</main>`. @internal */
export function recordingView<Props>(): { readonly View: FC<Props>; readonly seen: Props[] } {
  const seen: Props[] = [];
  const View: FC<Props> = (props) => {
    seen.push(props);
    return jsx("main", { "data-view": "own", children: "own page" });
  };
  return { View, seen };
}

/** The auth mount's document around `body`, titled `title`, as the fixture's page shell renders it. @internal */
export function issuerDocument(title: string, body: string): string {
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${title}</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/assets/app.css"></head><body>${body}</body></html>`
  );
}

interface IssuerEnv extends Record<string, unknown> {
  readonly SESSION_SECRET: string;
  readonly CSRF_SECRET: string;
  readonly LIMITER: RateLimit;
}

/** The signed-in visitor every test drives. @internal */
export const fixedAda = createFakeAuthUser({ id: "01920000-0000-7000-8000-00000000000a", email: "ada@example.com" });

/** The registered app every test signs in to. @internal */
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

/** A valid `S256` challenge: RFC 7636 Appendix B's. @internal */
export const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/** The routes the mount registers, at the auth host's root. @internal */
export const issuerRoutes = defineAuthIssuerRoutes("/");

/** An `/authorize` URL for `NOTES` asking with `CHALLENGE`, each parameter replaceable and removable with `null`. @internal */
export function authorizeUrl(overrides: Record<string, string | null> = {}): string {
  const fields: Record<string, string | null> = {
    client_id: NOTES.id,
    redirect_uri: NOTES.redirectUris[0] ?? "",
    state: "s-123",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    ...overrides,
  };
  const kept = Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== null);
  return `/authorize?${new URLSearchParams(kept).toString()}`;
}

interface OpenedGrantCall {
  readonly member: AuthClientMember;
  readonly at: number;
}

/** In-memory issuer stores over `clients`, granting `fixedAda` each client `granted` names, with a pending invitation in each role `invited` maps a client to, recording each open-client grant and each code put. @internal */
export function createFakeIssuerStores(
  clients: readonly AuthClient[] = [NOTES],
  granted: readonly string[] = [NOTES.id],
  failing: "clients" | "grants" | "claim" | "open" | "codes" | null = null,
  invited: Readonly<Record<string, string>> = {},
): AuthIssuerStores & {
  readonly grants: AuthIssuerStores["grants"] & { readonly opened: OpenedGrantCall[] };
  readonly codes: { readonly put: AuthIssuerStores["codes"]["put"]; readonly issued: Map<string, AuthCodeGrant> };
} {
  const down = (operation: string) => err(new AuthStoreError("unavailable", operation));
  const issued = new Map<string, AuthCodeGrant>();
  const roles = new Map(granted.map((clientId) => [`${fixedAda.id}/${clientId}`, "member"]));
  const opened: OpenedGrantCall[] = [];
  const held = (member: AuthClientMember) => {
    const role = roles.get(`${member.userId}/${member.clientId}`);
    return role === undefined ? null : { ...member, role, createdAt: 1, updatedAt: 1 };
  };
  return {
    clients: {
      findById: async (id) => (failing === "clients" ? down("clients.findById") : ok(clients.find((client) => client.id === id) ?? null)),
    },
    grants: {
      opened,
      find: async (member) => (failing === "grants" ? down("clientGrants.find") : ok(held(member))),
      claimInvitation: async (member, at) => {
        if (failing === "claim") return down("clientGrants.claimInvitation");
        const role = invited[member.clientId];
        if (role === undefined) return ok(held(member));
        roles.set(`${member.userId}/${member.clientId}`, role);
        return ok({ ...member, role, createdAt: at, updatedAt: at });
      },
      grantOpenDefault: async (member, at) => {
        opened.push({ member, at });
        if (failing === "grants" || failing === "open") return down("clientGrants.grantOpenDefault");
        const existing = held(member);
        if (existing !== null) return ok(existing);
        const client = clients.find((candidate) => candidate.id === member.clientId);
        if (client === undefined || client.access.policy !== "open" || client.disabledAt !== null) return ok(null);
        roles.set(`${member.userId}/${member.clientId}`, client.access.defaultRole);
        return ok({ ...member, role: client.access.defaultRole, createdAt: at, updatedAt: at });
      },
    },
    codes: {
      issued,
      put: async (code, grant) => {
        if (failing === "codes") return down("codes.put");
        issued.set(code, grant);
        return ok();
      },
    },
  };
}

/** What a test mounts the front channel with: the stores, the account the sign-in route signs in, the step-up mark it stamps, the views it overrides, and the refusal hook the guards answer through. @internal */
export interface IssuerMountOptions<Sessions extends AuthSessionStore> {
  readonly stores?: AuthIssuerStores;
  readonly sessions?: Sessions;
  readonly userId?: string;
  readonly stepUpAt?: number;
  readonly factors?: AuthFactorRegistry;
  readonly returnParam?: string;
  readonly web?: Pick<AuthWebOptions<IssuerEnv>, "signOut" | "returnParam" | "signoutClearsSiteData" | "brand">;
  readonly views?: AuthIssuerViews;
  readonly publicOrigin?: AuthPerRequest<IssuerEnv, string>;
  readonly onRefuse?: RefuseHook<IssuerEnv>;
}

/** The front channel mounted as a host mounts it, with `GET /test/signin` signing `options.userId`, else `fixedAda`, in on the session. @internal */
export function mountIssuer<Sessions extends AuthSessionStore = ReturnType<typeof createFakeAuthSessionStore>>(
  options: IssuerMountOptions<Sessions> = {},
) {
  const sessions = options.sessions ?? (createFakeAuthSessionStore([fixedAda]) as AuthSessionStore as Sessions);
  const services = createFakeAuthServicesResolver<IssuerEnv>({ sessions });
  const web: AuthWebOptions<IssuerEnv> = { ...createFakeAuthWebOptions(), resolveServices: services, now: undefined, ...options.web };
  const app = new Forge<IssuerEnv>(nullLogger);
  app.setShell(createPageShell({ stylesheet: "/assets/app.css" }));
  applyMiddlewareChain<IssuerEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"] },
    trustCfHeaders: true,
    rateLimits: FAKE_RATE_LIMITS,
    session: createAnonymousSession<IssuerEnv>({ ring: (bindings) => importKeyRing([bindings.SESSION_SECRET]), storage: "cookie" }),
    csrf: { ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]), subject: "session" },
    contributions: [
      fakeLimiterContribution,
      createAuthIssuerGuards<IssuerEnv>({
        routes: issuerRoutes,
        auth: { services, signinPath: web.paths.auth.signin() },
        web: { paths: web.paths, ...(options.returnParam === undefined ? {} : { returnParam: options.returnParam }) },
        enrollment: {
          factors: () => options.factors ?? createFakeFactorRegistry([]),
          enrollmentPaths: listAuthEnrollmentPaths(web.paths.auth),
          stepUpPath: web.paths.auth.verify.show(),
          settledPath: "/",
        },
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit: { binding: "LIMITER" },
        ...(options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse }),
      }),
    ],
  });
  registerAuthIssuer(app, issuerRoutes, {
    auth: web,
    stores: () => options.stores ?? createFakeIssuerStores(),
    views: options.views,
    publicOrigin: options.publicOrigin,
  });
  mapHandler(app, "GET", "/test/signin", {
    middleware: [signedInSession(sessions, options.userId ?? fixedAda.id, options.stepUpAt)],
    handler: () => new Response(null, { status: 204 }),
  });
  return { app, sessions };
}

const BINDINGS: IssuerEnv = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
};

/** The CSRF token the first form in `html` carries, or `""`. @internal */
export function tokenIn(html: string): string {
  return new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(html)?.[1] ?? "";
}

/** One browser over `app`, keeping its session cookie, sending from `client.ip` against `client.limiter` where given. @internal */
export function issuerBrowser(app: Forge<IssuerEnv>, client: { readonly ip?: string; readonly limiter?: RateLimit } = {}) {
  const bindings = { ...BINDINGS, ...(client.limiter === undefined ? {} : { LIMITER: client.limiter }) };
  let cookie = "";
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = {
      "cf-connecting-ip": client.ip ?? "203.0.113.7",
      ...(init.headers as Record<string, string> | undefined),
      ...(cookie === "" ? {} : { cookie }),
    };
    const res = await app.request(path, { ...init, headers }, bindings);
    const set = res.headers.getSetCookie().find((value) => value.startsWith("__Host-session="));
    if (set !== undefined) cookie = set.split(";")[0] ?? cookie;
    return res;
  }
  async function post(path: string, fields: Record<string, string>, origin = "http://localhost"): Promise<Response> {
    return send(path, {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  }
  async function submit(page: string): Promise<Response> {
    const html = await (await send(page)).text();
    const action = (/action="([^"]*)"/.exec(html)?.[1] ?? "").replaceAll("&amp;", "&");
    return post(action, { [CSRF_FIELD_DEFAULT]: tokenIn(html) });
  }
  async function token(): Promise<string> {
    return tokenIn(await (await send("/signout")).text());
  }
  return { get: (path: string) => send(path), post, submit, token, signIn: () => send("/test/signin") };
}
