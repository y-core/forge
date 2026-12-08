import { describe, expect, it } from "bun:test";

import { createTestContext } from "../../../testing/context";
import { ADA, ADMIN_ROUTES, GRACE, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import { AUTH_ISSUER_PAGE_SIZE, nextCursorOf, readCursor } from "./request";

describe("readCursor", () => {
  it.each([
    ["no cursor", "https://auth.example.test/admin/clients/x/members", undefined],
    [
      "a user id",
      "https://auth.example.test/admin/clients/x/members?after=01920000-0000-7000-8000-00000000000a",
      "01920000-0000-7000-8000-00000000000a",
    ],
    ["anything else", "https://auth.example.test/admin/clients/x/members?after=x", null],
  ])("reads %s", (_name, url, expected) => {
    expect(readCursor(createTestContext(new Request(url)))).toBe(expected);
  });
});

describe("nextCursorOf", () => {
  it("names the last key of a full page, and nothing for a short one", () => {
    const full = Array.from({ length: AUTH_ISSUER_PAGE_SIZE }, (_, index) => `k${index}`);
    expect([nextCursorOf(full), nextCursorOf(full.slice(1))]).toEqual([`k${AUTH_ISSUER_PAGE_SIZE - 1}`, null]);
  });
});

describe("admittedAdmin", () => {
  async function withoutRequireAdmin(userId: string) {
    const mounted = mountIssuerAdmin({ userId, requireAdmin: false });
    const browser = issuerAdminBrowser(mounted.app);
    expect((await browser.signIn()).status).toBe(204);
    return { ...mounted, browser };
  }

  const WRITES: readonly (readonly [string, Record<string, string>])[] = [
    [ADMIN_ROUTES.clients.create.href(), { name: "Tasks", slug: "tasks", redirect_uris: "https://tasks.example.test/cb", post_logout_uris: "" }],
    [ADMIN_ROUTES.clients.rotate.href({ id: NOTES.id }), {}],
    [ADMIN_ROUTES.grants.put.href({ id: GRACE.id }), { client_id: NOTES.id, role: "member" }],
  ];

  it("refuses the new-app page to a non-administrator with 403 when no `requireAdmin` ran", async () => {
    const { browser } = await withoutRequireAdmin(GRACE.id);
    const res = await browser.get(ADMIN_ROUTES.clients.new.href());
    expect([res.status, await res.text()]).toEqual([403, "Forbidden"]);
  });

  it.each(WRITES)("refuses a write to %s by a non-administrator with 403 when no `requireAdmin` ran, changing no row", async (action, fields) => {
    const { browser, stores } = await withoutRequireAdmin(GRACE.id);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, await res.text(), [...stores.clientRows.values()], [...stores.grantRows.values()]]).toEqual([
      403,
      "Forbidden",
      [NOTES],
      [],
    ]);
  });

  it("admits an administrator to the same mount, which opens the new-app page and carries each write", async () => {
    const { browser, stores } = await withoutRequireAdmin(ADA.id);
    const page = (await browser.get(ADMIN_ROUTES.clients.new.href())).status;
    const writes = [];
    for (const [action, fields] of WRITES) writes.push((await browser.postWithToken(action, fields)).status);
    expect({
      page,
      writes,
      slugs: [...stores.clientRows.values()].map((client) => client.slug).sort(),
      notesRotated: stores.clientRows.get(NOTES.id)?.previousSecretHash === NOTES.secretHash,
      grants: [...stores.grantRows.keys()],
    }).toEqual({ page: 200, writes: [200, 200, 303], slugs: ["notes", "tasks"], notesRotated: true, grants: [`${GRACE.id}/${NOTES.id}`] });
  });
});
