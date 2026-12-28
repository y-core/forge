import { describe, expect, it } from "bun:test";

import { err, ok } from "../../../result/result";
import { AuthStoreError } from "../../errors";
import type { AuthSecurityEvent, AuthSecurityEventStore } from "../../types";
import { attrOf, createFakeAuthSessionStore, createFakeSecurityEventStore, elementsOf } from "../../web/web.fixture";
import type { AuthClientEvent, AuthIssuerConsoleStore, AuthIssuerSession, AuthUserDeletion, AuthUserDeletionPage } from "../types";
import {
  adminRoutes,
  createFakeIssuerAdminStores,
  createFakeIssuerConsoleStore,
  fixedAda,
  fixedGrace,
  issuerAdminBrowser,
  mountIssuerAdmin,
  NOTES,
} from "./admin.fixture";
import type { IssuerAdminMountOptions } from "./admin.fixture";

const GONE = "01920000-0000-7000-8000-0000000000ff";
const failRead = async () => err(new AuthStoreError("unavailable", "test"));
const idOf = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const refsOf = (html: string, tag: string, ref: string) => elementsOf(html, tag, `data-ref="${ref}"`).map(textOf);

const accountEvent = (n: number, overrides: Partial<AuthSecurityEvent> = {}): AuthSecurityEvent => ({
  id: idOf(n),
  userId: fixedGrace.id,
  type: "account-deactivated",
  factorKind: null,
  sessionId: null,
  adminId: fixedAda.id,
  at: n,
  ...overrides,
});

const appEvent = (n: number, overrides: Partial<AuthClientEvent> = {}): AuthClientEvent => ({
  id: idOf(n),
  clientId: NOTES.id,
  userId: null,
  adminId: fixedAda.id,
  action: "client-updated",
  at: n,
  ...overrides,
});

interface Deployment {
  readonly console?: Partial<AuthIssuerConsoleStore> | undefined;
  readonly appEvents?: readonly AuthClientEvent[] | undefined;
  readonly deletions?: ((page: AuthUserDeletionPage) => readonly AuthUserDeletion[]) | undefined;
  readonly stores?: Partial<ReturnType<typeof createFakeIssuerAdminStores>> | undefined;
  readonly mount?: IssuerAdminMountOptions | undefined;
}

async function signedIn({ console, appEvents = [], deletions, stores, mount }: Deployment = {}) {
  const { app } = mountIssuerAdmin({
    stores: {
      ...createFakeIssuerAdminStores([NOTES], [], null, appEvents),
      console: createFakeIssuerConsoleStore(console),
      ...(deletions === undefined ? {} : { tombstones: { list: async (page = {}) => ok(deletions(page)) } }),
      ...stores,
    },
    ...mount,
  });
  const browser = issuerAdminBrowser(app);
  await browser.signIn();
  return browser;
}

describe("the overview", () => {
  const overview = { users: 41, admins: 3, apps: 2, liveSessions: 17, pendingInvitations: 5, lockedUsers: 0, flaggedApps: [] };

  it("shows each count beside the page it leads to", async () => {
    const browser = await signedIn({ console: { readOverview: async () => ok(overview) } });
    const html = await (await browser.get("/admin")).text();
    expect(["users", "admins", "apps", "sessions", "invitations"].map((name) => refsOf(html, "span", `issuer-count-${name}`))).toEqual([
      ["41"],
      ["3"],
      ["2"],
      ["17"],
      ["5"],
    ]);
  });

  it("shows more live sessions than the count goes to as the cap and a plus, and every other count in full", async () => {
    const browser = await signedIn({ console: { readOverview: async () => ok({ ...overview, users: 1001, liveSessions: 1001 }) } });
    const html = await (await browser.get("/admin")).text();
    expect(["users", "sessions"].map((name) => refsOf(html, "span", `issuer-count-${name}`))).toEqual([["1001"], ["1000+"]]);
  });

  it("merges the latest administrator actions on accounts and apps with their deletions, newest first, leaving out what no administrator did", async () => {
    const browser = await signedIn({
      appEvents: [appEvent(2), appEvent(5, { adminId: null })],
      deletions: ({ byAdmin }) => (byAdmin ? [{ seq: 1, userId: GONE, deletedAt: 6, adminId: fixedAda.id }] : []),
      mount: { events: createFakeSecurityEventStore([accountEvent(4, { type: "signed-in", adminId: null }), accountEvent(3), accountEvent(1)]) },
    });
    const html = await (await browser.get("/admin")).text();
    expect(refsOf(html, "td", "issuer-activity-action")).toEqual([
      "Account deleted",
      "Account deactivated",
      "Return addresses changed",
      "Account deactivated",
    ]);
  });

  it.each([
    {
      mounted: "with the console",
      console: {},
      listed: {
        locked: { search: "?filter=locked", asked: ["locked"], text: "Locked accounts" },
        admins: { search: "?filter=admins", asked: ["admins"], text: "See administrators" },
      },
    },
    {
      mounted: "without it",
      console: undefined,
      listed: { locked: { search: "", asked: [undefined], text: "See users" }, admins: { search: "", asked: [undefined], text: "See users" } },
    },
  ])("leads to a narrowed user listing only where the listing narrows, $mounted", async ({ console, listed }) => {
    const asked: unknown[] = [];
    const browser = await signedIn({
      console: { readOverview: async () => ok({ ...overview, lockedUsers: 1 }) },
      mount: { console, userPages: true, adminUsers: { list: async (page = {}) => (asked.push(page.filter), ok([fixedAda])) } },
    });
    const html = await (await browser.get("/admin")).text();
    const follow = async (link: string, selector: string) => {
      asked.length = 0;
      const href = attrOf(link, selector, "href");
      expect((await browser.get(href)).status).toBe(200);
      return { search: new URL(href, "https://auth.test").search, asked: [...asked], text: textOf(elementsOf(link, "a", selector)[0] ?? "") };
    };
    const attention = elementsOf(html, "li", 'data-ref="issuer-attention"')[0] ?? "";
    expect({ locked: await follow(attention, 'data-slot="link"'), admins: await follow(html, 'data-ref="issuer-count-admins-link"') }).toEqual(
      listed,
    );
  });

  it.each<{ read: string; deployment: Deployment }>([
    { read: "the counts", deployment: { console: { readOverview: failRead } } },
    { read: "the account events", deployment: { mount: { events: { ...createFakeSecurityEventStore([]), list: failRead } } } },
    { read: "the app events", deployment: { stores: { events: { list: failRead, listByClient: failRead } } } },
    { read: "the deletions", deployment: { stores: { tombstones: { list: failRead } } } },
    { read: "the names", deployment: { appEvents: [appEvent(1)], mount: { adminUsers: { findByIds: failRead } } } },
  ])("answers 503 when $read cannot be read", async ({ deployment }) => {
    expect((await (await signedIn(deployment)).get("/admin")).status).toBe(503);
  });
});

describe("the sessions page", () => {
  const session = (n: number, userId: string, overrides: Partial<AuthIssuerSession> = {}): AuthIssuerSession => ({
    id: idOf(n),
    userId,
    email: userId === fixedAda.id ? fixedAda.email : fixedGrace.email,
    device: null,
    lastSeenAt: n,
    ...overrides,
  });
  const page = adminRoutes.sessions.href();

  it("lists each session with its user, device and apps, and offers no form on the administrator's own", async () => {
    const rows = [session(3, fixedGrace.id, { device: "Firefox on Linux" }), session(2, fixedAda.id), session(1, fixedGrace.id)];
    const browser = await signedIn({
      console: { listSessions: async () => ok(rows), listSessionApps: async () => ok(new Map([[idOf(3), ["Books", "Notes"]]])) },
    });
    const html = await (await browser.get(page)).text();
    expect({
      users: refsOf(html, "a", "issuer-session-user"),
      devices: refsOf(html, "td", "issuer-session-device"),
      apps: refsOf(html, "td", "issuer-session-apps"),
      ends: elementsOf(html, "form", `action="/admin/users/${fixedGrace.id}/sessions/revoke"`).map((form) =>
        attrOf(form, 'name="session"', "value"),
      ),
      own: elementsOf(html, "a", 'data-ref="issuer-session-own"').map((link) => attrOf(link, 'data-ref="issuer-session-own"', "href")),
      ownForms: elementsOf(html, "form", `action="/admin/users/${fixedAda.id}/sessions/revoke"`),
    }).toEqual({
      users: [fixedGrace.email, fixedAda.email, fixedGrace.email],
      devices: ["Firefox on Linux", "Unknown device", "Unknown device"],
      apps: ["Books, Notes", "None", "None"],
      ends: [idOf(3), idOf(1)],
      own: ["/account/sessions"],
      ownForms: [],
    });
  });

  it("ends a session through the account page's own route, with the token its form carries", async () => {
    const sessions = createFakeAuthSessionStore([fixedAda, fixedGrace]);
    const asked: unknown[] = [];
    const browser = await signedIn({
      console: { listSessions: async () => ok([session(1, fixedGrace.id)]) },
      mount: {
        sessions,
        console: {},
        adminUsers: { revokeSessions: async ({ id, sessionId, adminId }) => (asked.push([id, sessionId, adminId]), ok("changed")) },
      },
    });
    const res = await browser.submit(page, `/admin/users/${fixedGrace.id}/sessions/revoke`, { session: idOf(1) });
    expect([res.status, asked]).toEqual([303, [[fixedGrace.id, idOf(1), fixedAda.id]]]);
  });

  it("narrows to one app and pages within it, reading the sessions and their apps once each", async () => {
    const asked: unknown[] = [];
    const full = Array.from({ length: 25 }, (_, index) => session(100 - index, fixedGrace.id));
    const browser = await signedIn({
      console: {
        listSessions: async (_at, narrowed) => (asked.push(narrowed), ok(full)),
        listSessionApps: async (ids) => (asked.push(ids.length), ok(new Map())),
      },
    });
    const html = await (await browser.get(`${page}?app=${NOTES.id}&after=${idOf(200)}`)).text();
    expect({ asked, next: attrOf(html, 'data-ref="issuer-session-next"', "href") }).toEqual({
      asked: [{ limit: 25, after: idOf(200), clientId: NOTES.id }, 25],
      next: `${page}?app=${NOTES.id}&amp;after=${idOf(76)}`,
    });
  });

  it.each(["after=x", "app=x", `app=${GONE}`])("sends a crafted `?%s` back to the whole listing", async (query) => {
    const res = await (await signedIn()).get(`${page}?${query}`);
    expect([res.status, res.headers.get("location")]).toEqual([302, page]);
  });

  it.each<{ read: string; deployment: Deployment }>([
    { read: "the apps", deployment: { stores: { clients: createFakeIssuerAdminStores([], [], "clients").clients } } },
    { read: "the sessions", deployment: { console: { listSessions: failRead } } },
    { read: "the apps under them", deployment: { console: { listSessionApps: failRead } } },
  ])("answers 503 when $read cannot be read", async ({ deployment }) => {
    expect((await (await signedIn(deployment)).get(page)).status).toBe(503);
  });
});

describe("the activity page", () => {
  const page = adminRoutes.activity.href();
  const rowsOf = (html: string) =>
    elementsOf(html, "tr", 'data-ref="issuer-activity-row"').map((row) =>
      ["action", "app", "account", "admin"].flatMap((name) => refsOf(row, "td", `issuer-activity-${name}`)),
    );

  it("lists account events with who they are about and who acted, naming an administrator who is gone by id", async () => {
    const events = createFakeSecurityEventStore([
      accountEvent(3),
      accountEvent(2, { adminId: GONE }),
      accountEvent(1, { type: "signed-in", factorKind: "passkey", adminId: null }),
    ]);
    const html = await (await (await signedIn({ mount: { events } })).get(page)).text();
    expect(rowsOf(html)).toEqual([
      ["Account deactivated", fixedGrace.email, fixedAda.email],
      ["Account deactivated", fixedGrace.email, `Removed administrator ${GONE}`],
      ["Signed in · Passkey", fixedGrace.email, "None"],
    ]);
  });

  it("lists app events with the app, and an account that is gone by id", async () => {
    const appEvents = [appEvent(2), appEvent(1, { action: "grant-added", userId: GONE, adminId: null })];
    const html = await (await (await signedIn({ appEvents })).get(`${page}?log=apps`)).text();
    expect(rowsOf(html)).toEqual([
      ["Return addresses changed", "Notes", "None", fixedAda.email],
      ["Access granted", "Notes", `Removed account ${GONE}`, "None"],
    ]);
  });

  it("lists deletions by user id, with the administrator or none", async () => {
    const deletions = () => [
      { seq: 2, userId: GONE, deletedAt: 2, adminId: fixedAda.id },
      { seq: 1, userId: GONE, deletedAt: 1, adminId: null },
    ];
    const html = await (await (await signedIn({ deletions })).get(`${page}?log=deletions`)).text();
    expect(rowsOf(html)).toEqual([
      ["Account deleted", `Removed account ${GONE}`, fixedAda.email],
      ["Account deleted", `Removed account ${GONE}`, "None"],
    ]);
  });

  it.each(["accounts", "apps", "deletions"])("shows no table in the %s log while it is empty", async (log) => {
    const res = await (await signedIn()).get(`${page}?log=${log}&by=admin`);
    expect([res.status, elementsOf(await res.text(), "table", 'aria-label="Activity"')]).toEqual([200, []]);
  });

  it("pages each log on its own cursor, keeping the administrators' filter", async () => {
    const asked: unknown[] = [];
    const recording = (events: readonly AuthSecurityEvent[]): AuthSecurityEventStore => ({
      ...createFakeSecurityEventStore([]),
      list: async (asking) => (asked.push(asking), ok(events)),
    });
    const full = Array.from({ length: 25 }, (_, index) => index);
    const browser = await signedIn({
      appEvents: full.map((index) => appEvent(50 - index)),
      deletions: (asking) => (asked.push(asking), full.map((index) => ({ seq: 50 - index, userId: GONE, deletedAt: 1, adminId: fixedAda.id }))),
      mount: { events: recording(full.map((index) => accountEvent(50 - index))) },
    });
    const nextOf = async (path: string) => attrOf(await (await browser.get(path)).text(), 'data-ref="issuer-activity-next"', "href");
    expect([
      await nextOf(`${page}?by=admin&after=${idOf(90)}`),
      await nextOf(`${page}?log=apps&after=${idOf(90)}`),
      await nextOf(`${page}?log=deletions&by=admin&after=90`),
      asked,
    ]).toEqual([
      `${page}?log=accounts&amp;by=admin&amp;after=${idOf(26)}`,
      `${page}?log=apps&amp;after=${idOf(26)}`,
      `${page}?log=deletions&amp;by=admin&amp;after=26`,
      [
        { limit: 25, byAdmin: true, after: idOf(90) },
        { limit: 25, byAdmin: true, after: 90 },
      ],
    ]);
  });

  it.each(["log=x", "by=x", "after=5", "log=deletions&after=x", `log=deletions&after=${idOf(1)}`])(
    "sends a crafted `?%s` back to the first page",
    async (query) => {
      const res = await (await signedIn()).get(`${page}?${query}`);
      expect([res.status, res.headers.get("location")]).toEqual([302, page]);
    },
  );

  it.each<{ log: string; deployment: Deployment }>([
    { log: "accounts", deployment: { mount: { events: { ...createFakeSecurityEventStore([]), list: failRead } } } },
    { log: "apps", deployment: { stores: { events: { list: failRead, listByClient: failRead } } } },
    { log: "deletions", deployment: { stores: { tombstones: { list: failRead } } } },
    { log: "apps", deployment: { appEvents: [appEvent(1)], mount: { adminUsers: { findByIds: failRead } } } },
  ])("answers 503 when the $log log or its names cannot be read", async ({ log, deployment }) => {
    expect((await (await signedIn(deployment)).get(`${page}?log=${log}`)).status).toBe(503);
  });
});

describe("a `views` override of a page across the deployment", () => {
  it.each(["overview", "sessions", "activity"] as const)("replaces the %s page's markup and keeps its status", async (name) => {
    const browser = await signedIn({ mount: { views: { [name]: () => "own markup" } } });
    const res = await browser.get(adminRoutes[name].href());
    expect([res.status, elementsOf(await res.text(), "h1", 'class="text-xl font-semibold text-foreground"')]).toEqual([200, []]);
  });
});
