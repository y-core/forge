import { describe, expect, it } from "bun:test";

import { get, post, route } from "@remix-run/fetch-router/routes";

import type { Refusal, RefuseHook } from "../../../context/types";
import { err } from "../../../result/result";
import { AUTH_SESSION_MAX_MS } from "../../config";
import { AuthStoreError } from "../../errors";
import { createAuthGuardMiddleware } from "../../web/guards";
import { AUTH_ROUTE_GROUPS } from "../../web/routes";
import type { AuthRouteGroup } from "../../web/types";
import { createFakeAuthServicesResolver, createFakeFactorRegistry } from "../../web/web.fixture";
import {
  fixedAda,
  adminRoutes,
  fixedGrace,
  ISSUER_ADMIN_BINDINGS,
  ISSUER_ADMIN_ORIGIN,
  issuerAdminBrowser,
  mountIssuerAdmin,
  NOTES,
} from "./admin.fixture";
import type { IssuerAdminMountOptions } from "./admin.fixture";
import { createAuthIssuerAdminGuards } from "./guards";
import type { AuthIssuerAdminGuardOptions } from "./types";

const onRefuse: RefuseHook = () => undefined;

function contributionOptions(): AuthIssuerAdminGuardOptions {
  return {
    routes: adminRoutes,
    auth: { services: createFakeAuthServicesResolver(), signinPath: "/auth/signin" },
    enrollment: {
      factors: () => createFakeFactorRegistry([]),
      enrollmentPaths: { kinds: { passkey: "/auth/enroll/passkey" } },
      stepUpPath: "/auth/verify",
      settledPath: "/",
    },
    web: {},
    origin: { allowedOrigins: ["https://auth.example.test"] },
    rateLimit: { binding: "LIMITER" },
  };
}

function contribution(withRefuse = false) {
  return createAuthIssuerAdminGuards({ ...contributionOptions(), ...(withRefuse ? { onRefuse } : {}) });
}

const id = NOTES.id;

const PAGES = [
  adminRoutes.overview.href(),
  adminRoutes.sessions.href(),
  adminRoutes.activity.href(),
  adminRoutes.clients.list.href(),
  adminRoutes.clients.new.href(),
  adminRoutes.clients.show.href({ id }),
  adminRoutes.clients.members.href({ id }),
  adminRoutes.grants.show.href({ id: fixedGrace.id }),
];

const WRITES: readonly (readonly [string, Record<string, string>])[] = [
  [
    adminRoutes.clients.create.href(),
    {
      name: "Tasks",
      slug: "tasks",
      redirect_uris: "https://tasks.example.test/cb",
      post_logout_uris: "",
      access_policy: "invite",
      default_role: "",
    },
  ],
  [adminRoutes.clients.uris.href({ id }), { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "" }],
  [adminRoutes.clients.rotate.href({ id }), {}],
  [adminRoutes.clients.retire.href({ id }), {}],
  [adminRoutes.clients.status.href({ id }), { status: "disabled" }],
  [adminRoutes.clients.access.href({ id }), { access_policy: "open", default_role: "member" }],
  [adminRoutes.clients.roles.href({ id }), { roles: "member" }],
  [adminRoutes.clients.addMember.href({ id }), { email: fixedGrace.email, role: "member" }],
  [adminRoutes.clients.cancelInvitation.href({ id }), { invitation_id: id }],
  [adminRoutes.grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "member" }],
  [adminRoutes.grants.revoke.href({ id: fixedGrace.id }), { client_id: id }],
];

async function signedInWith(options: IssuerAdminMountOptions) {
  const mounted = mountIssuerAdmin(options);
  const browser = issuerAdminBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  return { ...mounted, browser };
}

function signedIn(userId: string, stepUpAt?: number | null) {
  return signedInWith({ userId, stepUpAt });
}

describe("createAuthIssuerAdminGuards — the CSRF cover of a route with an optional segment or a wildcard", () => {
  it("covers each form of the route, parameters kept, as the embedded guards do", () => {
    const routes = route("/admin", { clients: { list: get("/clients(/page/:page)"), files: post("/files/*path") } });
    const [group] = createAuthIssuerAdminGuards({ ...contributionOptions(), routes: routes as never }).guards;
    expect(group?.csrfCovers).toEqual(["/admin/clients/page/:page", "/admin/clients", "/admin/files/*path"]);
  });
});

describe("createAuthIssuerAdminGuards", () => {
  it("guards every route in one group with the admin stack, the origin check, the limit and the CSRF cover", () => {
    const [group, ...rest] = contribution().guards;
    expect([rest.length, group?.paths, group?.guards?.length, group?.origin, group?.rateLimit, group?.csrfCovers]).toEqual([
      0,
      [
        "/admin",
        "/admin/sessions",
        "/admin/activity",
        "/admin/clients",
        "/admin/clients/new",
        "/admin/clients/:id",
        "/admin/clients/:id/uris",
        "/admin/clients/:id/secret",
        "/admin/clients/:id/secret/retire",
        "/admin/clients/:id/status",
        "/admin/clients/:id/access",
        "/admin/clients/:id/roles",
        "/admin/clients/:id/members",
        "/admin/clients/:id/invitations/cancel",
        "/admin/users/:id/grants",
        "/admin/users/:id/grants/revoke",
      ],
      4,
      { allowedOrigins: ["https://auth.example.test"] },
      { binding: "LIMITER" },
      [
        "/admin",
        "/admin/sessions",
        "/admin/activity",
        "/admin/clients",
        "/admin/clients/new",
        "/admin/clients/:id",
        "/admin/clients/:id/uris",
        "/admin/clients/:id/secret",
        "/admin/clients/:id/secret/retire",
        "/admin/clients/:id/status",
        "/admin/clients/:id/access",
        "/admin/clients/:id/roles",
        "/admin/clients/:id/members",
        "/admin/clients/:id/invitations/cancel",
        "/admin/users/:id/grants",
        "/admin/users/:id/grants/revoke",
      ],
    ]);
  });

  it("takes its stack from the `admin.users` group of `AUTH_ROUTE_GROUPS`, so a change to that group reaches the admin pages", () => {
    const table = AUTH_ROUTE_GROUPS as AuthRouteGroup[];
    const index = table.findIndex((group) => group.path.join(".") === "admin.users");
    const entry = table[index] as AuthRouteGroup;
    const changed: AuthRouteGroup = { ...entry, guards: [...entry.guards].reverse() };
    table[index] = changed;
    try {
      const built = contribution().guards[0]?.guards?.map(String);
      expect(built).toEqual(changed.guards.map((name) => String(createAuthGuardMiddleware(name, contributionOptions(), changed))));
    } finally {
      table[index] = entry;
    }
  });

  it("holds the session cookie to the services' absolute lifetime", () => {
    expect(contribution().sessionMaxAgeAtLeastMs).toBe(AUTH_SESSION_MAX_MS);
  });

  it("hands the refusal hook to the group, and none where none was passed", () => {
    expect([contribution(true).guards[0]?.onRefuse, contribution().guards[0]?.onRefuse]).toEqual([onRefuse, undefined]);
  });
});

describe("the admin pages, mounted — who is refused", () => {
  it.each(PAGES)("sends an anonymous visitor to sign in from %s, returning to it", async (page) => {
    const res = await issuerAdminBrowser(mountIssuerAdmin().app).get(page);
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect([res.status, location.pathname, location.searchParams.get("next")]).toEqual([302, "/auth/signin", page]);
  });

  it.each(PAGES)("refuses %s to a signed-in account that is not an administrator with 403", async (page) => {
    const { browser } = await signedIn(fixedGrace.id);
    const res = await browser.get(page);
    expect([res.status, await res.text()]).toEqual([403, "Forbidden"]);
  });

  it.each(WRITES)("refuses a write to %s by a non-administrator with 403, past a valid token, changing nothing", async (action, fields) => {
    const { browser, stores } = await signedIn(fixedGrace.id);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, await res.text(), [...stores.clientRows.values()], stores.grantRows.size]).toEqual([403, "Forbidden", [NOTES], 0]);
  });
});

describe("the admin pages, mounted — an administrator whose session store cannot be read", () => {
  async function pageDuringOutage(options: Pick<IssuerAdminMountOptions, "onRefuse"> = {}) {
    const unreadable = async () => err(new AuthStoreError("unavailable", "sessions.resolve"));
    const { browser } = await signedInWith({ ...options, sessions: { resolve: unreadable } });
    return browser.get(adminRoutes.clients.list.href());
  }

  it("is answered through the guards' `onRefuse`, handed the auth refusal", async () => {
    const refusals: Refusal[] = [];
    const outagePage: RefuseHook = (c, refusal) => {
      refusals.push(refusal);
      return new Response(`outage page for ${c.url.pathname}`, { status: refusal.status, headers: { "content-type": "text/html" } });
    };
    const res = await pageDuringOutage({ onRefuse: outagePage });
    expect([res.status, res.headers.get("content-type"), await res.text(), refusals]).toEqual([
      503,
      "text/html",
      "outage page for /admin/clients",
      [{ guard: "auth", status: 503, reason: "unavailable" }],
    ]);
  });

  it("is answered a plain-text 503 with no redirect when no hook was passed", async () => {
    const res = await pageDuringOutage();
    expect([res.status, res.headers.get("location"), await res.text()]).toEqual([503, null, "Service Unavailable"]);
  });
});

describe("the admin pages, mounted — an owed enrollment", () => {
  it("sends an administrator owing an enrollment to enroll under the web options' `returnParam`, returning to the page and writing no `next`", async () => {
    const mounted = mountIssuerAdmin({ returnParam: "return", mandatory: ["totp-app"] });
    const browser = issuerAdminBrowser(mounted.app);
    await browser.signIn();
    const page = adminRoutes.clients.show.href({ id });
    const location = new URL((await browser.get(page)).headers.get("location") ?? "", "http://localhost");
    expect([location.pathname, location.searchParams.get("return"), location.searchParams.has("next")]).toEqual(["/auth/enroll/totp", page, false]);
  });
});

describe("createAuthIssuerAdminGuards — one return parameter", () => {
  it("sends an anonymous visitor to sign in under the web options' `returnParam`, writing no `next`", async () => {
    const page = adminRoutes.clients.list.href();
    const res = await issuerAdminBrowser(mountIssuerAdmin({ returnParam: "back" }).app).get(page);
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect([res.status, location.pathname, location.searchParams.get("back"), location.searchParams.has("next")]).toEqual([
      302,
      "/auth/signin",
      page,
      false,
    ]);
  });

  it("refuses a return parameter on `auth` or `enrollment`, and options without `web`, at bun check", () => {
    const { auth, enrollment, web: _web, ...rest } = contributionOptions();
    // @ts-expect-error — the return parameter is the web options' alone
    const onAuth = (): AuthIssuerAdminGuardOptions => ({ ...rest, web: {}, enrollment, auth: { ...auth, returnParam: "back" } });
    // @ts-expect-error — the return parameter is the web options' alone
    const onEnrollment = (): AuthIssuerAdminGuardOptions => ({ ...rest, web: {}, auth, enrollment: { ...enrollment, returnParam: "back" } });
    // @ts-expect-error — `web` is required, so the guards cannot fall back to `next` apart from the pages
    const missing = (): AuthIssuerAdminGuardOptions => ({ ...rest, auth, enrollment });
    const declared = (): AuthIssuerAdminGuardOptions => ({ ...rest, auth, enrollment, web: { returnParam: "back" } });
    void [onAuth, onEnrollment, missing, declared];
  });
});

describe("the admin pages, mounted — the fresh step-up", () => {
  const STALE = Date.now() - 16 * 60_000;

  it.each(PAGES)("serves %s on a step-up past the fresh window, since reading is not the action", async (page) => {
    const { browser } = await signedIn(fixedAda.id, STALE);
    expect((await browser.get(page)).status).toBe(200);
  });

  it.each(WRITES)("sends a write to %s on a stale step-up to verify with 303, changing nothing", async (action, fields) => {
    const { browser, stores } = await signedIn(fixedAda.id, STALE);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, res.headers.get("location"), [...stores.clientRows.values()], stores.grantRows.size]).toEqual([
      303,
      "/auth/verify",
      [NOTES],
      0,
    ]);
  });

  it("sends a write on a session that never stepped up to verify", async () => {
    const { browser } = await signedIn(fixedAda.id, null);
    const res = await browser.postWithToken(adminRoutes.clients.rotate.href({ id }));
    expect([res.status, res.headers.get("location")]).toEqual([303, "/auth/verify"]);
  });
});

describe("the admin pages, mounted — the form Content-Type every write requires", () => {
  const NON_FORM: readonly (readonly [string, Record<string, string>])[] = [
    ["a JSON body", { "content-type": "application/json" }],
    ["a text/plain body", { "content-type": "text/plain" }],
    ["no Content-Type", {}],
  ];

  it.each(NON_FORM)("answers 415 to %s on every write, before origin or CSRF reads it, changing nothing", async (_kind, typed) => {
    const { app, stores } = await signedIn(fixedAda.id);
    const answers = await Promise.all(
      WRITES.map(async ([action]) => {
        const res = await app.request(
          action,
          { method: "POST", headers: { ...typed, origin: ISSUER_ADMIN_ORIGIN }, body: "x" },
          ISSUER_ADMIN_BINDINGS,
        );
        return [action, res.status, await res.text()];
      }),
    );
    expect([answers, [...stores.clientRows.values()], stores.grantRows.size]).toEqual([
      WRITES.map(([action]) => [action, 415, "Unsupported Media Type"]),
      [NOTES],
      0,
    ]);
  });

  it("accepts the urlencoded write the page submits", async () => {
    const { browser, stores } = await signedIn(fixedAda.id);
    const res = await browser.postWithToken(adminRoutes.clients.status.href({ id }), { status: "disabled" });
    expect([res.status, typeof stores.clientRows.get(id)?.disabledAt]).toEqual([303, "number"]);
  });
});

describe("the admin pages, mounted — the submission checks", () => {
  it("refuses a write carrying no token, changing nothing", async () => {
    const { browser, stores } = await signedIn(fixedAda.id);
    const res = await browser.post(adminRoutes.clients.status.href({ id }), { status: "disabled" });
    expect([res.status, stores.clientRows.get(id)?.disabledAt]).toEqual([403, null]);
  });

  it("refuses an access write carrying the status form's token, the app's access unchanged", async () => {
    const { browser, stores } = await signedIn(fixedAda.id);
    const token = await (await browser.get(`/test/token?for=${encodeURIComponent(adminRoutes.clients.status.href({ id }))}`)).text();
    const res = await browser.post(adminRoutes.clients.access.href({ id }), { _csrf: token, access_policy: "open", default_role: "member" });
    expect([res.status, await res.text(), stores.clientRows.get(id)?.access]).toEqual([403, "Forbidden", { policy: "invite" }]);
  });

  it("refuses a cross-origin write carrying a valid token, changing nothing", async () => {
    const { browser, stores } = await signedIn(fixedAda.id);
    const action = adminRoutes.clients.status.href({ id });
    const token = await (await browser.get(`/test/token?for=${encodeURIComponent(action)}`)).text();
    const res = await browser.post(action, { _csrf: token, status: "disabled" }, "https://evil.example.test");
    expect([res.status, stores.clientRows.get(id)?.disabledAt]).toEqual([403, null]);
  });
});
