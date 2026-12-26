import { describe, expect, it } from "bun:test";

import { ok } from "../../../result/result";
import type { AdminUserStore } from "../../types";
import { attrOf, elementsOf } from "../../web/web.fixture";
import { buildAuthInvitationRemoval } from "../stores/invitations";
import { adminRoutes, fixedAda, fixedGrace, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import type { IssuerAdminMountOptions } from "./admin.fixture";

const PAGES = [
  { page: "/admin", current: "Overview" },
  { page: adminRoutes.sessions.href(), current: "Sessions" },
  { page: adminRoutes.activity.href(), current: "Activity" },
  { page: "/admin/users", current: "Users" },
  { page: `/admin/users/${fixedGrace.id}`, current: "Users" },
  { page: `/admin/users/${fixedGrace.id}/edit`, current: "Users" },
  { page: `/admin/users/${fixedGrace.id}/factors`, current: "Users" },
  { page: adminRoutes.grants.show.href({ id: fixedGrace.id }), current: "Users" },
  { page: adminRoutes.clients.list.href(), current: "Apps" },
  { page: adminRoutes.clients.new.href(), current: "Apps" },
  { page: adminRoutes.clients.show.href({ id: NOTES.id }), current: "Apps" },
  { page: adminRoutes.clients.members.href({ id: NOTES.id }), current: "Apps" },
];

async function signedIn(options: IssuerAdminMountOptions = {}) {
  const browser = issuerAdminBrowser(mountIssuerAdmin({ console: {}, ...options }).app);
  await browser.signIn();
  return browser;
}

const linksOf = (html: string) =>
  elementsOf(html, "a", 'data-slot="navbar-link"').map((link) => ({
    label: link.replace(/<[^>]*>/g, ""),
    href: attrOf(link, 'data-slot="navbar-link"', "href"),
    current: attrOf(link, 'data-slot="navbar-link"', "aria-current"),
  }));

describe("createAuthIssuerConsole", () => {
  it.each(PAGES)("draws $page under the bar with $current current, holding one <main> and one <h1>", async ({ page, current }) => {
    const res = await (await signedIn()).get(page);
    const html = await res.text();
    expect({
      status: res.status,
      links: linksOf(html),
      mains: html.match(/<main[\s>]/g)?.length,
      headings: html.match(/<h1[\s>]/g)?.length,
    }).toEqual({
      status: 200,
      links: [
        { label: "Overview", href: "/admin" },
        { label: "Users", href: "/admin/users" },
        { label: "Apps", href: "/admin/clients" },
        { label: "Sessions", href: "/admin/sessions" },
        { label: "Activity", href: "/admin/activity" },
      ].map((link) => ({ ...link, current: link.label === current ? "page" : "" })),
      mains: 1,
      headings: 1,
    });
  });

  it("frames the page showing a fresh client secret", async () => {
    const browser = await signedIn();
    const html = await (
      await browser.submit(adminRoutes.clients.show.href({ id: NOTES.id }), adminRoutes.clients.rotate.href({ id: NOTES.id }))
    ).text();
    expect([linksOf(html).length, html.match(/<main[\s>]/g)?.length, html.match(/<h1[\s>]/g)?.length]).toEqual([5, 1, 1]);
  });

  it("offers the administrator their account and a sign-out carrying its own token", async () => {
    const html = await (await (await signedIn()).get("/admin/users")).text();
    const signout = elementsOf(html, "form", 'action="/auth/signout"')[0] ?? "";
    expect([attrOf(html, 'data-ref="account"', "href"), attrOf(signout, 'name="_csrf"', "value") !== ""]).toEqual(["/account", true]);
  });

  it.each(PAGES)("serves the htmx fragment of $page without the bar", async ({ page }) => {
    const browser = issuerAdminBrowser(mountIssuerAdmin({ console: {} }).app);
    await browser.signIn();
    const html = await (await browser.fragment(page)).text();
    expect(linksOf(html)).toEqual([]);
  });

  it("refuses every page to a signed-in member", async () => {
    const browser = await signedIn({ userId: fixedGrace.id });
    const statuses = await Promise.all(PAGES.map(async ({ page }) => (await browser.get(page)).status));
    expect(statuses).toEqual(PAGES.map(() => 403));
  });

  it("leaves the first claim open, without the bar, to a signed-in member holding the approval", async () => {
    const res = await (await signedIn({ userId: fixedGrace.id })).get("/admin/elevate");
    expect([res.status, linksOf(await res.text())]).toEqual([200, []]);
  });

  it("draws the app pages without the bar where no console is mounted", async () => {
    const html = await (await (await signedIn({ console: undefined })).get("/admin/clients")).text();
    expect([linksOf(html), html.match(/<main[\s>]/g)]).toEqual([[], null]);
  });

  it("shows an account the apps the store reads for it, linked to the page changing them", async () => {
    const access = new Map([[fixedGrace.id, [{ app: "Notes", role: "editor", disabled: false }]]]);
    const browser = await signedIn({ console: { listAccess: async () => ok(access) } });
    const html = await (await browser.get(`/admin/users/${fixedGrace.id}/edit`)).text();
    expect([
      elementsOf(html, "li", 'data-ref="admin-user-app"').map((row) => row.replace(/<[^>]*>/g, "")),
      attrOf(html, 'data-ref="admin-user-access-manage"', "href"),
    ]).toEqual([["Notes · editor"], `/admin/users/${fixedGrace.id}/grants`]);
  });

  it("has an account's deletion delete the invitations to its address", async () => {
    const passed: unknown[] = [];
    const remove: AdminUserStore["remove"] = async ({ alongside }) => (passed.push(alongside), ok("changed"));
    const edit = `/admin/users/${fixedGrace.id}/edit`;
    await (await signedIn({ adminUsers: { remove } })).submit(edit, `/admin/users/${fixedGrace.id}/remove`);
    expect(passed).toEqual([buildAuthInvitationRemoval]);
  });

  it.each(["revoke", "revoke-all"])("refuses a `sessions/%s` post carrying no token", async (write) => {
    const res = await (await signedIn()).post(`/admin/users/${fixedGrace.id}/sessions/${write}`, { session: fixedAda.id });
    expect(res.status).toBe(403);
  });
});
