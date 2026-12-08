import { describe, expect, it } from "bun:test";

import type { RefuseHook } from "../../../context/types";
import { AUTH_SESSION_MAX_MS } from "../../config";
import { fakeAuthServicesResolver, fakeFactorRegistry } from "../../web/web.fixture";
import { ADA, ADMIN_ROUTES, GRACE, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import { createAuthIssuerAdminGuards } from "./guards";
import type { AuthIssuerAdminGuardOptions } from "./types";

const onRefuse: RefuseHook = () => undefined;

function contributionOptions(): AuthIssuerAdminGuardOptions {
  return {
    routes: ADMIN_ROUTES,
    auth: { services: fakeAuthServicesResolver(), signinPath: "/auth/signin" },
    enrollment: {
      factors: () => fakeFactorRegistry([]),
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
  ADMIN_ROUTES.clients.list.href(),
  ADMIN_ROUTES.clients.new.href(),
  ADMIN_ROUTES.clients.show.href({ id }),
  ADMIN_ROUTES.clients.members.href({ id }),
  ADMIN_ROUTES.grants.show.href({ id: GRACE.id }),
];

const WRITES: readonly (readonly [string, Record<string, string>])[] = [
  [ADMIN_ROUTES.clients.create.href(), { name: "Tasks", slug: "tasks", redirect_uris: "https://tasks.example.test/cb", post_logout_uris: "" }],
  [ADMIN_ROUTES.clients.uris.href({ id }), { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "" }],
  [ADMIN_ROUTES.clients.rotate.href({ id }), {}],
  [ADMIN_ROUTES.clients.retire.href({ id }), {}],
  [ADMIN_ROUTES.clients.status.href({ id }), { status: "disabled" }],
  [ADMIN_ROUTES.clients.addMember.href({ id }), { email: GRACE.email, role: "member" }],
  [ADMIN_ROUTES.grants.put.href({ id: GRACE.id }), { client_id: id, role: "member" }],
  [ADMIN_ROUTES.grants.revoke.href({ id: GRACE.id }), { client_id: id }],
];

async function signedIn(userId: string, stepUpAt?: number | null) {
  const mounted = mountIssuerAdmin({ userId, stepUpAt });
  const browser = issuerAdminBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  return { ...mounted, browser };
}

describe("createAuthIssuerAdminGuards", () => {
  it("guards every route in one group with the admin stack, the origin check, the limit and the CSRF cover", () => {
    const [group, ...rest] = contribution().guards;
    expect([rest.length, group?.paths, group?.guards?.length, group?.origin, group?.rateLimit, group?.csrfCovers]).toEqual([
      0,
      [
        "/admin/clients",
        "/admin/clients/new",
        "/admin/clients/:id",
        "/admin/clients/:id/uris",
        "/admin/clients/:id/secret",
        "/admin/clients/:id/secret/retire",
        "/admin/clients/:id/status",
        "/admin/clients/:id/members",
        "/admin/users/:id/grants",
        "/admin/users/:id/grants/revoke",
      ],
      4,
      { allowedOrigins: ["https://auth.example.test"] },
      { binding: "LIMITER" },
      [
        "/admin/clients",
        "/admin/clients/new",
        "/admin/clients/id",
        "/admin/clients/id/uris",
        "/admin/clients/id/secret",
        "/admin/clients/id/secret/retire",
        "/admin/clients/id/status",
        "/admin/clients/id/members",
        "/admin/users/id/grants",
        "/admin/users/id/grants/revoke",
      ],
    ]);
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
    const { browser } = await signedIn(GRACE.id);
    const res = await browser.get(page);
    expect([res.status, await res.text()]).toEqual([403, "Forbidden"]);
  });

  it.each(WRITES)("refuses a write to %s by a non-administrator with 403, past a valid token, changing nothing", async (action, fields) => {
    const { browser, stores } = await signedIn(GRACE.id);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, await res.text(), [...stores.clientRows.values()], stores.grantRows.size]).toEqual([403, "Forbidden", [NOTES], 0]);
  });
});

describe("the admin pages, mounted — an owed enrollment", () => {
  it("sends an administrator owing an enrollment to enroll under the web options' `returnParam`, returning to the page and writing no `next`", async () => {
    const mounted = mountIssuerAdmin({ returnParam: "return", mandatory: ["totp-app"] });
    const browser = issuerAdminBrowser(mounted.app);
    await browser.signIn();
    const page = ADMIN_ROUTES.clients.show.href({ id });
    const location = new URL((await browser.get(page)).headers.get("location") ?? "", "http://localhost");
    expect([location.pathname, location.searchParams.get("return"), location.searchParams.has("next")]).toEqual(["/auth/enroll/totp", page, false]);
  });
});

describe("createAuthIssuerAdminGuards — one return parameter", () => {
  it("sends an anonymous visitor to sign in under the web options' `returnParam`, writing no `next`", async () => {
    const page = ADMIN_ROUTES.clients.list.href();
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
    const { browser } = await signedIn(ADA.id, STALE);
    expect((await browser.get(page)).status).toBe(200);
  });

  it.each(WRITES)("sends a write to %s on a stale step-up to verify with 303, changing nothing", async (action, fields) => {
    const { browser, stores } = await signedIn(ADA.id, STALE);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, res.headers.get("location"), [...stores.clientRows.values()], stores.grantRows.size]).toEqual([
      303,
      "/auth/verify",
      [NOTES],
      0,
    ]);
  });

  it("sends a write on a session that never stepped up to verify", async () => {
    const { browser } = await signedIn(ADA.id, null);
    const res = await browser.postWithToken(ADMIN_ROUTES.clients.rotate.href({ id }));
    expect([res.status, res.headers.get("location")]).toEqual([303, "/auth/verify"]);
  });
});

describe("the admin pages, mounted — the submission checks", () => {
  it("refuses a write carrying no token, changing nothing", async () => {
    const { browser, stores } = await signedIn(ADA.id);
    const res = await browser.post(ADMIN_ROUTES.clients.status.href({ id }), { status: "disabled" });
    expect([res.status, stores.clientRows.get(id)?.disabledAt]).toEqual([403, null]);
  });

  it("refuses a cross-origin write carrying a valid token, changing nothing", async () => {
    const { browser, stores } = await signedIn(ADA.id);
    const action = ADMIN_ROUTES.clients.status.href({ id });
    const token = await (await browser.get(`/test/token?for=${encodeURIComponent(action)}`)).text();
    const res = await browser.post(action, { _csrf: token, status: "disabled" }, "https://evil.example.test");
    expect([res.status, stores.clientRows.get(id)?.disabledAt]).toEqual([403, null]);
  });
});
