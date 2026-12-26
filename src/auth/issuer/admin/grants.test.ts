import { describe, expect, it } from "bun:test";

import { CSRF_FIELD_DEFAULT } from "../../../form/constants";
import { err, ok } from "../../../result/result";
import { findElement, findElements, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import { AuthStoreError } from "../../errors";
import { AUTH_FORM_MAX_BYTES } from "../../web/actions";
import { issuerDocument, recordingView } from "../front/front.fixture";
import type { AuthClientGrant, AuthClientInvitation } from "../types";
import {
  fixedAda,
  adminRoutes,
  createFakeIssuerAdminStores,
  fixedGrace,
  issuerAdminBrowser,
  mountIssuerAdmin,
  NOTES,
  serveWithAndWithout,
} from "./admin.fixture";
import type { IssuerAdminMountOptions } from "./admin.fixture";
import { AuthIssuerUserGrantsView } from "./grant-views";
import { AUTH_ISSUER_FIELD_REFUSALS } from "./schemas";
import type { AuthIssuerAdminViews, AuthIssuerMembersViewProps, AuthIssuerUserGrantsViewProps } from "./types";

const { clients, grants } = adminRoutes;
const id = NOTES.id;
const fixedMembers = clients.members.href({ id });
const graceGrants = grants.show.href({ id: fixedGrace.id });
const UNKNOWN = "01920000-0000-7000-8000-0000000000ff";

type Browser = ReturnType<typeof issuerAdminBrowser>;

const OWN_PAGE = '<main data-view="own">own page</main>';
// Disabled and holding a previous secret, so a summary passing those through is told apart from one defaulting them.
const RETIRING = { ...NOTES, disabledAt: 5, previousSecretHash: new Uint8Array(32).fill(7), createdAt: 2, updatedAt: 6 };
const RETIRING_SUMMARY = { id, slug: "notes", name: "Notes", disabledAt: 5, access: NOTES.access, roles: [], createdAt: 2, updatedAt: 6 };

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

function formRefusalsOf(html: string): string[][] {
  return findElements(html, "div", 'data-ref="issuer-form-refusal"').map((alert) => [
    readInnerMarkup(findElement(alert, "div", 'data-slot="alert-title"')),
    readInnerMarkup(findElement(alert, "div", 'data-slot="alert-description"')),
  ]);
}

function fieldErrorsOf(html: string): string[] {
  return findElements(html, "p", 'data-slot="field-error"').map((error) => readInnerMarkup(error));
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

  it("invites an address no account holds in the role typed, granting nothing, and lists it as pending", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: "nobody@example.com", role: "editor" });
    const html = await (await browser.get(fixedMembers)).text();
    expect([
      res.status,
      res.headers.get("location"),
      cellsOf(html, "issuer-invitation-row").map((cells) => cells.slice(0, 3)),
      stores.grantRows.size,
    ]).toEqual([303, fixedMembers, [["nobody@example.com", "editor", "ada@example.com"]], 0]);
  });

  it("refuses a role the app does not list for an address no account holds, inviting no one", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([{ ...NOTES, roles: ["admin", "editor"] }]));
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: "nobody@example.com", role: "editr" });
    expect([res.status, errorOf(await res.text(), "role"), stores.invitationRows.size]).toEqual([
      409,
      "Notes does not list that role. It lists admin, editor.",
      0,
    ]);
  });

  it("refuses a malformed role at the field with 422, granting nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: fixedGrace.email, role: "Owner!" });
    expect([res.status, errorOf(await res.text(), "role"), stores.grantRows.size]).toEqual([422, AUTH_ISSUER_FIELD_REFUSALS.role, 0]);
  });

  it("offers the roles the app lists, none chosen while it does not list the usual one", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([{ ...NOTES, roles: ["admin", "editor"] }]));
    const html = await (await browser.get(fixedMembers)).text();
    expect(readAttributeValues(html, "value", 'data-slot="select-option"')).toEqual(["", "admin", "editor"]);
  });

  it("refuses a role the app does not list at the field with 409, keeping the address and granting nothing", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([{ ...NOTES, roles: ["admin", "editor"] }]));
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: fixedGrace.email, role: "editr" });
    const html = await res.text();
    expect([res.status, errorOf(html, "role"), readAttributeValues(html, "value", 'name="email"'), stores.grantRows.size]).toEqual([
      409,
      "Notes does not list that role. It lists admin, editor.",
      [fixedGrace.email],
      0,
    ]);
  });

  it("answers 503 when the app cannot be read back after a refused role, and 404 when it went", async () => {
    const statuses = [];
    for (const answer of [err(new AuthStoreError("unavailable", "clients.findById")), ok(null)]) {
      const stores = createFakeIssuerAdminStores();
      const put = async () => {
        Object.assign(stores.clients, { findById: async () => answer });
        return ok("role-unlisted" as const);
      };
      const { browser } = await signedIn({ ...stores, grants: Object.assign(stores.grants, { put }) });
      statuses.push((await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: fixedGrace.email, role: "member" })).status);
    }
    expect(statuses).toEqual([503, 404]);
  });

  it("shows a refusal on a declared field beside that field alone, with no form-level alert", async () => {
    const { browser } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: fixedGrace.email, role: "Owner!" });
    const html = await res.text();
    expect([res.status, formRefusalsOf(html), fieldErrorsOf(html)]).toEqual([422, [], [AUTH_ISSUER_FIELD_REFUSALS.role]]);
  });

  it("shows the form refusal on the default page above the form for a field it never declared under 422, beside no field, granting nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(fixedMembers, clients.addMember.href({ id }), { email: fixedGrace.email, role: "member", nickname: "Ada" });
    const html = await res.text();
    expect([res.status, formRefusalsOf(html), fieldErrorsOf(html), stores.grantRows.size]).toEqual([
      422,
      [["That change was refused", "We could not read that form. Reload the page and try again."]],
      [],
      0,
    ]);
  });
});

describe("the pending invitations", () => {
  const cancel = clients.cancelInvitation.href({ id });

  function invitation(serial: number, change: Partial<AuthClientInvitation> = {}): AuthClientInvitation {
    const invited = `01920000-0000-7000-8000-0000000001${String(serial).padStart(2, "0")}`;
    const email = `guest-${serial}@example.com`;
    return { id: invited, clientId: id, email, role: "member", adminId: null, createdAt: 1, expiresAt: Date.now() + 60_000, ...change };
  }

  const holding = (...invitations: AuthClientInvitation[]) => createFakeIssuerAdminStores([NOTES], [], null, [], invitations);

  it("leaves out an expired one and another app's", async () => {
    const { browser } = await signedIn(holding(invitation(1), invitation(2, { expiresAt: 1 }), invitation(3, { clientId: UNKNOWN })));
    const html = await (await browser.get(fixedMembers)).text();
    expect(cellsOf(html, "issuer-invitation-row").map((cells) => cells[0])).toEqual(["guest-1@example.com"]);
  });

  it("pages on the last one shown, naming no address in the link", async () => {
    const { browser } = await signedIn(holding(...Array.from({ length: 26 }, (_, index) => invitation(index + 1))));
    const first = await (await browser.get(fixedMembers)).text();
    const [next = ""] = readAttributeValues(first, "href", 'data-ref="issuer-invitation-next"');
    const second = await (await browser.get(next)).text();
    expect([next, cellsOf(second, "issuer-invitation-row").map((cells) => cells[0])]).toEqual([
      `${fixedMembers}?invited=${invitation(2).id}`,
      ["guest-1@example.com"],
    ]);
  });

  it("sends a cursor that is no invitation id back to the first page", async () => {
    const { browser } = await signedIn();
    const res = await browser.get(`${fixedMembers}?invited=grace@example.com`);
    expect([res.status, res.headers.get("location")]).toEqual([302, fixedMembers]);
  });

  it("cancels one and returns to the page, stamped with the administrator", async () => {
    const { browser, stores } = await signedIn(holding(invitation(1), invitation(2)));
    const res = await browser.submit(fixedMembers, cancel, { invitation_id: invitation(1).id });
    expect([res.status, res.headers.get("location"), [...stores.invitationRows.keys()], stores.stamps.map((stamp) => stamp.adminId)]).toEqual([
      303,
      fixedMembers,
      [invitation(2).id],
      [fixedAda.id],
    ]);
  });

  it("says so with 404 when it is no longer pending", async () => {
    const { browser } = await signedIn();
    const res = await browser.postWithToken(cancel, { invitation_id: invitation(1).id });
    expect([res.status, formRefusalsOf(await res.text())]).toEqual([
      404,
      [["That change was refused", "That invitation is no longer pending, so nothing was changed. The person may already have access."]],
    ]);
  });

  it("refuses an id no store holds as a form it could not read, canceling nothing", async () => {
    const { browser, stores } = await signedIn(holding(invitation(1)));
    const res = await browser.postWithToken(cancel, { invitation_id: "guest-1@example.com" });
    expect([res.status, formRefusalsOf(await res.text()), stores.invitationRows.size]).toEqual([
      422,
      [["That change was refused", "We could not read that form. Reload the page and try again."]],
      1,
    ]);
  });

  it("answers 503 to the page, an invitation and a cancellation while the store is down", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES], [], "invitations"));
    const statuses = [
      await browser.get(fixedMembers),
      await browser.postWithToken(clients.addMember.href({ id }), { email: "nobody@example.com", role: "member" }),
      await browser.postWithToken(cancel, { invitation_id: invitation(1).id }),
    ].map((res) => res.status);
    expect(statuses).toEqual([503, 503, 503]);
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

describe("giving access to an account whose address is unverified", () => {
  const unverified = { ...fixedGrace, emailVerifiedAt: null };
  const invitedOf = (html: string) =>
    findElements(html, "div", 'data-ref="issuer-invited"').map((alert) => readInnerMarkup(findElement(alert, "div", 'data-slot="alert-title"')));

  it.each([
    { name: "an app's members page", page: fixedMembers, action: clients.addMember.href({ id }), fields: { email: fixedGrace.email } },
    { name: "the access page", page: graceGrants, action: grants.put.href({ id: fixedGrace.id }), fields: { client_id: id } },
  ])("says on $name, once, that the person was invited", async ({ page, action, fields }) => {
    const stores = createFakeIssuerAdminStores([NOTES], [grant(fixedGrace.id)], null, [], [], [unverified]);
    const { browser } = await signedIn(stores);
    const res = await browser.submit(page, action, { ...fields, role: "editor" });
    const [landed, reloaded] = [await (await browser.get(page)).text(), await (await browser.get(page)).text()];
    expect([
      res.status,
      res.headers.get("location"),
      invitedOf(landed),
      invitedOf(reloaded),
      stores.grantRows.size,
      [...stores.invitationRows.values()].map((held) => [held.email, held.role]),
    ]).toEqual([303, page, ["Invited to Notes"], [], 0, [[fixedGrace.email, "editor"]]]);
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

  it("refuses a role the app does not list in the banner with 409, keeping the grant held", async () => {
    const held = grant(fixedGrace.id, "admin");
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([{ ...NOTES, roles: ["admin", "editor"] }], [held]));
    const res = await browser.submit(graceGrants, grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "editr" });
    expect([res.status, refusalOf(await res.text()), stores.grantRows.get(`${fixedGrace.id}/${id}`)]).toEqual([
      409,
      "That app does not list that role, so nothing was changed. Choose one it lists.",
      held,
    ]);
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

describe("the grant pages while one read or write fails", () => {
  const down = async () => err(new AuthStoreError("unavailable", "store"));
  const addMember = clients.addMember.href({ id });
  const put = grants.put.href({ id: fixedGrace.id });
  const member = { email: fixedGrace.email, role: "member" };
  const access = { client_id: id, role: "member" };

  const FAILING: readonly [string, Partial<IssuerAdminMountOptions>, (browser: Browser) => Promise<Response>][] = [
    ["the account behind an access page", { adminUsers: { findById: down } }, (browser) => browser.get(graceGrants)],
    ["the addresses a members page names", { adminUsers: { findByIds: down } }, (browser) => browser.get(fixedMembers)],
    ["the account an address names", { userStore: { findByEmailKey: down } }, (browser) => browser.postWithToken(addMember, member)],
  ];

  it.each(FAILING)("answers 503 when %s cannot be read, granting nothing", async (_name, failing, drive) => {
    const mounted = mountIssuerAdmin({ stores: createFakeIssuerAdminStores([NOTES], [grant(fixedAda.id)]), ...failing });
    const browser = issuerAdminBrowser(mounted.app);
    await browser.signIn();
    expect([(await drive(browser)).status, mounted.stores.grantRows.size]).toEqual([503, 1]);
  });

  it.each<["clients" | "grants", string, (browser: Browser) => Promise<Response>]>([
    ["clients", "list", (browser) => browser.get(graceGrants)],
    ["grants", "listByUser", (browser) => browser.get(graceGrants)],
    ["clients", "findById", (browser) => browser.postWithToken(put, access)],
    ["grants", "put", (browser) => browser.postWithToken(put, access)],
    ["grants", "put", (browser) => browser.postWithToken(addMember, member)],
    ["grants", "revoke", (browser) => browser.postWithToken(grants.revoke.href({ id: fixedGrace.id }), { client_id: id })],
  ])("answers 503 when %s.%s fails, changing no grant", async (store, method, drive) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([NOTES], [grant(fixedAda.id)]));
    Object.assign(stores[store], { [method]: down });
    expect([(await drive(browser)).status, [...stores.grantRows.keys()]]).toEqual([503, [`${fixedAda.id}/${id}`]]);
  });
});

describe("a body over the auth form cap sent with a header CSRF token", () => {
  const TOO_LARGE = "That form was too large to read. Try again.";

  it("refuses a grant in the banner with 413, granting nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.postSizedWithHeaderToken(grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "viewer" });
    expect([res.status, refusalOf(await res.text()), stores.grantRows.size]).toEqual([413, TOO_LARGE, 0]);
  });

  it("refuses a revocation in the banner with 413, keeping the grant", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([NOTES], [grant(fixedGrace.id)]));
    const res = await browser.postSizedWithHeaderToken(grants.revoke.href({ id: fixedGrace.id }), { client_id: id });
    expect([res.status, refusalOf(await res.text()), stores.grantRows.get(`${fixedGrace.id}/${id}`)]).toEqual([
      413,
      TOO_LARGE,
      grant(fixedGrace.id),
    ]);
  });

  it("hands members an empty address and the too-large refusal under 413, granting nothing", async () => {
    const held = grant(fixedGrace.id, "editor");
    const page = recordingView<AuthIssuerMembersViewProps>();
    const served = await serveWithAndWithout(
      { members: page.View },
      (browser) => browser.postSizedWithHeaderToken(clients.addMember.href({ id }), { email: "grace@example.com", role: "viewer" }),
      () => createFakeIssuerAdminStores([RETIRING], [held]),
    );
    expect({ head: served.own.head, body: served.own.body, seen: page.seen, grants: [...served.stores.grantRows.values()] }).toStrictEqual({
      head: { ...served.fallback.head, status: 413 },
      body: issuerDocument("Access to Notes", OWN_PAGE),
      seen: [
        {
          client: RETIRING_SUMMARY,
          members: [{ grant: held, email: "grace@example.com" }],
          nextCursor: null,
          invitations: [],
          invitationsCursor: null,
          email: "",
          grantRole: "member",
          fieldError: { field: "", message: TOO_LARGE },
          invitedTo: null,
          csrfToken: expect.any(String),
          cancelToken: expect.any(String),
          routes: adminRoutes,
          icon: served.web.icon,
        },
      ],
      grants: [held],
    });
  });

  it("shows the too-large refusal on the default members page above the add form under 413, beside no field", async () => {
    const { browser } = await signedIn();
    const res = await browser.postSizedWithHeaderToken(clients.addMember.href({ id }), { email: fixedGrace.email, role: "viewer" });
    const html = await res.text();
    expect([res.status, formRefusalsOf(html), fieldErrorsOf(html)]).toEqual([413, [["That change was refused", TOO_LARGE]], []]);
  });

  it("accepts a grant body exactly at the cap", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.postSizedWithHeaderToken(
      grants.put.href({ id: fixedGrace.id }),
      { client_id: id, role: "viewer" },
      AUTH_FORM_MAX_BYTES,
    );
    expect([res.status, stores.grantRows.get(`${fixedGrace.id}/${id}`)?.role]).toEqual([303, "viewer"]);
  });
});

describe("options.views on the grant pages", () => {
  const held = grant(fixedGrace.id, "editor");

  it.each([
    { name: "the listing", status: 200, drive: (browser: Browser) => browser.get(fixedMembers), email: "", grantRole: "member", fieldError: null },
    {
      name: "a malformed role, refused",
      status: 422,
      drive: (browser: Browser) => browser.postWithToken(clients.addMember.href({ id }), { email: "nobody@example.com", role: "Viewer!" }),
      email: "nobody@example.com",
      grantRole: "Viewer!",
      fieldError: { field: "role", message: AUTH_ISSUER_FIELD_REFUSALS.role },
    },
  ])(
    "hands members exactly its props for $name, under the default page's $status and headers",
    async ({ status, drive, email, grantRole, fieldError }) => {
      const page = recordingView<AuthIssuerMembersViewProps>();
      const served = await serveWithAndWithout({ members: page.View }, drive, () => createFakeIssuerAdminStores([RETIRING], [held]));
      expect({
        head: served.own.head,
        body: served.own.body,
        keys: Object.keys(page.seen[0] ?? {}).sort(),
        seen: page.seen,
        grants: [...served.stores.grantRows.values()],
        defaultRendered: served.fallback.refs.includes("issuer-member-submit"),
      }).toStrictEqual({
        head: { ...served.fallback.head, status },
        body: issuerDocument("Access to Notes", OWN_PAGE),
        keys: [
          "cancelToken",
          "client",
          "csrfToken",
          "email",
          "fieldError",
          "grantRole",
          "icon",
          "invitations",
          "invitationsCursor",
          "invitedTo",
          "members",
          "nextCursor",
          "routes",
        ],
        seen: [
          {
            client: RETIRING_SUMMARY,
            members: [{ grant: held, email: "grace@example.com" }],
            nextCursor: null,
            invitations: [],
            invitationsCursor: null,
            email,
            grantRole,
            fieldError,
            invitedTo: null,
            csrfToken: expect.any(String),
            cancelToken: expect.any(String),
            routes: adminRoutes,
            icon: served.web.icon,
          },
        ],
        grants: [held],
        defaultRendered: true,
      });
    },
  );

  it("accepts the token handed to the members override on the add-member form, and refuses it on the access page's grant form", async () => {
    const page = recordingView<AuthIssuerMembersViewProps>();
    const { browser, stores } = await serveWithAndWithout({ members: page.View }, (served) => served.get(fixedMembers));
    const token = page.seen[0]?.csrfToken ?? "";
    const misused = await browser.post(graceGrants, { [CSRF_FIELD_DEFAULT]: token, client_id: id, role: "member" });
    const sizeAfterMisuse = stores.grantRows.size;
    const accepted = await browser.post(clients.addMember.href({ id }), { [CSRF_FIELD_DEFAULT]: token, email: fixedGrace.email, role: "editor" });
    expect([
      misused.status,
      sizeAfterMisuse,
      accepted.status,
      accepted.headers.get("location"),
      stores.grantRows.get(`${fixedGrace.id}/${id}`)?.role,
    ]).toEqual([403, 0, 303, fixedMembers, "editor"]);
  });

  it.each([
    { name: "the page", status: 200, drive: (browser: Browser) => browser.get(graceGrants), error: null },
    {
      name: "revoking a grant the account does not hold, refused",
      status: 404,
      drive: (browser: Browser) => browser.postWithToken(grants.revoke.href({ id: fixedGrace.id }), { client_id: id }),
      error: "That account held no access to that app, so nothing was changed.",
    },
  ])("hands userGrants exactly its props for $name, under the default page's $status and headers", async ({ status, drive, error }) => {
    const page = recordingView<AuthIssuerUserGrantsViewProps>();
    const served = await serveWithAndWithout({ userGrants: page.View }, drive, () => createFakeIssuerAdminStores([RETIRING]));
    const token = expect.any(String);
    expect({
      head: served.own.head,
      body: served.own.body,
      keys: Object.keys(page.seen[0] ?? {}).sort(),
      seen: page.seen,
      defaultRendered: served.fallback.refs.includes("issuer-grant-row"),
    }).toStrictEqual({
      head: { ...served.fallback.head, status },
      body: issuerDocument("Access", OWN_PAGE),
      keys: ["error", "icon", "invitedTo", "paths", "putToken", "revokeToken", "routes", "rows", "user"],
      seen: [
        {
          user: { id: fixedGrace.id, email: "grace@example.com" },
          rows: [{ client: RETIRING_SUMMARY, grant: null }],
          error,
          invitedTo: null,
          putToken: token,
          revokeToken: token,
          paths: served.web.paths.admin,
          routes: adminRoutes,
          icon: served.web.icon,
        },
      ],
      defaultRendered: true,
    });
  });

  it("refuses, at compile time, one admin page's own view under another page's name", () => {
    // @ts-expect-error -- `members` is held to `AuthIssuerMembersViewProps`, which carries no user, rows or grant tokens
    const views: AuthIssuerAdminViews = { members: AuthIssuerUserGrantsView };
    expect(views.members).toBe(AuthIssuerUserGrantsView);
  });
});

describe("who each grant write is stamped with", () => {
  it.each([
    {
      name: "adding a member",
      grants: [],
      drive: (b: Browser) => b.postWithToken(clients.addMember.href({ id }), { email: fixedGrace.email, role: "editor" }),
    },
    {
      name: "granting on the access page",
      grants: [],
      drive: (b: Browser) => b.postWithToken(grants.put.href({ id: fixedGrace.id }), { client_id: id, role: "viewer" }),
    },
    {
      name: "revoking on the access page",
      grants: [grant(fixedGrace.id)],
      drive: (b: Browser) => b.postWithToken(grants.revoke.href({ id: fixedGrace.id }), { client_id: id }),
    },
  ])("stamps $name with the admitted administrator's id and the request's time", async ({ grants: held, drive }) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([NOTES], held));
    const before = Date.now();
    const res = await drive(browser);
    const after = Date.now();
    expect([res.status, stores.stamps.map(({ at, adminId }) => ({ adminId, now: at >= before && at <= after }))]).toEqual([
      303,
      [{ adminId: fixedAda.id, now: true }],
    ]);
  });
});
