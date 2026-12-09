import { describe, expect, it } from "bun:test";

import { err } from "../../../result/result";
import { findElement, findElements, readAttribute, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import { hashClientSecret } from "../../clients/secret";
import { AuthStoreError } from "../../errors";
import type { AuthClient } from "../types";
import { adminRoutes, createFakeIssuerAdminStores, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";
import { AUTH_ISSUER_FIELD_REFUSALS } from "./schemas";

const { clients } = adminRoutes;
const id = NOTES.id;

const TASKS = { name: "Tasks", slug: "tasks", redirect_uris: "https://tasks.example.test/cb", post_logout_uris: "https://tasks.example.test/" };

async function signedIn(stores = createFakeIssuerAdminStores()) {
  const mounted = mountIssuerAdmin({ stores });
  const browser = issuerAdminBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  return { ...mounted, browser };
}

function refOf(html: string, ref: string, tag = "dd"): string {
  return readInnerMarkup(findElement(html, tag, `data-ref="${ref}"`));
}

function errorOf(html: string, field: string): string {
  return readInnerMarkup(findElement(html, "p", `id="field-${field}-error"`));
}

function valueOf(html: string, field: string): string {
  return readInnerMarkup(findElement(html, "textarea", `name="${field}"`));
}

function client(overrides: Partial<AuthClient>): AuthClient {
  return { ...NOTES, ...overrides };
}

describe("the app listing", () => {
  it("lists every app by slug, linking each to its page", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([client({ id: "01920000-0000-7000-8000-000000000002", slug: "tasks" }), NOTES]));
    const html = await (await browser.get(clients.list.href())).text();
    expect(readAttributeValues(html, "href", 'data-ref="issuer-client-manage"')).toEqual([
      `/admin/clients/${id}`,
      "/admin/clients/01920000-0000-7000-8000-000000000002",
    ]);
  });

  it("offers the next page once a page comes back full, cursored on its last slug", async () => {
    const many = Array.from({ length: 26 }, (_, index) =>
      client({ id: `01920000-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`, slug: `app-${String(index).padStart(2, "0")}` }),
    );
    const { browser } = await signedIn(createFakeIssuerAdminStores(many));
    const first = await (await browser.get(clients.list.href())).text();
    const second = await (await browser.get(`${clients.list.href()}?after=app-24`)).text();
    expect([readAttribute(first, "href", 'data-ref="issuer-client-next"'), findElements(second, "a", 'data-ref="issuer-client-next"')]).toEqual([
      "/admin/clients?after=app-24",
      [],
    ]);
  });

  it("sends a cursor that is not a client slug back to the first page", async () => {
    const { browser } = await signedIn();
    const res = await browser.get(`${clients.list.href()}?after=${encodeURIComponent("' OR 1=1 --")}`);
    expect([res.status, res.headers.get("location")]).toEqual([302, clients.list.href()]);
  });

  it("refuses with the same 409 a slug another app took between the check and the write", async () => {
    const stores = createFakeIssuerAdminStores();
    const conflict = new AuthStoreError("conflict", "clients.create", { constraint: "auth_clients.slug" });
    const { browser } = await signedIn({ ...stores, clients: { ...stores.clients, create: async () => err(conflict) } });
    const res = await browser.submit(clients.new.href(), clients.create.href(), TASKS);
    expect([res.status, errorOf(await res.text(), "slug")]).toEqual([409, "Another app already uses this slug. Choose another."]);
  });

  it("answers 503 when the client store is down", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores(undefined, undefined, "clients"));
    expect((await browser.get(clients.list.href())).status).toBe(503);
  });
});

describe("registering an app", () => {
  it("stores the app with only the hash of a fresh secret, and shows the id and the secret once", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([]));
    const res = await browser.submit(clients.new.href(), clients.create.href(), TASKS);
    const html = await res.text();
    const created = [...stores.clientRows.values()][0];
    const secret = refOf(html, "issuer-client-secret");
    expect([
      res.status,
      res.headers.get("cache-control"),
      refOf(html, "issuer-client-id"),
      created?.secretHash,
      [created?.name, created?.slug, created?.redirectUris, created?.postLogoutUris, created?.previousSecretHash],
      secret.length,
    ]).toEqual([
      200,
      "no-store",
      created?.id,
      await hashClientSecret(secret),
      ["Tasks", "tasks", ["https://tasks.example.test/cb"], ["https://tasks.example.test/"], null],
      43,
    ]);
  });

  it("reads one address per line, dropping blank lines", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([]));
    await browser.submit(clients.new.href(), clients.create.href(), {
      ...TASKS,
      redirect_uris: "https://tasks.example.test/a\r\n\r\n  https://tasks.example.test/b  \r\n",
      post_logout_uris: "",
    });
    const created = [...stores.clientRows.values()][0];
    expect([created?.redirectUris, created?.postLogoutUris]).toEqual([["https://tasks.example.test/a", "https://tasks.example.test/b"], []]);
  });

  it.each([
    ["name", { name: "" }],
    ["slug", { slug: "Tasks App" }],
    ["redirect_uris", { redirect_uris: "" }],
    ["redirect_uris", { redirect_uris: "http://tasks.example.test/cb" }],
    ["redirect_uris", { redirect_uris: "https://tasks.example.test/cb#done" }],
    ["redirect_uris", { redirect_uris: "https://tasks.example.test/cb\nhttps://tasks.example.test/cb" }],
    ["post_logout_uris", { post_logout_uris: "https://user@tasks.example.test/" }],
  ])("refuses a bad %s at the field with 422, keeping what was typed and storing nothing", async (field, change) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([]));
    const typed = { ...TASKS, ...change };
    const res = await browser.submit(clients.new.href(), clients.create.href(), typed);
    const html = await res.text();
    expect([res.status, errorOf(html, field), valueOf(html, "redirect_uris"), stores.clientRows.size]).toEqual([
      422,
      AUTH_ISSUER_FIELD_REFUSALS[field],
      typed.redirect_uris,
      0,
    ]);
  });

  it("refuses a slug another app holds with 409, storing nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(clients.new.href(), clients.create.href(), { ...TASKS, slug: "notes" });
    expect([res.status, errorOf(await res.text(), "slug"), stores.clientRows.size]).toEqual([
      409,
      "Another app already uses this slug. Choose another.",
      1,
    ]);
  });

  it("answers 503 when the client store is down", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([], [], "clients"));
    expect((await browser.submit(clients.new.href(), clients.create.href(), TASKS)).status).toBe(503);
  });
});

describe("one app's page", () => {
  it("shows the app's addresses one per line in their fields", async () => {
    const { browser } = await signedIn(
      createFakeIssuerAdminStores([client({ redirectUris: ["https://a.example.test/cb", "https://b.example.test/cb"] })]),
    );
    const html = await (await browser.get(clients.show.href({ id }))).text();
    expect([valueOf(html, "redirect_uris"), valueOf(html, "post_logout_uris")]).toEqual([
      "https://a.example.test/cb\nhttps://b.example.test/cb",
      "https://notes.example.test/",
    ]);
  });

  it.each([
    ["an unknown id", "01920000-0000-7000-8000-0000000000ff"],
    ["a malformed id", "not-a-uuid"],
  ])("answers 404 for %s", async (_name, unknown) => {
    const { browser } = await signedIn();
    expect((await browser.get(clients.show.href({ id: unknown }))).status).toBe(404);
  });
});

describe("the app page's writes", () => {
  it("replaces both address lists and returns to the app's page", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(clients.show.href({ id }), clients.uris.href({ id }), {
      redirect_uris: "https://notes.example.test/new-cb",
      post_logout_uris: "",
    });
    const held = stores.clientRows.get(id);
    expect([res.status, res.headers.get("location"), held?.redirectUris, held?.postLogoutUris]).toEqual([
      303,
      `/admin/clients/${id}`,
      ["https://notes.example.test/new-cb"],
      [],
    ]);
  });

  it("refuses an address list at its field with 422, keeping what was typed and changing nothing", async () => {
    const { browser, stores } = await signedIn();
    const typed = { redirect_uris: "notes.example.test/cb", post_logout_uris: "" };
    const res = await browser.submit(clients.show.href({ id }), clients.uris.href({ id }), typed);
    const html = await res.text();
    expect([res.status, errorOf(html, "redirect_uris"), valueOf(html, "redirect_uris"), stores.clientRows.get(id)]).toEqual([
      422,
      AUTH_ISSUER_FIELD_REFUSALS.redirect_uris,
      "notes.example.test/cb",
      NOTES,
    ]);
  });

  it("issues a new secret, keeping the old one in the previous slot, and shows it once", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(clients.show.href({ id }), clients.rotate.href({ id }));
    const secret = refOf(await res.text(), "issuer-client-secret");
    const held = stores.clientRows.get(id);
    expect([res.status, held?.secretHash, held?.previousSecretHash]).toEqual([200, await hashClientSecret(secret), NOTES.secretHash]);
  });

  it("refuses a rotation with 409 while the previous secret still works, both stored hashes unchanged, and says why on the page", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([client({ previousSecretHash: new Uint8Array(32).fill(7) })]));
    const stored = () =>
      [stores.clientRows.get(id)?.secretHash, stores.clientRows.get(id)?.previousSecretHash].map((hash) => Uint8Array.from(hash ?? []));
    const before = stored();
    const res = await browser.postWithToken(clients.rotate.href({ id }));
    const html = await res.text();
    expect([res.status, stored(), readAttribute(findElement(html, "button", 'data-ref="issuer-rotate-submit"'), "aria-describedby")]).toEqual([
      409,
      before,
      "issuer-rotate-reason",
    ]);
  });

  it("refuses the second of two rotations sent back to back, so the secret the first moved aside stays accepted", async () => {
    const { browser, stores } = await signedIn();
    const first = await browser.postWithToken(clients.rotate.href({ id }));
    const issued = stores.clientRows.get(id)?.secretHash;
    const second = await browser.postWithToken(clients.rotate.href({ id }));
    const held = stores.clientRows.get(id);
    expect([first.status, second.status, held?.secretHash, held?.previousSecretHash]).toEqual([200, 409, issued, NOTES.secretHash]);
  });

  it("retires the previous secret and returns to the app's page", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([client({ previousSecretHash: new Uint8Array(32).fill(7) })]));
    const res = await browser.submit(clients.show.href({ id }), clients.retire.href({ id }));
    expect([res.status, res.headers.get("location"), stores.clientRows.get(id)?.previousSecretHash]).toEqual([303, `/admin/clients/${id}`, null]);
  });

  it("disables an enabled app and enables a disabled one", async () => {
    const { browser, stores } = await signedIn();
    const disabled = await browser.submit(clients.show.href({ id }), clients.status.href({ id }), { status: "disabled" });
    const stamp = stores.clientRows.get(id)?.disabledAt;
    const enabled = await browser.submit(clients.show.href({ id }), clients.status.href({ id }), { status: "enabled" });
    expect([disabled.status, typeof stamp, enabled.status, stores.clientRows.get(id)?.disabledAt]).toEqual([303, "number", 303, null]);
  });

  it("refuses a status the form never offers with 422, changing nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(clients.show.href({ id }), clients.status.href({ id }), { status: "deleted" });
    expect([res.status, stores.clientRows.get(id)]).toEqual([422, NOTES]);
  });

  it.each([
    ["uris", clients.uris.href({ id: "01920000-0000-7000-8000-0000000000ff" }), { redirect_uris: "https://x.example.test/", post_logout_uris: "" }],
    ["rotate", clients.rotate.href({ id: "01920000-0000-7000-8000-0000000000ff" }), {}],
    ["retire", clients.retire.href({ id: "01920000-0000-7000-8000-0000000000ff" }), {}],
    ["status", clients.status.href({ id: "01920000-0000-7000-8000-0000000000ff" }), { status: "disabled" }],
  ])("answers the %s write to an unknown app with 404", async (_name, action, fields) => {
    const { browser } = await signedIn();
    expect((await browser.postWithToken(action, fields)).status).toBe(404);
  });

  it("answers every write with 503 when the client store is down", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores(undefined, undefined, "clients"));
    const answers = await Promise.all(
      [clients.uris.href({ id }), clients.rotate.href({ id }), clients.retire.href({ id }), clients.status.href({ id })].map(async (action) => [
        (await browser.postWithToken(action, { status: "disabled" })).status,
      ]),
    );
    expect(answers).toEqual([[503], [503], [503], [503]]);
  });
});
