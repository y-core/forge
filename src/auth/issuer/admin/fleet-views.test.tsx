/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createAuthPaths } from "../../web/paths";
import { defineAdminRoutes } from "../../web/routes";
import { attrOf, createFakeAuthIcon, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf } from "../../web/web.fixture";
import type { AuthIssuerOverview } from "../types";
import { adminRoutes, NOTES } from "./admin.fixture";
import { AuthIssuerActivityView, AuthIssuerOverviewView, AuthIssuerSessionsView } from "./fleet-views";
import { summarizeIssuerClient } from "./request";
import type { AuthIssuerActivityEntry } from "./types";

const shared = { paths: createAuthPaths(defineAdminRoutes("/admin")), routes: adminRoutes, icon: createFakeAuthIcon() };

const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const linksOf = (html: string, ref: string) =>
  elementsOf(html, "a", `data-ref="${ref}"`).map((link) => [
    words(link),
    attrOf(link, `data-ref="${ref}"`, "href"),
    attrOf(link, `data-ref="${ref}"`, "aria-current"),
  ]);

const ENTRY: AuthIssuerActivityEntry = {
  id: "e1",
  at: 1735689600000,
  action: "client-updated",
  factorKind: null,
  app: { id: NOTES.id, name: HOSTILE_TEXT },
  account: null,
  admin: { id: "u1", email: "ada@example.com" },
};

describe("AuthIssuerOverviewView", () => {
  const QUIET: AuthIssuerOverview = { users: 2, admins: 2, apps: 1, liveSessions: 1, pendingInvitations: 0, lockedUsers: 0, flaggedApps: [] };
  const app = { id: NOTES.id, name: "Notes", disabled: false, previousSecretLive: false };

  const attentionOf = (html: string) =>
    elementsOf(html, "li", 'data-ref="issuer-attention"').map((item) => [words(item), attrOf(item, 'data-slot="link"', "href")]);

  it("labels its five counts", async () => {
    const html = await render(<AuthIssuerOverviewView filtersUsers overview={QUIET} latest={[]} {...shared} />);
    expect(elementsOf(html, "span", 'data-slot="stat-label"').map(words)).toEqual([
      "Users",
      "Administrators",
      "Apps",
      "Live sessions",
      "Pending invitations",
    ]);
  });

  it("says so where nothing needs attention and no administrator has acted", async () => {
    const html = await render(<AuthIssuerOverviewView filtersUsers overview={QUIET} latest={[]} {...shared} />);
    expect([
      attentionOf(html),
      tagOf(html, 'data-ref="issuer-attention-none"') !== "",
      tagOf(html, 'data-ref="issuer-latest-none"') !== "",
    ]).toEqual([[], true, true]);
  });

  it.each([
    {
      name: "one locked account",
      change: { lockedUsers: 1 },
      item: ["1 account is locked after too many wrong codes. Locked accounts", "/admin/users?filter=locked"],
    },
    {
      name: "several locked accounts",
      change: { lockedUsers: 3 },
      item: ["3 accounts are locked after too many wrong codes. Locked accounts", "/admin/users?filter=locked"],
    },
    {
      name: "a single administrator",
      change: { admins: 1 },
      item: [
        "Only one administrator can sign in. If they lose access, no one can manage this service. Choose another administrator",
        "/admin/users",
      ],
    },
    {
      name: "a previous secret that still works",
      change: { flaggedApps: [{ ...app, previousSecretLive: true }] },
      item: ["The previous secret of Notes still works. Retire it once unused. Manage Notes", `/admin/clients/${NOTES.id}`],
    },
    {
      name: "a disabled app",
      change: { flaggedApps: [{ ...app, disabled: true }] },
      item: ["Notes is disabled, so no one can sign in to it. Manage Notes", `/admin/clients/${NOTES.id}`],
    },
  ])("names $name and links to where it is settled", async ({ change, item }) => {
    const html = await render(<AuthIssuerOverviewView filtersUsers overview={{ ...QUIET, ...change }} latest={[ENTRY]} {...shared} />);
    expect([attentionOf(html), tagOf(html, 'data-ref="issuer-attention-none"')]).toEqual([[item], ""]);
  });

  it("holds links only, no form", async () => {
    const html = await render(<AuthIssuerOverviewView filtersUsers overview={{ ...QUIET, lockedUsers: 1 }} latest={[ENTRY]} {...shared} />);
    expect([html.match(/<(?:form|button)[\s>]/g), attrOf(html, 'data-ref="issuer-activity-all"', "href")]).toEqual([
      null,
      "/admin/activity?by=admin",
    ]);
  });
});

describe("AuthIssuerSessionsView", () => {
  const view = (app: typeof NOTES | null, apps = [NOTES]) =>
    render(
      <AuthIssuerSessionsView
        rows={[]}
        apps={apps.map(summarizeIssuerClient)}
        app={app === null ? null : summarizeIssuerClient(app)}
        nextCursor={null}
        ownSessionsPath='/account/sessions'
        {...shared}
      />,
    );

  it("offers every app as a filter with the chosen one current, and says when no one is signed in to it", async () => {
    const html = await view(NOTES);
    expect([linksOf(html, "issuer-session-filter"), elementsOf(html, "h2", 'data-slot="empty-state-title"').map(words)]).toEqual([
      [
        ["All apps", "/admin/sessions", ""],
        ["Notes", `/admin/sessions?app=${NOTES.id}`, "page"],
      ],
      ["No one is signed in to Notes"],
    ]);
  });

  it("offers no filter before any app is registered", async () => {
    expect(linksOf(await view(null, []), "issuer-session-filter")).toEqual([]);
  });
});

describe("AuthIssuerActivityView", () => {
  it("links the logs keeping the filter, and the filter keeping the log", async () => {
    const html = await render(<AuthIssuerActivityView log='apps' byAdmin entries={[]} nextCursor={null} {...shared} />);
    expect([linksOf(html, "issuer-activity-log"), linksOf(html, "issuer-activity-by")]).toEqual([
      [
        ["Accounts", "/admin/activity?log=accounts&amp;by=admin", ""],
        ["Apps", "/admin/activity?log=apps&amp;by=admin", "page"],
        ["Deletions", "/admin/activity?log=deletions&amp;by=admin", ""],
      ],
      [
        ["Anyone", "/admin/activity?log=apps", ""],
        ["Administrators only", "/admin/activity?log=apps&amp;by=admin", "page"],
      ],
    ]);
  });

  it("escapes an app's name and shows the moment to the minute", async () => {
    const html = await render(<AuthIssuerActivityView log='apps' byAdmin={false} entries={[ENTRY]} nextCursor={null} {...shared} />);
    expect([
      elementsOf(html, "td", 'data-ref="issuer-activity-app"').map(words),
      elementsOf(html, "time", 'data-ref="issuer-activity-at"').map(words),
    ]).toEqual([[HOSTILE_TEXT_ESCAPED], ["2025-01-01 00:00 UTC"]]);
  });
});
