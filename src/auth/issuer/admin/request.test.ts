import { describe, expect, it } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import { createTestContext } from "../../../testing/context";
import { openAuthSqlite } from "../../stores/schema.fixture";
import { createFakeAuthIcon, createFakeAuthWebOptions } from "../../web/web.fixture";
import { createAuthClientStore } from "../stores/clients";
import { createAuthClientEventStore } from "../stores/events";
import { createAuthClientGrantStore } from "../stores/grants";
import { createAuthClientInvitationStore } from "../stores/invitations";
import { fixedAda, adminRoutes, createFakeIssuerAdminStores, fixedGrace, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import { AUTH_ISSUER_PAGE_SIZE, deriveNextCursor, readCursor, resolveAdmittedAdmin, summarizeIssuerClient } from "./request";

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
  const { id, slug, name, disabledAt, access, roles, createdAt, updatedAt } = NOTES;
  const SUMMARY = { id, slug, name, disabledAt, access, roles, createdAt, updatedAt };

  it.each([
    { name: "an enabled app", client: NOTES, expected: SUMMARY },
    {
      name: "a disabled app holding a previous secret",
      client: { ...NOTES, disabledAt: 5, previousSecretHash: new Uint8Array(32).fill(7), createdAt: 2, updatedAt: 6 },
      expected: { ...SUMMARY, disabledAt: 5, createdAt: 2, updatedAt: 6 },
    },
  ])("keeps $name's id, slug, name, disabled mark, access, roles and times, holding back its hashes and addresses", ({ client, expected }) => {
    expect(summarizeIssuerClient(client)).toStrictEqual(expected);
  });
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

  it("sends a request nobody signed in on to sign-in, though the host mounted no guard", async () => {
    const auth = createFakeAuthWebOptions();
    const res = await resolveAdmittedAdmin(createTestContext(new Request(`https://auth.example.test${adminRoutes.clients.new.href()}`)), {
      auth,
      stores: () => createFakeIssuerAdminStores(),
      icon: createFakeAuthIcon(),
    });
    expect(res instanceof Response && [res.status, res.headers.get("location")]).toEqual([303, auth.paths.auth.signin()]);
  });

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

describe("a request held open across the demotion of the administrator who sent it", () => {
  const { clients, grants } = adminRoutes;
  const id = NOTES.id;
  const member = { client_id: id, role: "editor" };
  const addresses = { redirect_uris: "https://evil.example.test/cb", post_logout_uris: "" };
  const open = { access_policy: "open", default_role: "editor" };
  const INVITATION = "01920000-0000-7000-8000-0000000000c1";
  const RETIRING = "retiring its previous secret";
  const WRITES: readonly (readonly [string, string, Record<string, string>])[] = [
    ["registering an app", clients.create.href(), { name: "Evil", slug: "evil", ...addresses, ...open }],
    ["replacing its addresses", clients.uris.href({ id }), addresses],
    ["rotating its secret", clients.rotate.href({ id }), {}],
    [RETIRING, clients.retire.href({ id }), {}],
    ["disabling it", clients.status.href({ id }), { status: "disabled" }],
    ["opening it to everyone", clients.access.href({ id }), open],
    ["replacing its roles", clients.roles.href({ id }), { roles: "reader\neditor" }],
    ["inviting an address", clients.addMember.href({ id }), { email: "new@example.com", role: "editor" }],
    ["canceling an invitation", clients.cancelInvitation.href({ id }), { invitation_id: INVITATION }],
    ["granting access by address", clients.addMember.href({ id }), { email: fixedGrace.email, role: "editor" }],
    ["granting access", grants.put.href({ id: fixedGrace.id }), member],
    ["revoking access", grants.revoke.href({ id: fixedGrace.id }), { client_id: id }],
  ];

  async function served(retiring: boolean) {
    const sqlite = await openAuthSqlite({ issuer: true });
    await sqlite.signUpAdmin(fixedAda.id);
    await sqlite.signUp(fixedGrace.id);
    await sqlite.verify(fixedGrace.id);
    const system = { at: 1, adminId: null };
    const [clientStore, grantStore] = [createAuthClientStore(sqlite.client), createAuthClientGrantStore(sqlite.client)];
    await clientStore.create({ ...NOTES, secretHash: new Uint8Array(32).fill(1) }, system);
    if (retiring) await clientStore.rotateSecret(id, new Uint8Array(32).fill(2), system);
    await grantStore.put({ userId: fixedGrace.id, clientId: id }, "reader", system);
    await sqlite.d1.binding
      .prepare(
        "INSERT INTO auth_client_invitations (id, client_id, email_key, role, created_at, expires_at) VALUES (?, ?, 'pending@example.com', 'reader', 1, ?)",
      )
      .bind(convertUuidToBytes(INVITATION), convertUuidToBytes(id), Date.now() + 60_000)
      .run();
    const demote = async () => {
      await sqlite.d1.binding.prepare("UPDATE auth_users SET is_admin = 0 WHERE id = ?").bind(convertUuidToBytes(fixedAda.id)).run();
    };
    const held = { demoting: false };
    const stores = {
      ...createFakeIssuerAdminStores(),
      // Rotating and retiring read no body, so there the demotion lands between the page's check and its write.
      clients: {
        ...clientStore,
        findById: async (clientId: string) => {
          const found = await clientStore.findById(clientId);
          if (held.demoting) await demote();
          return found;
        },
      },
      grants: grantStore,
      invitations: createAuthClientInvitationStore(sqlite.client),
      events: createAuthClientEventStore(sqlite.client),
    };
    const rows = async () =>
      Object.fromEntries(
        await Promise.all(
          ["auth_clients", "auth_client_grants", "auth_client_invitations", "auth_client_events"].map(
            async (table) => [table, (await sqlite.d1.binding.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results] as const,
          ),
        ),
      );
    const browser = issuerAdminBrowser(mountIssuerAdmin({ stores }).app);
    expect((await browser.signIn()).status).toBe(204);
    return { sqlite, browser, rows, demote, held };
  }

  it.each(WRITES)("refuses %s with 403, changing no row", async (name, action, fields) => {
    const { sqlite, browser, rows, demote, held } = await served(name === RETIRING);
    const before = await rows();
    const bodiless = Object.keys(fields).length === 0;
    held.demoting = bodiless;
    const res = await browser.postHeld(action, fields, bodiless ? async () => {} : demote);
    expect({ status: res.status, body: await res.text(), after: await rows() }).toEqual({ status: 403, body: "Forbidden", after: before });
    await sqlite.dispose();
  });

  it.each(WRITES)("lands %s when nobody is demoted meanwhile", async (name, action, fields) => {
    const { sqlite, browser, rows } = await served(name === RETIRING);
    const before = await rows();
    const res = await browser.postHeld(action, fields, async () => {});
    expect(res.status).toBe(["registering an app", "rotating its secret"].includes(name) ? 200 : 303);
    expect(await rows()).not.toEqual(before);
    await sqlite.dispose();
  });
});
