import { describe, expect, it } from "bun:test";

import { createTestContext } from "../../../testing/context";
import { fixedAda, adminRoutes, fixedGrace, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import { AUTH_ISSUER_PAGE_SIZE, deriveNextCursor, readCursor, summarizeIssuerClient } from "./request";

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

describe("summarizeIssuerClient", () => {
  it.each([
    { name: "an enabled app", client: NOTES, expected: { id: NOTES.id, slug: "notes", name: "Notes", disabledAt: null, access: NOTES.access } },
    {
      name: "a disabled app holding a previous secret",
      client: { ...NOTES, disabledAt: 5, previousSecretHash: new Uint8Array(32).fill(7), createdAt: 2, updatedAt: 6 },
      expected: { id: NOTES.id, slug: "notes", name: "Notes", disabledAt: 5, access: NOTES.access },
    },
  ])(
    "keeps only the id, slug, name, disabled mark and access of $name, holding back its hashes, addresses, and creation and update times",
    ({ client, expected }) => {
      expect(summarizeIssuerClient(client)).toStrictEqual(expected);
    },
  );
});

describe("deriveNextCursor", () => {
  it("names the last key of a full page, and nothing for a short one", () => {
    const full = Array.from({ length: AUTH_ISSUER_PAGE_SIZE }, (_, index) => `k${index}`);
    expect([deriveNextCursor(full), deriveNextCursor(full.slice(1))]).toEqual([`k${AUTH_ISSUER_PAGE_SIZE - 1}`, null]);
  });
});

describe("resolveAdmittedAdmin", () => {
  async function withoutRequireAdmin(userId: string) {
    const mounted = mountIssuerAdmin({ userId, requireAdmin: false });
    const browser = issuerAdminBrowser(mounted.app);
    expect((await browser.signIn()).status).toBe(204);
    return { ...mounted, browser };
  }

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
    [adminRoutes.clients.rotate.href({ id: NOTES.id }), {}],
    [adminRoutes.clients.access.href({ id: NOTES.id }), { access_policy: "open", default_role: "member" }],
    [adminRoutes.grants.put.href({ id: fixedGrace.id }), { client_id: NOTES.id, role: "member" }],
  ];

  it("refuses the new-app page to a non-administrator with 403 when no `requireAdmin` ran", async () => {
    const { browser } = await withoutRequireAdmin(fixedGrace.id);
    const res = await browser.get(adminRoutes.clients.new.href());
    expect([res.status, await res.text()]).toEqual([403, "Forbidden"]);
  });

  it.each(WRITES)("refuses a write to %s by a non-administrator with 403 when no `requireAdmin` ran, changing no row", async (action, fields) => {
    const { browser, stores } = await withoutRequireAdmin(fixedGrace.id);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, await res.text(), [...stores.clientRows.values()], [...stores.grantRows.values()]]).toEqual([
      403,
      "Forbidden",
      [NOTES],
      [],
    ]);
  });

  it("admits an administrator to the same mount, which opens the new-app page and carries each write", async () => {
    const { browser, stores } = await withoutRequireAdmin(fixedAda.id);
    const page = (await browser.get(adminRoutes.clients.new.href())).status;
    const writes = [];
    for (const [action, fields] of WRITES) writes.push((await browser.postWithToken(action, fields)).status);
    expect({
      page,
      writes,
      slugs: [...stores.clientRows.values()].map((client) => client.slug).sort(),
      notesRotated: stores.clientRows.get(NOTES.id)?.previousSecretHash === NOTES.secretHash,
      notesAccess: stores.clientRows.get(NOTES.id)?.access,
      grants: [...stores.grantRows.keys()],
    }).toEqual({
      page: 200,
      writes: [200, 200, 303, 303],
      slugs: ["notes", "tasks"],
      notesRotated: true,
      notesAccess: { policy: "open", defaultRole: "member" },
      grants: [`${fixedGrace.id}/${NOTES.id}`],
    });
  });
});
