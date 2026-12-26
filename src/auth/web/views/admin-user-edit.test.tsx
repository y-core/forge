/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AdminUserOutcome, AuthUser } from "../../types";
import { createAuthPaths } from "../paths";
import { defineAdminRoutes } from "../routes";
import { attrOf, attrsOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf, textOf, valuesOf } from "../web.fixture";
import { AdminUserEditView, AUTH_ADMIN_USER_EDIT_ID } from "./admin-user-edit";
import type { AdminUserEditViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const fixedAdmin = createAuthPaths(defineAdminRoutes("/admin"));

const CREATED_AT = 1735689600000;

const DEMOTE_REASON = "This is the last admin who can still sign in — promote another admin before removing this role.";

const DEACTIVATE_REASON = "This is the last admin who can still sign in — promote another admin before deactivating this account.";

const DELETE_REASON = "This is the last admin who can still sign in — promote another admin before deleting this account.";

const NOT_FOUND_REASON = "That account no longer exists, so nothing was changed.";

const REFERENCED_REASON = "This account still owns records in this app — remove or transfer them before deleting it.";

const SELF_DEACTIVATE_REASON = "This is your own account — deactivating it would sign you out of this console.";

const SELF_DELETE_REASON = "This is your own account — ask another admin to delete it.";

const SELF_REASON = "That would have locked you out of your own account, so nothing was changed.";

const STALE_REASON = "This account changed since the page was loaded, so nothing was changed. Review it as it is now and try again.";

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

describe("AdminUserEditView heading", () => {
  it("names the account it is about, escaping the address", async () => {
    expect(textOf(await account({ user: user({ email: HOSTILE_TEXT }) }), "h1", 'data-ref="admin-user-email"')).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("dates the account and states its role", async () => {
    const html = await account();
    expect(textOf(html, "span", 'data-ref="admin-user-created"')).toBe(
      'Created <time datetime="2025-01-01T00:00:00.000Z" class="tabular-nums">2025-01-01</time>',
    );
    expect(textOf(html, "span", 'data-ref="admin-user-role"')).toBe("Admin");
  });

  it("says where the address stands, dated where it was verified and named where it never was", async () => {
    expect(textOf(await account({ user: user({ emailVerifiedAt: CREATED_AT }) }), "span", 'data-ref="admin-user-verified"')).toBe(
      'Address verified <time datetime="2025-01-01T00:00:00.000Z" class="tabular-nums">2025-01-01</time>',
    );
    expect(textOf(await account({ user: user({ emailVerifiedAt: null }) }), "span", 'data-ref="admin-user-verified"')).toBe(
      "Address never verified",
    );
  });

  it("offers the factors panel for this account, fetched on a press", async () => {
    expect(attrOf(await account(), 'data-ref="factors-trigger"', "hx-get")).toBe("/admin/users/u1/factors");
  });

  it("labels the factors panel trigger by the word the panel heads itself with", async () => {
    expect(textOf(await account(), "a", 'data-ref="factors-trigger"')).toBe("Show factors");
  });
});

describe("AdminUserEditView controls when nothing is guarded", () => {
  it("leaves all three controls live", async () => {
    const html = await account({ user: user({ isAdmin: false }) });
    expect(attrsOf(html, 'data-ref="admin-role-submit"')["disabled"]).toBe(undefined);
    expect(attrsOf(html, 'data-ref="admin-status-submit"')["disabled"]).toBe(undefined);
    expect(attrsOf(html, 'data-ref="admin-delete-submit"')["disabled"]).toBe(undefined);
  });

  it("states no reason, because nothing is refused", async () => {
    const html = await account({ user: user({ isAdmin: false }) });
    expect(tagOf(html, 'data-ref="admin-role-reason"')).toBe("");
    expect(tagOf(html, 'data-ref="admin-status-reason"')).toBe("");
    expect(tagOf(html, 'data-ref="admin-delete-reason"')).toBe("");
  });

  it("offers the role change in the direction the account is not already in", async () => {
    expect(textOf(await account(), "button", 'data-ref="admin-role-submit"')).toBe("Remove the admin role");
    expect(textOf(await account({ user: user({ isAdmin: false }) }), "button", 'data-ref="admin-role-submit"')).toBe("Grant the admin role");
  });

  it("offers the status change in the direction the account is not already in", async () => {
    expect(textOf(await account(), "button", 'data-ref="admin-status-submit"')).toBe("Deactivate this account");
    expect(textOf(await account({ user: user({ deactivatedAt: CREATED_AT }) }), "button", 'data-ref="admin-status-submit"')).toBe(
      "Reactivate this account",
    );
  });
});

describe("AdminUserEditView controls guarded by the last-admin rule", () => {
  it("disables all three writes for the last admin who could still sign in", async () => {
    const html = await account({ lastAdmin: true });
    expect(attrsOf(html, 'data-ref="admin-role-submit"')["disabled"]).toBe("");
    expect(attrsOf(html, 'data-ref="admin-status-submit"')["disabled"]).toBe("");
    expect(attrsOf(html, 'data-ref="admin-delete-open"')["disabled"]).toBe("");
  });

  it("states each refusal in its own words beside the control it disables", async () => {
    const html = await account({ lastAdmin: true });
    expect(textOf(html, "p", 'data-ref="admin-role-reason"')).toBe(DEMOTE_REASON);
    expect(textOf(html, "p", 'data-ref="admin-status-reason"')).toBe(DEACTIVATE_REASON);
    expect(textOf(html, "p", 'data-ref="admin-delete-reason"')).toBe(DELETE_REASON);
  });

  it("names each reason as its control's description, so it is announced with the control", async () => {
    const html = await account({ lastAdmin: true });
    expect(attrOf(html, 'data-ref="admin-role-submit"', "aria-describedby")).toBe("admin-role-reason");
    expect(attrOf(html, 'data-ref="admin-status-submit"', "aria-describedby")).toBe("admin-status-reason");
    expect(attrOf(html, 'data-ref="admin-delete-open"', "aria-describedby")).toBe("admin-delete-reason");
  });

  it("leaves the role control live for a last admin who is not currently an admin, which the guard permits", async () => {
    const html = await account({ user: user({ isAdmin: false }), lastAdmin: true });
    expect(attrsOf(html, 'data-ref="admin-role-submit"')["disabled"]).toBe(undefined);
    expect(tagOf(html, 'data-ref="admin-role-reason"')).toBe("");
  });

  it("leaves the status control live for a last admin already deactivated, since reactivating strands nobody", async () => {
    const html = await account({ user: user({ deactivatedAt: CREATED_AT }), lastAdmin: true });
    expect(attrsOf(html, 'data-ref="admin-status-submit"')["disabled"]).toBe(undefined);
    expect(tagOf(html, 'data-ref="admin-status-reason"')).toBe("");
  });
});

describe("AdminUserEditView on the administrator's own account", () => {
  function controlsOf(html: string) {
    return Object.fromEntries(
      (["role", "status", "delete"] as const).map((control) => [
        control,
        {
          disabled: attrsOf(html, `data-ref="admin-${control}-${control === "delete" ? "open" : "submit"}"`)["disabled"],
          reason: textOf(html, "p", `data-ref="admin-${control}-reason"`),
        },
      ]),
    );
  }

  it("disables deactivating and deleting it with the self-lockout reasons, leaving the role change live", async () => {
    expect(controlsOf(await account({ self: true }))).toEqual({
      role: { disabled: undefined, reason: "" },
      status: { disabled: "", reason: SELF_DEACTIVATE_REASON },
      delete: { disabled: "", reason: SELF_DELETE_REASON },
    });
  });

  it("leaves reactivating it live, since that locks nobody out", async () => {
    expect(controlsOf(await account({ self: true, user: user({ deactivatedAt: CREATED_AT }) }))["status"]).toEqual({
      disabled: undefined,
      reason: "",
    });
  });
});

describe("AdminUserEditView after a write reported back", () => {
  const refusals: readonly (readonly [AdminUserOutcome, string])[] = [
    ["last-admin-demote", DEMOTE_REASON],
    ["last-admin-deactivate", DEACTIVATE_REASON],
    ["last-admin-delete", DELETE_REASON],
    ["not-found", NOT_FOUND_REASON],
    ["referenced", REFERENCED_REASON],
    ["self", SELF_REASON],
    ["stale", STALE_REASON],
  ];

  for (const [outcome, reason] of refusals) {
    it(`explains a ${outcome} refusal in the words that name what was refused`, async () => {
      const html = await account({ outcome });
      expect(textOf(html, "div", 'data-slot="alert-title"')).toBe("That change was refused");
      expect(textOf(html, "div", 'data-slot="alert-description"')).toBe(reason);
    });
  }

  it("marks the refusal as destructive, not as ordinary information", async () => {
    expect(attrsOf(await account({ outcome: "last-admin-demote" }), 'data-ref="admin-refusal"')["data-tone"]).toBe("destructive");
  });

  it("says nothing on a plain page load, when no write has been attempted", async () => {
    expect(tagOf(await account(), 'data-ref="admin-refusal"')).toBe("");
  });

  it("says nothing after a write that succeeded", async () => {
    expect(tagOf(await account({ outcome: "changed" }), 'data-ref="admin-refusal"')).toBe("");
  });

  it("disables the guarded writes after a last-admin refusal, even where the page was not told it was the last admin", async () => {
    const html = await account({ lastAdmin: false, outcome: "last-admin-demote" });
    expect(attrsOf(html, 'data-ref="admin-role-submit"')["disabled"]).toBe("");
    expect(attrsOf(html, 'data-ref="admin-delete-open"')["disabled"]).toBe("");
  });

  it("leaves the controls live after a not-found refusal, which the last-admin guard did not cause", async () => {
    expect(attrsOf(await account({ outcome: "not-found" }), 'data-ref="admin-role-submit"')["disabled"]).toBe(undefined);
  });

  it("leaves the delete live after a referenced refusal, so a retry succeeds once the app's records are cleared", async () => {
    expect(attrsOf(await account({ outcome: "referenced" }), 'data-ref="admin-delete-submit"')["disabled"]).toBe(undefined);
  });
});

describe("AdminUserEditView paths", () => {
  it("sends both updates to the account's own update path and the delete to its remove path", async () => {
    const html = await account();
    expect(elementsOf(html, "form", 'hx-post="/admin/users/u1"').length).toBe(2);
    expect(attrOf(html, 'hx-post="/admin/users/u1/remove"', "hx-post")).toBe("/admin/users/u1/remove");
  });

  it("follows the mount point, so no path in the markup is a literal", async () => {
    const html = await account({ paths: createAuthPaths(defineAdminRoutes("/staff")) });
    expect(elementsOf(html, "form", 'hx-post="/staff/users/u1"').length).toBe(2);
    expect(attrOf(html, 'hx-post="/staff/users/u1/remove"', "hx-post")).toBe("/staff/users/u1/remove");
  });

  it("carries the update token into the header of the two updates and the remove token into the delete's", async () => {
    const html = await account();
    expect(elementsOf(html, "form", 'hx-headers="{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}"').length).toBe(2);
    expect(attrOf(html, 'hx-post="/admin/users/u1/remove"', "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;csrf-2&quot;}");
  });

  it("keeps a hidden token on all three writes, the delete's bound to its own path", async () => {
    expect(valuesOf(await account(), "name").filter((name) => name === "_csrf").length).toBe(3);
    expect(valuesOf(elementsOf(await account(), "form", 'hx-post="/admin/users/u1/remove"')[0] ?? "<form>", "value")).toEqual(["csrf-2"]);
  });

  it("marks its root with the id every one of the three writes swaps the re-rendered view over", async () => {
    const html = await account();
    expect(attrOf(html, 'data-slot="card"', "id")).toBe(AUTH_ADMIN_USER_EDIT_ID);
    const forms = elementsOf(html, "form", 'data-slot="form"').map((form) => attrsOf(form, 'data-slot="form"'));
    expect(forms.map((form) => [form["hx-target"], form["hx-swap"]])).toEqual(Array(3).fill([`#${AUTH_ADMIN_USER_EDIT_ID}`, "outerHTML"]));
  });
});

describe("AdminUserEditView without script", () => {
  const formOf = (html: string, action: string) => elementsOf(html, "form", `action="${action}"`);

  it("names each form's own route in a POST form's action, beside the token bound to it", async () => {
    const html = await account();
    expect(
      ["/admin/users/u1", "/admin/users/u1/remove"].map((action) =>
        formOf(html, action).map((form) => [attrOf(form, 'data-slot="form"', "method"), attrOf(form, 'name="_csrf"', "value")]),
      ),
    ).toEqual([
      [
        ["post", "csrf-1"],
        ["post", "csrf-1"],
      ],
      [["post", "csrf-2"]],
    ]);
  });

  it("asks before deleting: the visible button only opens the dialog that holds the form", async () => {
    const html = await account();
    const dialog = elementsOf(html, "dialog", 'id="admin-delete"')[0] ?? "";
    const opener = attrsOf(html, 'data-ref="admin-delete-open"');
    expect({
      opener: [opener["type"], opener["command"], opener["commandfor"]],
      question: textOf(dialog, "p", 'data-slot="dialog-description"'),
      forms: [formOf(html, "/admin/users/u1/remove").length, formOf(dialog, "/admin/users/u1/remove").length],
    }).toEqual({
      opener: ["button", "show-modal", "admin-delete"],
      question: "Delete this account and everything held for it? This cannot be undone.",
      forms: [1, 1],
    });
  });

  it("draws no delete form where the delete is refused", async () => {
    expect(formOf(await account({ lastAdmin: true }), "/admin/users/u1/remove")).toEqual([]);
  });
});
