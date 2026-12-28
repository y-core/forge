import { describe, expect, it } from "bun:test";

import { CSRF_FIELD_DEFAULT } from "../../../form/constants";
import { err, ok } from "../../../result/result";
import { findElement, findElements, findTags, readAttribute, readAttributes, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import { hashClientSecret } from "../../clients/secret";
import { AuthStoreError } from "../../errors";
import { AUTH_FORM_MAX_BYTES } from "../../web/actions";
import { issuerDocument, recordingView } from "../front/front.fixture";
import type { AuthClient, AuthClientEvent } from "../types";
import {
  adminRoutes,
  createFakeIssuerAdminStores,
  fixedAda,
  fixedGrace,
  issuerAdminBrowser,
  mountIssuerAdmin,
  NOTES,
  serveWithAndWithout,
} from "./admin.fixture";
import type { IssuerAdminMountOptions } from "./admin.fixture";
import { AUTH_ISSUER_FIELD_REFUSALS, AUTH_ISSUER_FORM_REFUSAL } from "./schemas";
import type { AuthIssuerClientNewViewProps, AuthIssuerClientSecretViewProps, AuthIssuerClientsViewProps, AuthIssuerClientViewProps } from "./types";

const { clients } = adminRoutes;
const id = NOTES.id;

type Browser = ReturnType<typeof issuerAdminBrowser>;

const TASKS = {
  name: "Tasks",
  slug: "tasks",
  redirect_uris: "https://tasks.example.test/cb",
  post_logout_uris: "https://tasks.example.test/",
  access_policy: "invite",
  default_role: "",
};

async function signedIn(stores = createFakeIssuerAdminStores(), adminUsers?: IssuerAdminMountOptions["adminUsers"]) {
  const mounted = mountIssuerAdmin({ stores, adminUsers });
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

function formRefusalsOf(html: string): string[][] {
  return findElements(html, "div", 'data-ref="issuer-form-refusal"').map((alert) => [
    readInnerMarkup(findElement(alert, "div", 'data-slot="alert-title"')),
    readInnerMarkup(findElement(alert, "div", 'data-slot="alert-description"')),
  ]);
}

function fieldErrorsOf(html: string): string[] {
  return findElements(html, "p", 'data-slot="field-error"').map((error) => readInnerMarkup(error));
}

function valueOf(html: string, field: string): string {
  return readInnerMarkup(findElement(html, "textarea", `name="${field}"`));
}

function inputOf(html: string, field: string): string | undefined {
  const [input = ""] = findTags(html, `name="${field}"`);
  return readAttributes(input)["value"];
}

function typedAccessOf(html: string): { readonly checked: string[]; readonly defaultRole: string } {
  const checked = findTags(html, 'name="access_policy"').filter((tag) => "checked" in readAttributes(tag));
  return { checked: checked.map((tag) => readAttribute(tag, "value")), defaultRole: readAttribute(html, "value", 'name="default_role"') };
}

function client(overrides: Partial<AuthClient>): AuthClient {
  return { ...NOTES, ...overrides };
}

const OWN_PAGE = '<main data-view="own">own page</main>';
const INVITE_TYPED = { accessPolicy: "invite", defaultRole: "" };
const LISTED = { redirectUris: "https://notes.example.test/auth/callback", postLogoutUris: "https://notes.example.test/" };

const NOTES_SUMMARY = { id, slug: "notes", name: "Notes", disabledAt: null, access: NOTES.access, roles: [], createdAt: 1, updatedAt: 1 };
const COUNTS = { members: 0, liveSessions: 0 };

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
    expect([res.status, errorOf(html, field), stores.clientRows.size]).toEqual([422, AUTH_ISSUER_FIELD_REFUSALS[field], 0]);
    expect({
      name: inputOf(html, "name"),
      slug: inputOf(html, "slug"),
      redirect_uris: valueOf(html, "redirect_uris"),
      post_logout_uris: valueOf(html, "post_logout_uris"),
    }).toEqual({ name: typed.name, slug: typed.slug, redirect_uris: typed.redirect_uris, post_logout_uris: typed.post_logout_uris });
  });

  it.each([
    {
      name: "an open app, with its default role",
      typed: { access_policy: "open", default_role: "member" },
      access: { policy: "open", defaultRole: "member" },
    },
    {
      name: "an invite app, dropping a role typed beside it",
      typed: { access_policy: "invite", default_role: "member" },
      access: { policy: "invite" },
    },
  ])("stores $name", async ({ typed, access }) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([]));
    const res = await browser.submit(clients.new.href(), clients.create.href(), { ...TASKS, ...typed });
    expect([res.status, [...stores.clientRows.values()].map((created) => created.access)]).toEqual([200, [access]]);
  });

  it.each([
    ["an open app with no default role", "default_role", { access_policy: "open", default_role: "" }],
    ["an open app with an uppercase default role", "default_role", { access_policy: "open", default_role: "Admin" }],
    ["a policy the form never offers", "access_policy", { access_policy: "public", default_role: "member" }],
  ])("refuses %s at %s with 422, keeping what was typed and storing nothing", async (_name, field, typed) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([]));
    const res = await browser.submit(clients.new.href(), clients.create.href(), { ...TASKS, ...typed });
    const html = await res.text();
    const offered = ["invite", "open"].includes(typed.access_policy) ? [typed.access_policy] : [];
    expect([res.status, errorOf(html, field), typedAccessOf(html), valueOf(html, "redirect_uris"), stores.clientRows.size]).toEqual([
      422,
      AUTH_ISSUER_FIELD_REFUSALS[field],
      { checked: offered, defaultRole: typed.default_role },
      TASKS.redirect_uris,
      0,
    ]);
  });

  it("keeps the access typed when refusing a slug another app holds", async () => {
    const { browser } = await signedIn();
    const res = await browser.submit(clients.new.href(), clients.create.href(), {
      ...TASKS,
      slug: "notes",
      access_policy: "open",
      default_role: "member",
    });
    expect([res.status, typedAccessOf(await res.text())]).toEqual([409, { checked: ["open"], defaultRole: "member" }]);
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

  it("answers 503 when only the write fails, storing nothing", async () => {
    const { browser, stores } = await signedIn();
    Object.assign(stores.clients, { create: async () => err(new AuthStoreError("unavailable", "clients.create")) });
    const res = await browser.submit(clients.new.href(), clients.create.href(), TASKS);
    expect([res.status, stores.clientRows.size]).toEqual([503, 1]);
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
    expect([res.status, await res.text(), stores.clientRows.get(id)]).toEqual([422, AUTH_ISSUER_FORM_REFUSAL, NOTES]);
  });

  it("opens an invite app to anyone with an account in the role typed, and returns to the app's page", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(clients.show.href({ id }), clients.access.href({ id }), { access_policy: "open", default_role: "member" });
    expect([res.status, res.headers.get("location"), stores.clientRows.get(id)?.access]).toEqual([
      303,
      `/admin/clients/${id}`,
      { policy: "open", defaultRole: "member" },
    ]);
  });

  it("makes an open app invite only, dropping its default role though one was typed", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([client({ access: { policy: "open", defaultRole: "member" } })]));
    const res = await browser.submit(clients.show.href({ id }), clients.access.href({ id }), { access_policy: "invite", default_role: "member" });
    expect([res.status, res.headers.get("location"), stores.clientRows.get(id)?.access]).toEqual([
      303,
      `/admin/clients/${id}`,
      { policy: "invite" },
    ]);
  });

  it("shows an open app's policy and default role in the access form", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([client({ access: { policy: "open", defaultRole: "member" } })]));
    expect(typedAccessOf(await (await browser.get(clients.show.href({ id }))).text())).toEqual({ checked: ["open"], defaultRole: "member" });
  });

  it("refuses opening an app with no default role at that field with 422, keeping what was typed and changing nothing", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(clients.show.href({ id }), clients.access.href({ id }), { access_policy: "open", default_role: "Admin" });
    const html = await res.text();
    expect([res.status, errorOf(html, "default_role"), typedAccessOf(html), stores.clientRows.get(id)]).toEqual([
      422,
      AUTH_ISSUER_FIELD_REFUSALS.default_role,
      { checked: ["open"], defaultRole: "Admin" },
      NOTES,
    ]);
  });

  it.each([
    {
      name: "the addresses it holds",
      stores: () => createFakeIssuerAdminStores(),
      action: clients.uris.href({ id }),
      fields: { redirect_uris: NOTES.redirectUris.join("\n"), post_logout_uris: NOTES.postLogoutUris.join("\n") },
    },
    {
      name: "the invite access it holds",
      stores: () => createFakeIssuerAdminStores(),
      action: clients.access.href({ id }),
      fields: { access_policy: "invite", default_role: "" },
    },
    {
      name: "the open access and default role it holds",
      stores: () => createFakeIssuerAdminStores([client({ access: { policy: "open", defaultRole: "member" } })]),
      action: clients.access.href({ id }),
      fields: { access_policy: "open", default_role: "member" },
    },
    {
      name: "the roles it lists",
      stores: () => createFakeIssuerAdminStores([client({ roles: ["admin", "member"] })]),
      action: clients.roles.href({ id }),
      fields: { roles: "admin\r\nmember\r\n" },
    },
    {
      name: "the enabled status it holds",
      stores: () => createFakeIssuerAdminStores(),
      action: clients.status.href({ id }),
      fields: { status: "enabled" },
    },
    {
      name: "the disabled status it holds, as a stale tab resubmits",
      stores: () => createFakeIssuerAdminStores([client({ disabledAt: 5 })]),
      action: clients.status.href({ id }),
      fields: { status: "disabled" },
    },
    {
      name: "a retirement where no previous secret is held, as a stale tab resubmits",
      stores: () => createFakeIssuerAdminStores(),
      action: clients.retire.href({ id }),
      fields: {},
    },
  ])("saves $name by writing nothing and returning to the app's page", async ({ stores, action, fields }) => {
    const { browser, stores: held } = await signedIn(stores());
    const before = held.clientRows.get(id);
    const res = await browser.postWithToken(action, fields);
    expect([res.status, res.headers.get("location"), held.stamps, held.clientRows.get(id)]).toEqual([303, `/admin/clients/${id}`, [], before]);
  });

  it.each([
    [
      "an address list it does not hold",
      clients.uris.href({ id }),
      { redirect_uris: "https://notes.example.test/auth/callback", post_logout_uris: "" },
    ],
    ["another default role", clients.access.href({ id }), { access_policy: "open", default_role: "editor" }],
  ])("still writes %s that differs from what the app holds", async (_name, action, fields) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([client({ access: { policy: "open", defaultRole: "member" } })]));
    const res = await browser.postWithToken(action, fields);
    expect([res.status, stores.stamps.length]).toEqual([303, 1]);
  });

  it.each([
    ["uris", clients.uris.href({ id: "01920000-0000-7000-8000-0000000000ff" }), { redirect_uris: "https://x.example.test/", post_logout_uris: "" }],
    ["rotate", clients.rotate.href({ id: "01920000-0000-7000-8000-0000000000ff" }), {}],
    ["retire", clients.retire.href({ id: "01920000-0000-7000-8000-0000000000ff" }), {}],
    ["status", clients.status.href({ id: "01920000-0000-7000-8000-0000000000ff" }), { status: "disabled" }],
    ["access", clients.access.href({ id: "01920000-0000-7000-8000-0000000000ff" }), { access_policy: "open", default_role: "member" }],
    ["roles", clients.roles.href({ id: "01920000-0000-7000-8000-0000000000ff" }), { roles: "member" }],
  ])("answers the %s write to an unknown app with 404", async (_name, action, fields) => {
    const { browser } = await signedIn();
    expect((await browser.postWithToken(action, fields)).status).toBe(404);
  });

  it("answers every write with 503 when the client store is down", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores(undefined, undefined, "clients"));
    const answers = await Promise.all(
      [
        clients.uris.href({ id }),
        clients.rotate.href({ id }),
        clients.retire.href({ id }),
        clients.status.href({ id }),
        clients.access.href({ id }),
        clients.roles.href({ id }),
      ].map(async (action) => [(await browser.postWithToken(action, { status: "disabled", access_policy: "invite", default_role: "" })).status]),
    );
    expect(answers).toEqual([[503], [503], [503], [503], [503], [503]]);
  });

  const WRITES = [
    ["setUris", clients.uris, { redirect_uris: "https://moved.example.test/cb", post_logout_uris: "" }],
    ["rotateSecret", clients.rotate, {}],
    ["retirePreviousSecret", clients.retire, {}],
    ["setDisabled", clients.status, { status: "disabled" }],
    ["setAccess", clients.access, { access_policy: "open", default_role: "member" }],
    ["setRoles", clients.roles, { roles: "member" }],
  ] as const;

  const GONE = {
    setUris: false,
    rotateSecret: "not-found",
    retirePreviousSecret: false,
    setDisabled: false,
    setAccess: "not-found",
    setRoles: { status: "not-found" },
  };

  it.each(WRITES)("answers 503 when %s alone fails, and 404 when the app went away before it, changing no row", async (method, route, fields) => {
    const statuses = [];
    for (const answer of [err(new AuthStoreError("unavailable", method)), ok(GONE[method])]) {
      const held = { ...NOTES, previousSecretHash: method === "retirePreviousSecret" ? new Uint8Array(32) : null };
      const { browser, stores } = await signedIn(createFakeIssuerAdminStores([held]));
      Object.assign(stores.clients, { [method]: async () => answer });
      const res = await browser.submit(clients.show.href({ id }), route.href({ id }), fields);
      statuses.push([res.status, stores.clientRows.get(id) === held]);
    }
    expect(statuses).toEqual([
      [503, true],
      [404, true],
    ]);
  });

  it.each<[string, Partial<Pick<AuthClient, "redirectUris" | "postLogoutUris">>]>([
    ["the sign-in addresses", { redirectUris: ["https://moved.example.test/cb"] }],
    ["the sign-out addresses", { postLogoutUris: ["https://moved.example.test/"] }],
    ["an address added after those held", { redirectUris: [...NOTES.redirectUris, "https://moved.example.test/cb"] }],
  ])("writes a change to %s alone, and writes nothing for the addresses already held", async (_name, change) => {
    const { browser, stores } = await signedIn();
    const wanted = { redirectUris: NOTES.redirectUris, postLogoutUris: NOTES.postLogoutUris, ...change };
    const send = (uris: Pick<AuthClient, "redirectUris" | "postLogoutUris">) =>
      browser.submit(clients.show.href({ id }), clients.uris.href({ id }), {
        redirect_uris: uris.redirectUris.join("\n"),
        post_logout_uris: uris.postLogoutUris.join("\n"),
      });
    const unchanged = [(await send({ redirectUris: NOTES.redirectUris, postLogoutUris: NOTES.postLogoutUris })).status, stores.stamps.length];
    const changed = [(await send(wanted)).status, stores.stamps.length];
    expect({ unchanged, changed, held: stores.clientRows.get(id) }).toMatchObject({ unchanged: [303, 0], changed: [303, 1], held: wanted });
  });
});

function offeredOf(html: string, field: string): { readonly offered: string[]; readonly selected: string[] } {
  const options = findTags(findElement(html, "select", `name="${field}"`), 'data-slot="select-option"');
  const valuesOf = (tags: readonly string[]) => tags.map((tag) => readAttribute(tag, "value"));
  return { offered: valuesOf(options), selected: valuesOf(options.filter((tag) => "selected" in readAttributes(tag))) };
}

describe("the roles an app knows", () => {
  const show = clients.show.href({ id });
  const LISTING = client({ roles: ["admin", "member"] });

  it("saves the roles typed one per line, dropping blank lines, and returns to the app's page", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.submit(show, clients.roles.href({ id }), { roles: " admin \r\n\r\nmember" });
    expect([res.status, res.headers.get("location"), stores.clientRows.get(id)?.roles]).toEqual([303, show, ["admin", "member"]]);
  });

  it("empties the list, so the app accepts any role again", async () => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([LISTING]));
    const res = await browser.submit(show, clients.roles.href({ id }), { roles: "" });
    expect([res.status, stores.clientRows.get(id)?.roles]).toEqual([303, []]);
  });

  it.each([
    ["an uppercase role", "Admin"],
    ["a role named twice", "admin\nadmin"],
    ["more roles than an app lists", Array.from({ length: 21 }, (_, index) => `role-${index}`).join("\n")],
  ])("refuses %s at the field with 422, keeping what was typed and changing nothing", async (_name, typed) => {
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([LISTING]));
    const res = await browser.submit(show, clients.roles.href({ id }), { roles: typed });
    const html = await res.text();
    expect([res.status, errorOf(html, "roles"), valueOf(html, "roles"), stores.clientRows.get(id)]).toEqual([
      422,
      AUTH_ISSUER_FIELD_REFUSALS.roles,
      typed,
      LISTING,
    ]);
  });

  it("refuses a list leaving out a role a grant or the default holds with 409, naming each and keeping what was typed", async () => {
    const open = client({ access: { policy: "open", defaultRole: "member" } });
    const held = { userId: fixedGrace.id, clientId: id, role: "editor", createdAt: 1, updatedAt: 1 };
    const { browser, stores } = await signedIn(createFakeIssuerAdminStores([open], [held]));
    const res = await browser.submit(show, clients.roles.href({ id }), { roles: "admin" });
    const html = await res.text();
    expect([res.status, errorOf(html, "roles"), valueOf(html, "roles"), stores.clientRows.get(id)]).toEqual([
      409,
      "Still in use, by someone with access, a pending invitation or the default role: editor, member. Keep each one, or change who holds it first.",
      "admin",
      open,
    ]);
  });

  it("refuses a list leaving out a role only a pending invitation holds with 409", async () => {
    const invitation = { clientId: id, email: "new@example.test", adminId: null, createdAt: 1, expiresAt: Number.MAX_SAFE_INTEGER };
    const invited = { ...invitation, id: fixedGrace.id, role: "viewer" };
    const { browser } = await signedIn(createFakeIssuerAdminStores([LISTING], [], null, [], [invited]));
    const res = await browser.submit(show, clients.roles.href({ id }), { roles: "admin" });
    expect([res.status, errorOf(await res.text(), "roles")]).toEqual([
      409,
      "Still in use, by someone with access, a pending invitation or the default role: viewer. Keep each one, or change who holds it first.",
    ]);
  });

  it("offers the default role from the list, or none, and as text while the list is empty", async () => {
    const listing = await signedIn(createFakeIssuerAdminStores([client({ ...LISTING, access: { policy: "open", defaultRole: "member" } })]));
    const invite = await signedIn(createFakeIssuerAdminStores([LISTING]));
    const any = await signedIn();
    const pageOf = async ({ browser }: { readonly browser: Browser }) => (await browser.get(show)).text();
    expect([
      offeredOf(await pageOf(listing), "default_role"),
      offeredOf(await pageOf(invite), "default_role"),
      findElements(await pageOf(any), "select", 'name="default_role"'),
      inputOf(await pageOf(any), "default_role"),
    ]).toEqual([{ offered: ["", "admin", "member"], selected: ["member"] }, { offered: ["", "admin", "member"], selected: [""] }, [], ""]);
  });

  it("refuses a default role the app does not list with 409, showing the list as it stands when the write ran", async () => {
    const stores = createFakeIssuerAdminStores();
    const { setAccess } = stores.clients;
    const edited = {
      ...stores.clients,
      setAccess: (...args: Parameters<typeof setAccess>) => {
        stores.clientRows.set(id, LISTING);
        return setAccess(...args);
      },
    };
    const { browser } = await signedIn({ ...stores, clients: edited });
    const res = await browser.submit(show, clients.access.href({ id }), { access_policy: "open", default_role: "editor" });
    const html = await res.text();
    expect([res.status, errorOf(html, "default_role"), offeredOf(html, "default_role"), stores.clientRows.get(id)]).toEqual([
      409,
      "Notes does not list that role. It lists admin, member.",
      { offered: ["", "admin", "member"], selected: [""] },
      LISTING,
    ]);
  });

  it("answers 503 when the app cannot be read back after a refused default role, and 404 when it went", async () => {
    const statuses = [];
    for (const answer of [err(new AuthStoreError("unavailable", "clients.findById")), ok(null)]) {
      const stores = createFakeIssuerAdminStores([LISTING]);
      const setAccess = async () => {
        Object.assign(stores.clients, { findById: async () => answer });
        return ok("role-unlisted" as const);
      };
      const { browser } = await signedIn({ ...stores, clients: Object.assign(stores.clients, { setAccess }) });
      statuses.push((await browser.submit(show, clients.access.href({ id }), { access_policy: "open", default_role: "admin" })).status);
    }
    expect(statuses).toEqual([503, 404]);
  });
});

describe("the counts and dates of an app", () => {
  const counts = async (_at: number, ids: readonly string[]) => ok(new Map(ids.map((app) => [app, { members: 3, liveSessions: 2 }])));
  const countsOf = (html: string, tag: string) =>
    ["issuer-client-members-count", "issuer-client-sessions-count"].map((ref) => readInnerMarkup(findElement(html, tag, `data-ref="${ref}"`)));

  it("shows the members and live sessions on the listing and the app's page, which links each, and dates the app", async () => {
    const stores = createFakeIssuerAdminStores([client({ createdAt: Date.UTC(2026, 0, 2, 9), updatedAt: Date.UTC(2026, 0, 3, 10) })]);
    const { browser } = await signedIn({ ...stores, console: { ...stores.console, countClients: counts } });
    const listing = await (await browser.get(clients.list.href())).text();
    const page = await (await browser.get(clients.show.href({ id }))).text();
    expect({
      listing: countsOf(listing, "td"),
      page: countsOf(page, "a"),
      links: ["issuer-client-members-count", "issuer-client-sessions-count"].map((ref) => readAttribute(page, "href", `data-ref="${ref}"`)),
      dates: ["issuer-client-created", "issuer-client-updated"].map((ref) => readAttribute(page, "datetime", `data-ref="${ref}"`)),
    }).toEqual({
      listing: ["3", "2"],
      page: ["3", "2"],
      links: [`/admin/clients/${id}/members`, `/admin/sessions?app=${id}`],
      dates: ["2026-01-02T09:00:00.000Z", "2026-01-03T10:00:00.000Z"],
    });
  });

  it.each([
    { liveSessions: 1000, shown: "1000" },
    { liveSessions: 1001, shown: "1000+" },
  ])("shows $liveSessions counted live sessions as $shown on the listing and the app's page", async ({ liveSessions, shown }) => {
    const stores = createFakeIssuerAdminStores();
    const countClients = async (_at: number, ids: readonly string[]) => ok(new Map(ids.map((app) => [app, { members: 1001, liveSessions }])));
    const { browser } = await signedIn({ ...stores, console: { ...stores.console, countClients } });
    const listing = await (await browser.get(clients.list.href())).text();
    const page = await (await browser.get(clients.show.href({ id }))).text();
    expect([countsOf(listing, "td"), countsOf(page, "a")]).toEqual([
      ["1001", shown],
      ["1001", shown],
    ]);
  });

  it("answers 503 on both pages when the counts cannot be read", async () => {
    const stores = createFakeIssuerAdminStores();
    const down = async () => err(new AuthStoreError("unavailable", "console.countClients"));
    const { browser } = await signedIn({ ...stores, console: { ...stores.console, countClients: down } });
    expect([(await browser.get(clients.list.href())).status, (await browser.get(clients.show.href({ id }))).status]).toEqual([503, 503]);
  });
});

describe("options.views on the app pages", () => {
  // Disabled and holding a previous secret, so a summary passing those through is told apart from one defaulting them.
  const RETIRING = client({ disabledAt: 5, previousSecretHash: new Uint8Array(32).fill(7), createdAt: 2, updatedAt: 6 });
  const RETIRING_SUMMARY = { id, slug: "notes", name: "Notes", disabledAt: 5, access: NOTES.access, roles: [], createdAt: 2, updatedAt: 6 };

  it("hands clients exactly the summaries, the cursor, the routes and the icon, under the default page's 200 and headers", async () => {
    const page = recordingView<AuthIssuerClientsViewProps>();
    const served = await serveWithAndWithout(
      { clients: page.View },
      (browser) => browser.get(clients.list.href()),
      () => createFakeIssuerAdminStores([RETIRING]),
    );
    expect({
      head: served.own.head,
      body: served.own.body,
      keys: Object.keys(page.seen[0] ?? {}).sort(),
      seen: page.seen,
      defaultRendered: served.fallback.refs.includes("issuer-client-manage"),
    }).toStrictEqual({
      head: { ...served.fallback.head, status: 200 },
      body: issuerDocument("Apps", OWN_PAGE),
      keys: ["clients", "icon", "nextCursor", "routes"],
      seen: [{ clients: [{ ...RETIRING_SUMMARY, ...COUNTS }], nextCursor: null, routes: adminRoutes, icon: served.web.icon }],
      defaultRendered: true,
    });
  });

  it.each([
    {
      name: "the blank form",
      status: 200,
      drive: (browser: Browser) => browser.get(clients.new.href()),
      values: { name: "", slug: "", redirectUris: "", postLogoutUris: "", ...INVITE_TYPED },
      fieldError: null,
    },
    {
      name: "a slug another app holds, refused",
      status: 409,
      drive: (browser: Browser) => browser.postWithToken(clients.create.href(), { ...TASKS, slug: "notes" }),
      values: { name: "Tasks", slug: "notes", redirectUris: TASKS.redirect_uris, postLogoutUris: TASKS.post_logout_uris, ...INVITE_TYPED },
      fieldError: { field: "slug", message: "Another app already uses this slug. Choose another." },
    },
  ])("hands clientNew exactly its props for $name, under the default page's $status and headers", async ({ status, drive, values, fieldError }) => {
    const page = recordingView<AuthIssuerClientNewViewProps>();
    const served = await serveWithAndWithout({ clientNew: page.View }, drive);
    expect({
      head: served.own.head,
      body: served.own.body,
      keys: Object.keys(page.seen[0] ?? {}).sort(),
      seen: page.seen,
      stored: served.stores.clientRows.size,
      defaultRendered: served.fallback.refs.includes("issuer-client-create"),
    }).toStrictEqual({
      head: { ...served.fallback.head, status },
      body: issuerDocument("Register an app", OWN_PAGE),
      keys: ["csrfToken", "fieldError", "icon", "routes", "values"],
      seen: [{ values, fieldError, csrfToken: expect.any(String), routes: adminRoutes, icon: served.web.icon }],
      stored: 1,
      defaultRendered: true,
    });
  });

  it.each([
    {
      name: "a registration",
      drive: (browser: Browser) => browser.postWithToken(clients.create.href(), TASKS),
      stores: () => createFakeIssuerAdminStores([]),
      slug: "tasks",
      rotated: false,
    },
    {
      name: "a rotation",
      drive: (browser: Browser) => browser.postWithToken(clients.rotate.href({ id })),
      stores: undefined,
      slug: "notes",
      rotated: true,
    },
  ])(
    "hands clientSecret the summary and the one secret the store holds the hash of after $name, under the default page's 200 and headers",
    async ({ drive, stores, slug, rotated }) => {
      const page = recordingView<AuthIssuerClientSecretViewProps>();
      const served = await serveWithAndWithout({ clientSecret: page.View }, drive, stores);
      const held = [...served.stores.clientRows.values()].find((row) => row.slug === slug);
      const secret = page.seen[0]?.secret ?? "";
      expect({
        head: served.own.head,
        body: served.own.body,
        keys: Object.keys(page.seen[0] ?? {}).sort(),
        seen: page.seen,
        hash: held?.secretHash,
        defaultRendered: served.fallback.refs.includes("issuer-client-secret"),
      }).toStrictEqual({
        head: { ...served.fallback.head, status: 200 },
        body: issuerDocument("Client secret", OWN_PAGE),
        keys: ["client", "icon", "rotated", "routes", "secret"],
        seen: [
          {
            client: {
              id: held?.id,
              slug,
              name: held?.name,
              disabledAt: null,
              access: NOTES.access,
              roles: [],
              createdAt: held?.createdAt,
              updatedAt: rotated ? NOTES.updatedAt : held?.updatedAt,
            },
            secret,
            rotated,
            routes: adminRoutes,
            icon: served.web.icon,
          },
        ],
        hash: await hashClientSecret(secret),
        defaultRendered: true,
      });
    },
  );

  it.each([
    {
      name: "the page",
      status: 200,
      drive: (browser: Browser) => browser.get(clients.show.href({ id })),
      row: NOTES,
      summary: NOTES_SUMMARY,
      values: LISTED,
      previousSecretLive: false,
      fieldError: null,
    },
    {
      name: "a second rotation while the previous secret works, refused",
      status: 409,
      drive: (browser: Browser) => browser.postWithToken(clients.rotate.href({ id })),
      row: RETIRING,
      summary: RETIRING_SUMMARY,
      values: LISTED,
      previousSecretLive: true,
      fieldError: null,
    },
    {
      name: "a bad address list, refused",
      status: 422,
      drive: (browser: Browser) =>
        browser.postWithToken(clients.uris.href({ id }), { redirect_uris: "notes.example.test/cb", post_logout_uris: "" }),
      row: NOTES,
      summary: NOTES_SUMMARY,
      values: { redirectUris: "notes.example.test/cb", postLogoutUris: "" },
      previousSecretLive: false,
      fieldError: { field: "redirect_uris", message: AUTH_ISSUER_FIELD_REFUSALS.redirect_uris },
    },
  ])(
    "hands client exactly its props for $name, under the default page's $status and headers, changing no row",
    async ({ status, drive, row, summary, values, previousSecretLive, fieldError }) => {
      const page = recordingView<AuthIssuerClientViewProps>();
      const served = await serveWithAndWithout({ client: page.View }, drive, () => createFakeIssuerAdminStores([row]));
      const token = expect.any(String);
      expect({
        head: served.own.head,
        body: served.own.body,
        keys: Object.keys(page.seen[0] ?? {}).sort(),
        seen: page.seen,
        held: served.stores.clientRows.get(id),
        defaultRendered: served.fallback.refs.includes("issuer-uris-submit"),
      }).toStrictEqual({
        head: { ...served.fallback.head, status },
        body: issuerDocument("Notes", OWN_PAGE),
        keys: ["access", "client", "fieldError", "history", "historyCursor", "icon", "previousSecretLive", "roles", "routes", "tokens", "values"],
        seen: [
          {
            client: { ...summary, ...COUNTS },
            values,
            access: INVITE_TYPED,
            roles: "",
            previousSecretLive,
            fieldError,
            tokens: { uris: token, rotate: token, retire: token, status: token, access: token, roles: token },
            history: [],
            historyCursor: null,
            routes: adminRoutes,
            icon: served.web.icon,
          },
        ],
        held: row,
        defaultRendered: true,
      });
    },
  );

  it("hands client one page of history, each event beside the addresses it names, and the cursor to the older changes", async () => {
    const page = recordingView<AuthIssuerClientViewProps>();
    const events: AuthClientEvent[] = Array.from({ length: 26 }, (_, index) => ({
      id: `01920000-0000-7000-8000-0000000e${String(index + 1).padStart(4, "0")}`,
      clientId: id,
      userId: index === 25 ? fixedGrace.id : null,
      adminId: fixedAda.id,
      action: index === 25 ? "grant-added" : "client-updated",
      at: 1_000 + index,
    }));
    await serveWithAndWithout(
      { client: page.View },
      (browser) => browser.get(clients.show.href({ id })),
      () => createFakeIssuerAdminStores([NOTES], [], null, events),
    );
    const seen = page.seen[0];
    expect({ shown: seen?.history.length, newest: seen?.history[0], oldest: seen?.history.at(-1)?.event.id, cursor: seen?.historyCursor }).toEqual({
      shown: 25,
      newest: { event: events[25], adminEmail: "ada@example.com", userEmail: "grace@example.com" },
      oldest: events[1]?.id,
      cursor: events[1]?.id,
    });
  });

  it("accepts the address-form token handed to the client override, and refuses that token on the rotation form", async () => {
    const page = recordingView<AuthIssuerClientViewProps>();
    const { browser, stores } = await serveWithAndWithout({ client: page.View }, (served) => served.get(clients.show.href({ id })));
    const uris = page.seen[0]?.tokens.uris ?? "";
    const misused = await browser.post(clients.rotate.href({ id }), { [CSRF_FIELD_DEFAULT]: uris });
    const accepted = await browser.post(clients.uris.href({ id }), {
      [CSRF_FIELD_DEFAULT]: uris,
      redirect_uris: "https://notes.example.test/new-cb",
      post_logout_uris: "",
    });
    expect([misused.status, accepted.status, accepted.headers.get("location"), stores.clientRows.get(id)?.redirectUris]).toEqual([
      403,
      303,
      `/admin/clients/${id}`,
      ["https://notes.example.test/new-cb"],
    ]);
  });
});

describe("a body over the auth form cap sent with a header CSRF token", () => {
  const FIELD_ERROR = { field: "", message: "That form was too large to read. Try again." };

  it("refuses the status form with 413 and the form refusal, changing no row", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.postSizedWithHeaderToken(clients.status.href({ id }), { status: "disabled" });
    expect([res.status, await res.text(), stores.clientRows.get(id)]).toEqual([413, "That form was too large to read. Try again.", NOTES]);
  });

  it("hands clientNew empty values and the too-large refusal under 413, registering nothing", async () => {
    const page = recordingView<AuthIssuerClientNewViewProps>();
    const served = await serveWithAndWithout({ clientNew: page.View }, (browser) => browser.postSizedWithHeaderToken(clients.create.href(), TASKS));
    expect({ head: served.own.head, body: served.own.body, seen: page.seen, stored: served.stores.clientRows.size }).toStrictEqual({
      head: { ...served.fallback.head, status: 413 },
      body: issuerDocument("Register an app", OWN_PAGE),
      seen: [
        {
          values: { name: "", slug: "", redirectUris: "", postLogoutUris: "", accessPolicy: "", defaultRole: "" },
          fieldError: FIELD_ERROR,
          csrfToken: expect.any(String),
          routes: adminRoutes,
          icon: served.web.icon,
        },
      ],
      stored: 1,
    });
  });

  it.each([
    {
      name: "the address form",
      drive: (browser: Browser) =>
        browser.postSizedWithHeaderToken(clients.uris.href({ id }), { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "" }),
      values: { redirectUris: "", postLogoutUris: "" },
      access: INVITE_TYPED,
    },
    {
      name: "the access form",
      drive: (browser: Browser) => browser.postSizedWithHeaderToken(clients.access.href({ id }), { access_policy: "open", default_role: "member" }),
      values: LISTED,
      access: { accessPolicy: "", defaultRole: "" },
    },
  ])("hands client the too-large refusal for $name under 413, changing no row", async ({ drive, values, access }) => {
    const page = recordingView<AuthIssuerClientViewProps>();
    const served = await serveWithAndWithout({ client: page.View }, drive);
    const token = expect.any(String);
    expect({ head: served.own.head, body: served.own.body, seen: page.seen, held: served.stores.clientRows.get(id) }).toStrictEqual({
      head: { ...served.fallback.head, status: 413 },
      body: issuerDocument("Notes", OWN_PAGE),
      seen: [
        {
          client: { ...NOTES_SUMMARY, ...COUNTS },
          values,
          access,
          roles: "",
          previousSecretLive: false,
          fieldError: FIELD_ERROR,
          tokens: { uris: token, rotate: token, retire: token, status: token, access: token, roles: token },
          history: [],
          historyCursor: null,
          routes: adminRoutes,
          icon: served.web.icon,
        },
      ],
      held: NOTES,
    });
  });

  it.each([
    {
      name: "the registration form",
      page: () => createFakeIssuerAdminStores([]),
      drive: (b: Browser) => b.postSizedWithHeaderToken(clients.create.href(), TASKS),
    },
    {
      name: "the address form",
      page: () => createFakeIssuerAdminStores(),
      drive: (b: Browser) =>
        b.postSizedWithHeaderToken(clients.uris.href({ id }), { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "" }),
    },
    {
      name: "the access form",
      page: () => createFakeIssuerAdminStores(),
      drive: (b: Browser) => b.postSizedWithHeaderToken(clients.access.href({ id }), { access_policy: "open", default_role: "member" }),
    },
  ])("shows the too-large refusal on the default page above $name under 413, beside no field", async ({ page, drive }) => {
    const { browser } = await signedIn(page());
    const res = await drive(browser);
    const html = await res.text();
    expect([res.status, formRefusalsOf(html), fieldErrorsOf(html)]).toEqual([
      413,
      [["That change was refused", "That form was too large to read. Try again."]],
      [],
    ]);
  });

  it("accepts a status body exactly at the cap", async () => {
    const { browser, stores } = await signedIn();
    const res = await browser.postSizedWithHeaderToken(clients.status.href({ id }), { status: "disabled" }, AUTH_FORM_MAX_BYTES);
    expect([res.status, stores.clientRows.get(id)?.disabledAt !== null]).toEqual([303, true]);
  });
});

describe("a submission naming a field its form never declared", () => {
  it.each([
    {
      name: "the registration form",
      page: clients.new.href(),
      action: clients.create.href(),
      typed: { ...TASKS, nickname: "Ada" },
      stores: () => createFakeIssuerAdminStores([]),
    },
    {
      name: "the address form",
      page: clients.show.href({ id }),
      action: clients.uris.href({ id }),
      typed: { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "", nickname: "Ada" },
      stores: () => createFakeIssuerAdminStores(),
    },
    {
      name: "the access form",
      page: clients.show.href({ id }),
      action: clients.access.href({ id }),
      typed: { access_policy: "open", default_role: "member", nickname: "Ada" },
      stores: () => createFakeIssuerAdminStores(),
    },
    {
      name: "the address form, naming the registration form's slug",
      page: clients.show.href({ id }),
      action: clients.uris.href({ id }),
      typed: { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "", slug: "Not A Slug" },
      stores: () => createFakeIssuerAdminStores(),
    },
    {
      name: "the address form, naming the access form's access_policy",
      page: clients.show.href({ id }),
      action: clients.uris.href({ id }),
      typed: { redirect_uris: "https://notes.example.test/cb", post_logout_uris: "", access_policy: "nobody" },
      stores: () => createFakeIssuerAdminStores(),
    },
  ])(
    "shows the form refusal on the default page above $name under 422, beside no field, changing no row",
    async ({ page, action, typed, stores }) => {
      const mounted = await signedIn(stores());
      const before = [...mounted.stores.clientRows.values()];
      const res = await mounted.browser.submit(page, action, typed);
      const html = await res.text();
      expect([res.status, formRefusalsOf(html), fieldErrorsOf(html), [...mounted.stores.clientRows.values()]]).toEqual([
        422,
        [["That change was refused", "We could not read that form. Reload the page and try again."]],
        [],
        before,
      ]);
    },
  );

  it("shows a refusal on a declared field beside that field alone, with no form-level alert", async () => {
    const { browser } = await signedIn();
    const res = await browser.submit(clients.show.href({ id }), clients.access.href({ id }), { access_policy: "open", default_role: "" });
    const html = await res.text();
    expect([res.status, formRefusalsOf(html), fieldErrorsOf(html)]).toEqual([422, [], [AUTH_ISSUER_FIELD_REFUSALS.default_role]]);
  });
});

describe("who each write is stamped with", () => {
  const RETIRING = client({ previousSecretHash: new Uint8Array(32).fill(7) });

  it.each([
    { name: "a registration", stores: () => createFakeIssuerAdminStores([]), drive: (b: Browser) => b.postWithToken(clients.create.href(), TASKS) },
    {
      name: "an address change",
      stores: () => createFakeIssuerAdminStores(),
      drive: (b: Browser) =>
        b.postWithToken(clients.uris.href({ id }), { redirect_uris: "https://notes.example.test/new-cb", post_logout_uris: "" }),
    },
    { name: "a rotation", stores: () => createFakeIssuerAdminStores(), drive: (b: Browser) => b.postWithToken(clients.rotate.href({ id })) },
    {
      name: "a retirement",
      stores: () => createFakeIssuerAdminStores([RETIRING]),
      drive: (b: Browser) => b.postWithToken(clients.retire.href({ id })),
    },
    {
      name: "a disable",
      stores: () => createFakeIssuerAdminStores(),
      drive: (b: Browser) => b.postWithToken(clients.status.href({ id }), { status: "disabled" }),
    },
    {
      name: "a change of roles",
      stores: () => createFakeIssuerAdminStores(),
      drive: (b: Browser) => b.postWithToken(clients.roles.href({ id }), { roles: "member" }),
    },
    {
      name: "an access change",
      stores: () => createFakeIssuerAdminStores(),
      drive: (b: Browser) => b.postWithToken(clients.access.href({ id }), { access_policy: "open", default_role: "member" }),
    },
  ])("stamps $name with the admitted administrator's id and the request's time", async ({ stores, drive }) => {
    const { browser, stores: held } = await signedIn(stores());
    const before = Date.now();
    const res = await drive(browser);
    const after = Date.now();
    expect([res.status < 400, held.stamps.map(({ at, adminId }) => ({ adminId, now: at >= before && at <= after }))]).toEqual([
      true,
      [{ adminId: fixedAda.id, now: true }],
    ]);
  });
});

describe("an app's history", () => {
  const REMOVED_ADMIN = "01920000-0000-7000-8000-0000000000ad";
  const DELETED_USER = "01920000-0000-7000-8000-0000000000de";
  const JAN_2 = Date.UTC(2026, 0, 2, 9);
  const show = clients.show.href({ id });

  function event(serial: number, overrides: Partial<AuthClientEvent> = {}): AuthClientEvent {
    const eventId = `01920000-0000-7000-8000-${String(serial).padStart(12, "0")}`;
    return { id: eventId, clientId: id, userId: null, adminId: null, action: "client-updated", at: JAN_2, ...overrides };
  }

  function historyOf(html: string): string[][] {
    return findElements(html, "li", 'data-ref="issuer-client-event"').map((entry) =>
      findElements(entry, "span").map((span) => readInnerMarkup(span)),
    );
  }

  const on = (day: string) => `<time datetime="2026-01-${day}T09:00:00.000Z" class="tabular-nums">2026-01-${day}</time>`;

  it("lists each change newest first, naming the administrator or the system, and the account a grant change is about", async () => {
    const events = [
      event(1, { action: "client-created", adminId: fixedAda.id }),
      event(2, { action: "grant-auto", userId: fixedGrace.id, at: JAN_2 + 86_400_000 }),
      event(3, { action: "grant-revoked", userId: DELETED_USER, adminId: REMOVED_ADMIN, at: JAN_2 + 2 * 86_400_000 }),
    ];
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES], [], null, events));
    const res = await browser.get(show);
    expect([res.status, historyOf(await res.text())]).toEqual([
      200,
      [
        ["Access revoked", "a deleted account", `${on("04")} by a removed administrator`],
        ["Access granted on first sign-in", "grace@example.com", `${on("03")} by the system`],
        ["Registered", `${on("02")} by ada@example.com`],
      ],
    ]);
  });

  it("offers the older changes once a page comes back full, cursored on its oldest event, and none on the last page", async () => {
    const events = Array.from({ length: 26 }, (_, index) => event(index + 1));
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES], [], null, events));
    const first = await (await browser.get(show)).text();
    const second = await (await browser.get(`${show}?after=${event(2).id}`)).text();
    expect([
      historyOf(first).length,
      readAttribute(first, "href", 'data-ref="issuer-client-history-next"'),
      historyOf(second).length,
      findElements(second, "a", 'data-ref="issuer-client-history-next"'),
    ]).toEqual([25, `${show}?after=${event(2).id}`, 1, []]);
  });

  it("reads the page the cursor names, a page at a time", async () => {
    const stores = createFakeIssuerAdminStores();
    const asked: unknown[] = [];
    const counted = {
      ...stores,
      events: {
        ...stores.events,
        listByClient: (...args: Parameters<typeof stores.events.listByClient>) => (asked.push(args), stores.events.listByClient(...args)),
      },
    };
    const { browser } = await signedIn(counted);
    const cursor = event(9).id;
    await browser.get(show);
    await browser.get(`${show}?after=${cursor}`);
    expect(asked).toEqual([
      [id, { limit: 25 }],
      [id, { limit: 25, after: cursor }],
    ]);
  });

  it("sends a cursor that is not an event id back to the page with none, reading no history", async () => {
    const stores = createFakeIssuerAdminStores();
    let reads = 0;
    const counted = {
      ...stores,
      events: {
        ...stores.events,
        listByClient: (...args: Parameters<typeof stores.events.listByClient>) => (reads++, stores.events.listByClient(...args)),
      },
    };
    const { browser } = await signedIn(counted);
    const res = await browser.get(`${show}?after=${encodeURIComponent("' OR 1=1 --")}`);
    expect([res.status, res.headers.get("location"), reads]).toEqual([302, show, 0]);
  });

  it("answers 503 when the history cannot be read", async () => {
    const { browser } = await signedIn(createFakeIssuerAdminStores([NOTES], [], "events"));
    const res = await browser.get(show);
    expect([res.status, await res.text()]).toEqual([503, "Service Unavailable"]);
  });

  it("answers 503 when an address the history names cannot be read, and renders when the history names nobody", async () => {
    const down = { findByIds: async () => err(new AuthStoreError("unavailable", "adminUsers.findByIds")) };
    const named = await signedIn(createFakeIssuerAdminStores([NOTES], [], null, [event(1, { adminId: fixedAda.id })]), down);
    const nobody = await signedIn(createFakeIssuerAdminStores([NOTES], [], null, [event(1)]), down);
    const refused = await named.browser.get(show);
    const rendered = await nobody.browser.get(show);
    expect([refused.status, await refused.text(), rendered.status, historyOf(await rendered.text())]).toEqual([
      503,
      "Service Unavailable",
      200,
      [["Return addresses changed", `${on("02")} by the system`]],
    ]);
  });
});
