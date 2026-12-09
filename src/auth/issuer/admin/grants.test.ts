import { describe, expect, it } from "bun:test";

import { findElement, findElements, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import type { AuthClientGrant } from "../types";
import { fixedAda, adminRoutes, createFakeIssuerAdminStores, fixedGrace, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import { AUTH_ISSUER_FIELD_REFUSALS } from "./schemas";

const { clients, grants } = adminRoutes;
const id = NOTES.id;
const fixedMembers = clients.members.href({ id });
const graceGrants = grants.show.href({ id: fixedGrace.id });
const UNKNOWN = "01920000-0000-7000-8000-0000000000ff";

function grant(userId: string, role = "member"): AuthClientGrant {
  return { userId, clientId: id, role, createdAt: 1, updatedAt: 1 };
}

async function signedIn(stores = createFakeIssuerAdminStores()) {
  const mounted = mountIssuerAdmin({ stores });
  const browser = issuerAdminBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  return { ...mounted, browser };
}

function cellsOf(html: string, ref: string): string[][] {
  return findElements(html, "tr", `data-ref="${ref}"`).map((row) => findElements(row, "td").map((cell) => readInnerMarkup(cell)));
}

function errorOf(html: string, field: string): string {
  return readInnerMarkup(findElement(html, "p", `id="field-${field}-error"`));
}

function refusalOf(html: string): string {
  return readInnerMarkup(findElement(html, "div", 'data-slot="alert-description"'));
}

describe("an app's members", () => {
  it("lists each account holding a grant with its address and role, linking to its access page", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES], [grant(fixedAda.id, "admin"), grant(fixedGrace.id)]));
    const html = await (await browser.get(fixedMembers)).text();
    expect([
      cellsOf(html, "issuer-member-row").map((cells) => cells.slice(0, 2)),
      readAttributeValues(html, "href", 'data-ref="issuer-member-manage"'),
    ]).toEqual([
      [
        ["ada@example.com", "admin"],
        ["grace@example.com", "member"],
      ],
      [grants.show.href({ id: fixedAda.id }), graceGrants],
    ]);
  });

  it("names a grant whose account is gone rather than dropping it", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES], [grant(UNKNOWN)]));
    const html = await (await browser.get(fixedMembers)).text();
    expect(cellsOf(html, "issuer-member-row").map((cells) => cells[0])).toEqual(["Deleted account"]);
  });

  it("sends a cursor that is not a user id back to the first page", async () => {
    const { browser } = await signedIn();
    const res = await browser.get(`${fixedMembers}?after=x`);
    expect([res.status, res.headers.get("location")]).toEqual([302, fixedMembers]);
  });

  it("answers 404 for an unknown app, and 503 when the grant store is down", async () => {
    const { browser } = await signedIn();
    const down = await signedIn(createFakeIssuerAdminStores(undefined, undefined, "grants"));
    expect([(await browser.get(clients.members.href({ id: UNKNOWN }))).status, (await down.browser.get(fixedMembers)).status]).toEqual([404, 503]);
  });
});

describe("granting access from an app's members page", () => {
  it("grants the account the address names, in the role typed, matching the address however it is cased", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: " Grace@Example.com ", role: "editor" });
    expect([
      res.status,
      res.headers.get("location"),
      [...stores.grantRows.values()].map((held) => [held.userId, held.clientId, held.role]),
    ]).toEqual([303, fixedMembers, [[fixedGrace.id, id, "editor"]]]);
  });

  it("refuses an address no account holds at the field with 404, keeping it and granting nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: "nobody@example.com", role: "member" });
    const html = await res.text();
    expect([res.status, errorOf(html, "email"), stores.grantRows.size]).toEqual([
      404,
      "No account uses that address. The person signs up first, then you grant access.",
      0,
    ]);
  });

  it("refuses a malformed role at the field with 422, granting nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: fixedGrace.email, role: "Owner!" });
    expect([res.status, errorOf(await res.text(), "role"), stores.grantRows.size]).toEqual([422, AUTH_ISSUER_FIELD_REFUSALS.role, 0]);
  });
});

describe("an account's access page", () => {
  it("lists every app against the account, with the role it holds or none", async () => {
    const tasks = { ...NOTES, id: "01920000-0000-7000-8000-000000000002", slug: "tasks", name: "Tasks" };
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES, tasks], [grant(fixedGrace.id, "editor")]));
    const html = await (await browser.get(graceGrants)).text();
    const states = findElements(html, "span", 'data-ref="issuer-grant-state"').map((badge) => readInnerMarkup(badge));
    expect([states, readAttributeValues(html, "value", 'name="role"')]).toEqual([
      ["Has access", "No access"],
      ["editor", "member"],
    ]);
  });

  it("reads every app past the first 200 and every grant past the 50 `listByUser` answers, so a held grant never shows as none", async () => {
    const apps = Array.from({ length: 210 }, (_, index) => {
      const serial = String(index + 1).padStart(3, "0");
      return { ...NOTES, id: `01920000-0000-7000-8000-000000000${serial}`, slug: `app-${serial}`, name: `App ${serial}` };
    });
    const held = apps.slice(-60).map((app) => ({ ...grant(fixedGrace.id, "admin"), clientId: app.id }));
    const { browser } = await signedIn(createFakeIssuerAdminStores(apps, held));
    const html = await (await browser.get(graceGrants)).text();
    const states = findElements(html, "span", 'data-ref="issuer-grant-state"').map((badge) => readInnerMarkup(badge));
    expect(states).toEqual([...Array.from({ length: 150 }, () => "No access"), ...Array.from({ length: 60 }, () => "Has access")]);
  });

  it("reads an account's grants a page at a time, asking after no app one by one", async () => {
    const apps = Array.from({ length: 210 }, (_, index) => {
      const serial = String(index + 1).padStart(3, "0");
      return { ...NOTES, id: `01920000-0000-7000-8000-000000000${serial}`, slug: `app-${serial}`, name: `App ${serial}` };
    });
    const stores = createFakeIssuerAdminStores(
      apps,
      apps.slice(-205).map((app) => ({ ...grant(fixedGrace.id, "admin"), clientId: app.id })),
    );
    const asked: string[] = [];
    const counted = {
      ...stores,
      grants: {
        ...stores.grants,
        find: (member: Parameters<typeof stores.grants.find>[0]) => (asked.push("find"), stores.grants.find(member)),
        listByUser: (...args: Parameters<typeof stores.grants.listByUser>) => (
          asked.push(`listByUser ${args[1]?.after ?? "first"}`),
          stores.grants.listByUser(...args)
        ),
      },
    };
    const { browser } = await signedIn(counted);
    await browser.get(graceGrants);
    expect(asked).toEqual(["listByUser first", `listByUser ${apps[204]?.id}`]);
  });

  it("answers 404 for an unknown account", async () => {
    const { browser } = await signedIn();
    expect((await browser.get(grants.show.href({ id: UNKNOWN }))).status).toBe(404);
  });
});

describe("the access page's writes", () => {
  it("grants access in the role typed and returns to the page", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(graceGrants, grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "viewer" });
    expect([res.status, res.headers.get("location"), stores.grantRows.get(`${fixedGrace.id}/${id}`)?.role]).toEqual([303, graceGrants, "viewer"]);
  });

  it("changes the role of a grant already held, keeping when it was made", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([NOTES], [grant(fixedGrace.id)]));
    await browser.submit(graceGrants, grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "admin" });
    const held = stores.grantRows.get(`${fixedGrace.id}/${id}`);
    expect([held?.role, held?.createdAt]).toEqual(["admin", 1]);
  });

  it("revokes a grant and returns to the page", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([NOTES], [grant(fixedGrace.id)]));
    const res = await browser.submit(graceGrants, grants.revoke.href({ id: fixedGrace.id }), { client_id: id });
    expect([res.status, res.headers.get("location"), stores.grantRows.size]).toEqual([303, graceGrants, 0]);
  });

  it("refuses a malformed role in the banner with 422, changing nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(graceGrants, grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "" });
    expect([res.status, refusalOf(await res.text()), stores.grantRows.size]).toEqual([422, AUTH_ISSUER_FIELD_REFUSALS.role, 0]);
  });

  it("refuses a grant to an app that no longer exists with 404, granting nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(graceGrants, grants.put.href({ id: fixedGrace.id }), { client_id: UNKNOWN, role: "member" });
    expect([res.status, refusalOf(await res.text()), stores.grantRows.size]).toEqual([
      404,
      "That app no longer exists, so nothing was changed.",
      0,
    ]);
  });

  it("refuses revoking a grant the account does not hold with 404, as a page opened before another revoked it would", async () => {
    const { browser } = await signedIn();
    const res = await browser.postWithToken(grants.revoke.href({ id: fixedGrace.id }), { client_id: id });
    expect([res.status, refusalOf(await res.text())]).toEqual([404, "That account held no access to that app, so nothing was changed."]);
  });

  it("answers a write for an unknown account with 404", async () => {
    const { browser } = await signedIn();
    expect((await browser.postWithToken(grants.put.href({ id: UNKNOWN }), { client_id: id, role: "member" })).status).toBe(404);
  });

  it("answers both writes with 503 when the grant store is down", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores(undefined, undefined, "grants"));
    const put = await browser.postWithToken(grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "member" });
    const revoke = await browser.postWithToken(grants.revoke.href({ id: fixedGrace.id }), { client_id: id });
    expect([put.status, revoke.status]).toEqual([503, 503]);
  });
});
