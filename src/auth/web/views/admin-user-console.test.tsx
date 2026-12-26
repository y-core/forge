/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthSessionRecord, AuthUser } from "../../types";
import { AUTH_COPY, FACTOR_LABEL } from "../content";
import { createAuthPaths } from "../paths";
import { defineAdminRoutes } from "../routes";
import { attrOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf, textOf } from "../web.fixture";
import { AdminUserEditView, AUTH_ADMIN_USER_EDIT_ID } from "./admin-user-edit";
import type { AdminUserConsole, AdminUserEditViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const fixedAdmin = createAuthPaths(defineAdminRoutes("/admin"));

const CREATED_AT = 1735689600000;

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u1",
    email: "ada@example.com",
    emailKey: "ada@example.com",
    emailVerifiedAt: CREATED_AT,
    isAdmin: true,
    deactivatedAt: null,
    webauthnId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

function account(props: Partial<AdminUserEditViewProps> = {}) {
  return render(
    <AdminUserEditView
      user={user()}
      lastAdmin={false}
      self={false}
      outcome={null}
      paths={fixedAdmin}
      csrfToken='csrf-1'
      removeToken='csrf-2'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("AdminUserConsoleSections on the account page", () => {
  const session = (id: string, device: string | null): AuthSessionRecord => ({
    id,
    signedInAt: CREATED_AT,
    lastSeenAt: CREATED_AT,
    expiresAt: CREATED_AT + 1,
    stepUpAt: null,
    stepUpKind: null,
    device,
  });

  const held = (overrides: Partial<AdminUserConsole> = {}): AdminUserConsole => ({
    access: [
      { app: HOSTILE_TEXT, role: "editor", disabled: false },
      { app: "Books", role: "member", disabled: true },
    ],
    accessPath: "/admin/users/u1/grants",
    sessions: [
      { session: session("s1", "Firefox on Linux"), apps: ["Books", "Notes"] },
      { session: session("s2", null), apps: [] },
    ],
    ownSessionsPath: "/account/sessions",
    ownFactorsPath: "/account/factors",
    revoke: { onePath: "/one", oneToken: "csrf-one", allPath: "/all", allToken: "csrf-all" },
    factors: [{ kind: "totp-app", state: "enrolled", at: CREATED_AT, lastUsedAt: null }],
    factorsPath: "/admin/users/u1/factors",
    locks: ["totp-app", "email-otp"],
    events: [],
    ...overrides,
  });

  const words = (html: string) =>
    html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  it("lists the account's apps with their roles, names a disabled one, and links to the page changing them", async () => {
    const html = await account({ console: held() });
    expect({
      apps: elementsOf(html, "li", 'data-ref="admin-user-app"').map(words),
      manage: attrOf(html, 'data-ref="admin-user-access-manage"', "href"),
    }).toEqual({ apps: [`${HOSTILE_TEXT_ESCAPED} · editor`, "Books · member · App disabled"], manage: "/admin/users/u1/grants" });
  });

  it("tells an account holding no grant that an open app still lets it in", async () => {
    const html = await account({ console: held({ access: [] }) });
    expect(words(elementsOf(html, "section", 'id="admin-user-access"')[0] ?? "")).toBe(
      `${AUTH_COPY.admin.userEdit.accessHeading} ${AUTH_COPY.admin.userEdit.accessManage} ${AUTH_COPY.admin.userEdit.accessEmpty}`,
    );
  });

  it("lists each live session with its device and the apps under it, each with its own form", async () => {
    const html = await account({ console: held() });
    expect({
      devices: elementsOf(html, "td", 'data-ref="admin-user-session-device"').map(words),
      apps: elementsOf(html, "td", 'data-ref="admin-user-session-apps"').map(words),
      forms: elementsOf(html, "form", 'action="/one"').map((form) => [
        attrOf(form, 'name="session"', "value"),
        attrOf(form, 'name="_csrf"', "value"),
      ]),
    }).toEqual({
      devices: ["Firefox on Linux", "Unknown device"],
      apps: ["Books, Notes", "None"],
      forms: [
        ["s1", "csrf-one"],
        ["s2", "csrf-one"],
      ],
    });
  });

  it("asks before ending every session, inside a dialog no submit opens", async () => {
    const html = await account({ console: held() });
    const dialog = elementsOf(html, "dialog", 'id="admin-user-sessions-confirm"')[0] ?? "";
    expect({
      type: attrOf(html, 'data-ref="admin-user-sessions-revoke-open"', "type"),
      outside: elementsOf(html, "form", 'action="/all"').length,
      inside: elementsOf(dialog, "form", 'action="/all"').map((form) => attrOf(form, 'name="_csrf"', "value")),
    }).toEqual({ type: "button", outside: 1, inside: ["csrf-all"] });
  });

  it("links the administrator's own account to their own session list and sign-in methods, and offers no form ending a session", async () => {
    const html = await account({ self: true, console: held({ revoke: null }) });
    expect({
      own: attrOf(html, 'data-ref="admin-user-own-sessions"', "href"),
      methods: attrOf(html, 'data-ref="admin-user-own-methods"', "href"),
      reset: tagOf(html, 'data-ref="admin-user-methods-manage"'),
      forms: ["/one", "/all"].flatMap((action) => elementsOf(html, "form", `action="${action}"`)),
    }).toEqual({ own: "/account/sessions", methods: "/account/factors", reset: "", forms: [] });
  });

  it("shows the sign-in methods, names what is locked, and links to the page that resets them", async () => {
    const html = await account({ console: held() });
    expect({
      methods: elementsOf(html, "tr", 'data-ref="factor"').length,
      locked: words(elementsOf(html, "div", 'data-ref="admin-user-locked"')[0] ?? ""),
      manage: attrOf(html, 'data-ref="admin-user-methods-manage"', "href"),
      panel: tagOf(html, 'data-ref="factors-trigger"'),
    }).toEqual({
      methods: 1,
      locked: `Locked after too many wrong codes: ${FACTOR_LABEL["totp-app"]}, ${FACTOR_LABEL["email-otp"]}.`,
      manage: "/admin/users/u1/factors",
      panel: "",
    });
    expect(tagOf(await account({ console: held({ locks: [] }) }), 'data-ref="admin-user-locked"')).toBe("");
  });

  it("states the account's status, and keeps the swap target on the root holding every section", async () => {
    const html = await account({ user: user({ deactivatedAt: CREATED_AT }), console: held() });
    expect({
      status: textOf(html, "span", 'data-ref="admin-user-status"'),
      root: elementsOf(html, "div", `id="${AUTH_ADMIN_USER_EDIT_ID}"`)[0] === html,
      roots: html.split(`id="${AUTH_ADMIN_USER_EDIT_ID}"`).length - 1,
    }).toEqual({ status: "Deactivated", root: true, roots: 1 });
  });
});
