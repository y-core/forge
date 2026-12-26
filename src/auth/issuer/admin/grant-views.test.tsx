/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { findElement, findElements, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import { render } from "../../../testing/render";
import { createAuthPaths } from "../../web/paths";
import { defineAdminRoutes } from "../../web/routes";
import { createFakeAuthIcon } from "../../web/web.fixture";
import type { AuthClientGrant } from "../types";
import { adminRoutes, NOTES } from "./admin.fixture";
import { AuthIssuerMembersView, AuthIssuerUserGrantsView } from "./grant-views";
import type { AuthIssuerPendingInvitation } from "./types";
import {
  BADGE_SUCCESS,
  BUTTON_DESTRUCTIVE_OUTLINE,
  BUTTON_MEMBER_SUBMIT,
  BUTTON_NEUTRAL_OUTLINE,
  EMPTY_STATE,
  EMPTY_STATE_DESCRIPTION,
  FIELD_LABEL,
  FIELD_LABEL_HIDDEN,
  FIELD_MEMBER_EMAIL,
  FIELD_MEMBER_ROLE,
  FIELD_ROLE,
  INPUT,
  LINK,
  LINK_HOVER,
  TABLE,
  TABLE_SCROLL,
} from "./views.fixture";

const TASKS = { ...NOTES, id: "c2", slug: "tasks", name: "Tasks" };
const adminPaths = createAuthPaths(defineAdminRoutes("/admin"));
const GRACE = { id: "u1", email: "grace@example.com" };

function grant(userId: string, role: string): AuthClientGrant {
  return { userId, clientId: NOTES.id, role, createdAt: 1, updatedAt: 1 };
}

const MEMBER_NOTE =
  `<p class="max-w-prose text-sm text-pretty text-muted-foreground" data-ref="issuer-member-note">` +
  `A verified address gets access now. An address with no account, or not verified yet, is invited for 30 days: the person gets access when they first sign in to Notes with that address. No email is sent, so tell them yourself.</p>`;

const MEMBER_SUBMIT =
  `<div class="flex flex-col items-start gap-3"><div data-slot="field-title" class="${FIELD_LABEL.replace("flex ", "")} hidden sm:flex" aria-hidden="true">\u00a0</div>` +
  `<button type="submit" data-slot="button" class="${BUTTON_MEMBER_SUBMIT}" data-ref="issuer-member-submit">Grant access</button></div>`;

const BACK_TO_GRACE = `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK} self-start" href="/admin/users/u1/edit">Back to grace@example.com</a>`;

describe("AuthIssuerMembersView", () => {
  it("lists each member's address and role, naming a deleted account, and links the next page", async () => {
    const members = [
      { grant: grant("u1", "admin"), email: "ada@example.com" },
      { grant: grant("u2", "member"), email: null },
    ];
    expect(
      await render(
        <AuthIssuerMembersView
          client={NOTES}
          members={members}
          nextCursor='u2'
          email=''
          grantRole='member'
          fieldError={null}
          invitedTo={null}
          invitations={[]}
          invitationsCursor={null}
          csrfToken='t-add'
          cancelToken='t-cancel'
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<div class="flex items-center justify-between gap-4">` +
        `<h1 class="text-xl font-semibold text-foreground">Who has access to Notes</h1>` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-client-status">Enabled</span>` +
        `</div>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-add&quot;}" class="flex flex-col gap-3" action="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-member-add">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-add"><div class="flex flex-col gap-6 sm:flex-row sm:items-start sm:gap-2">` +
        `<fieldset data-slot="field" data-orientation="vertical" class="${FIELD_MEMBER_EMAIL}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-email">Email address</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="email" value="" spellcheck="false" required id="field-email" name="email">` +
        `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD_MEMBER_ROLE}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-role">Role</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="member" spellcheck="false" required id="field-role" name="role">` +
        `</fieldset>` +
        `${MEMBER_SUBMIT}</div>${MEMBER_NOTE}` +
        `</form>` +
        `<section data-slot="table-scroll" aria-label="Who has access to Notes" tabindex="0" class="${TABLE_SCROLL}">` +
        `<table data-slot="table" data-size="md" class="${TABLE}"><thead data-slot="table-header">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0">` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Email address</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Role</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">` +
        `<span class="sr-only">Manage</span></th></tr></thead><tbody data-slot="table-body">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0" data-ref="issuer-member-row">` +
        `<td data-slot="table-cell">ada@example.com</td><td data-slot="table-cell" class="font-mono">admin</td>` +
        `<td data-slot="table-cell">` +
        `<a data-slot="link" data-tone="primary" data-decoration="hover" class="${LINK_HOVER}" href="/admin/users/u1/grants" data-ref="issuer-member-manage">Manage access</a>` +
        `</td></tr>` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0" data-ref="issuer-member-row">` +
        `<td data-slot="table-cell">Deleted account</td><td data-slot="table-cell" class="font-mono">member</td>` +
        `<td data-slot="table-cell">` +
        `<a data-slot="link" data-tone="primary" data-decoration="hover" class="${LINK_HOVER}" href="/admin/users/u2/grants" data-ref="issuer-member-manage">Manage access</a>` +
        `</td></tr></tbody></table></section><div class="flex items-center justify-between gap-4">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001">Back to Notes</a>` +
        `<nav aria-label="Member pages" data-slot="pagination">` +
        `<ul data-slot="pagination-list" class="flex items-center gap-1"><li>` +
        `<a data-slot="pagination-next" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-sm px-3 text-sm [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] border-transparent bg-transparent [--focus-ring:var(--color-ring)] text-foreground hover:bg-accent hover:text-accent-foreground" href="/admin/clients/01920000-0000-7000-8000-000000000001/members?after=u2" data-ref="issuer-member-next">` +
        `<span class="sr-only">Next page</span></a></li></ul></nav></div></div>`,
    );
  });

  it("keeps a refused address at its field, and points the empty state's action at it", async () => {
    expect(
      await render(
        <AuthIssuerMembersView
          client={NOTES}
          members={[]}
          nextCursor={null}
          email='nobody@example.com'
          grantRole='member'
          fieldError={{ field: "email", message: "No account." }}
          invitedTo={null}
          invitations={[]}
          invitationsCursor={null}
          csrfToken='t-add'
          cancelToken='t-cancel'
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<div class="flex items-center justify-between gap-4">` +
        `<h1 class="text-xl font-semibold text-foreground">Who has access to Notes</h1>` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-client-status">Enabled</span>` +
        `</div>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-add&quot;}" class="flex flex-col gap-3" action="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-member-add">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-add"><div class="flex flex-col gap-6 sm:flex-row sm:items-start sm:gap-2">` +
        `<fieldset data-slot="field" data-invalid="" data-orientation="vertical" class="${FIELD_MEMBER_EMAIL}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-email">Email address</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="email" value="nobody@example.com" spellcheck="false" required id="field-email" name="email" aria-describedby="field-email-error" aria-invalid="true">` +
        `<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-email-error">No account.</p>` +
        `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD_MEMBER_ROLE}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-role">Role</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="member" spellcheck="false" required id="field-role" name="role">` +
        `</fieldset>` +
        `${MEMBER_SUBMIT}</div>${MEMBER_NOTE}` +
        `</form><div data-slot="empty-state" class="${EMPTY_STATE}">` +
        `<h2 data-slot="empty-state-title" class="text-base font-semibold">No one has access yet</h2>` +
        `<p data-slot="empty-state-description" class="${EMPTY_STATE_DESCRIPTION}">Enter their address above to give them access to Notes.</p>` +
        `<div data-slot="empty-state-actions" class="mt-2 flex flex-wrap justify-center gap-2">` +
        `<a href="#field-email" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] bg-transparent [--focus-ring:var(--color-ring)] border-input text-foreground hover:bg-accent hover:text-accent-foreground" data-slot="button">Enter an address</a>` +
        `</div></div><div class="flex items-center justify-between gap-4">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001">Back to Notes</a>` +
        `</div></div>`,
    );
  });
});

describe("the pending invitations on the members page", () => {
  const EXPIRES_AT = Date.UTC(2026, 1, 3, 9);

  function invited(email: string, adminId: string | null, adminEmail: string | null) {
    return {
      invitation: { id: `i-${email}`, clientId: NOTES.id, email, role: "editor", adminId, createdAt: 1, expiresAt: EXPIRES_AT },
      adminEmail,
    };
  }

  function membersPage(invitations: readonly AuthIssuerPendingInvitation[], invitationsCursor: string | null = null) {
    return render(
      <AuthIssuerMembersView
        client={NOTES}
        members={[]}
        nextCursor={null}
        invitations={invitations}
        invitationsCursor={invitationsCursor}
        email=''
        grantRole='member'
        fieldError={null}
        invitedTo={null}
        csrfToken='t-add'
        cancelToken='t-cancel'
        routes={adminRoutes}
        icon={createFakeAuthIcon()}
      />,
    );
  }

  it("lists each address with its role, who invited it and when it expires, and a form canceling it under its own token", async () => {
    const html = await membersPage([
      invited("grace@example.com", "a1", "ada@example.com"),
      invited("edsger@example.com", "a2", null),
      invited("alan@example.com", null, null),
    ]);
    const rows = findElements(html, "tr", 'data-ref="issuer-invitation-row"');
    const expires = '<time datetime="2026-02-03T09:00:00.000Z" class="tabular-nums">2026-02-03</time>';
    expect(rows.map((row) => findElements(row, "td").map(readInnerMarkup).slice(0, 4))).toEqual([
      ["grace@example.com", "editor", "ada@example.com", expires],
      ["edsger@example.com", "editor", "a removed administrator", expires],
      ["alan@example.com", "editor", "the system", expires],
    ]);
    expect(
      rows.map((row) => [
        readAttributeValues(row, "action", 'data-slot="form"'),
        readAttributeValues(row, "value", 'name="_csrf"'),
        readAttributeValues(row, "value", 'name="invitation_id"'),
        readAttributeValues(row, "aria-label", 'data-ref="issuer-invitation-cancel"'),
      ]),
    ).toEqual(
      ["grace@example.com", "edsger@example.com", "alan@example.com"].map((email) => [
        [`/admin/clients/${NOTES.id}/invitations/cancel`],
        ["t-cancel"],
        [`i-${email}`],
        [`Cancel the invitation to ${email}`],
      ]),
    );
  });

  it("links the older invitations by the last one's id, never its address", async () => {
    const html = await membersPage([invited("grace@example.com", null, null)], "i9");
    expect(readAttributeValues(html, "href", 'data-ref="issuer-invitation-next"')).toEqual([`/admin/clients/${NOTES.id}/members?invited=i9`]);
  });

  it("draws no section while none is pending", async () => {
    expect(findElements(await membersPage([]), "section", 'data-ref="issuer-invitations"')).toEqual([]);
  });
});

describe("where the members page shows a refusal", () => {
  function placementOf(html: string) {
    return {
      alerts: findElements(html, "div", 'data-ref="issuer-form-refusal"').map((alert) =>
        readInnerMarkup(findElement(alert, "div", 'data-slot="alert-description"')),
      ),
      besideFields: readAttributeValues(html, "id", 'data-slot="field-error"'),
    };
  }

  function membersPage(field: string) {
    return render(
      <AuthIssuerMembersView
        client={NOTES}
        members={[]}
        nextCursor={null}
        email=''
        grantRole='member'
        fieldError={{ field, message: "Refused here." }}
        invitedTo={null}
        invitations={[]}
        invitationsCursor={null}
        csrfToken='t-add'
        cancelToken='t-cancel'
        routes={adminRoutes}
        icon={createFakeAuthIcon()}
      />,
    );
  }

  it.each(["email", "role"])("shows a refusal of %s beside it, and no form-level alert", async (field) => {
    expect(placementOf(await membersPage(field))).toEqual({ alerts: [], besideFields: [`field-${field}-error`] });
  });

  it.each([
    { name: "an oversized body, naming no field", field: "" },
    { name: "a field the form never declared", field: "nickname" },
  ])("shows $name in one alert, beside no field", async ({ field }) => {
    expect(placementOf(await membersPage(field))).toEqual({ alerts: ["Refused here."], besideFields: [] });
  });
});

describe("AuthIssuerUserGrantsView", () => {
  it("offers a role change and a revoke where access is held, a grant where it is not, and the refusal above", async () => {
    const rows = [
      { client: NOTES, grant: grant("u1", "editor") },
      { client: TASKS, grant: null },
    ];
    expect(
      await render(
        <AuthIssuerUserGrantsView
          user={GRACE}
          rows={rows}
          error='Bad role.'
          invitedTo={null}
          putToken='t-put'
          revokeToken='t-revoke'
          paths={adminPaths}
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<h1 class="text-xl font-semibold text-foreground">Access for grace@example.com</h1>` +
        `<div data-slot="alert" data-tone="destructive" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-ref="issuer-grant-refusal">` +
        `<div data-slot="alert-title" class="leading-none font-medium tracking-tight">That change was refused</div>` +
        `<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">Bad role.</div></div>` +
        `<section data-slot="table-scroll" aria-label="Access for grace@example.com" tabindex="0" class="${TABLE_SCROLL}">` +
        `<table data-slot="table" data-size="md" class="${TABLE}"><thead data-slot="table-header">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0">` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">App</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Access</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Role</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">` +
        `<span class="sr-only">Revoke</span></th></tr></thead><tbody data-slot="table-body">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0" data-ref="issuer-grant-row">` +
        `<td data-slot="table-cell">Notes</td><td data-slot="table-cell">` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-grant-state">Has access</span>` +
        `</td><td data-slot="table-cell">` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-put&quot;}" class="flex items-center gap-2" action="/admin/users/u1/grants">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-put">` +
        `<input type="hidden" name="client_id" value="01920000-0000-7000-8000-000000000001">` +
        `<fieldset data-slot="field" data-orientation="vertical" class="${FIELD_ROLE}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL_HIDDEN}" for="field-notes-role">Role in Notes</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="editor" spellcheck="false" required id="field-notes-role" name="role">` +
        `</fieldset>` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" data-ref="issuer-grant-submit">Change role</button>` +
        `</form></td><td data-slot="table-cell">` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-revoke&quot;}" action="/admin/users/u1/grants/revoke">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-revoke">` +
        `<input type="hidden" name="client_id" value="01920000-0000-7000-8000-000000000001">` +
        `<button type="submit" data-slot="button" class="${BUTTON_DESTRUCTIVE_OUTLINE}" data-ref="issuer-grant-revoke">Revoke</button>` +
        `</form></td></tr>` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0" data-ref="issuer-grant-row">` +
        `<td data-slot="table-cell">Tasks</td><td data-slot="table-cell">` +
        `<span data-slot="badge" data-tone="neutral" data-appearance="soft" class="inline-flex items-center rounded-selector border-field font-medium px-2.5 py-0.5 text-xs [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-ref="issuer-grant-state">No access</span>` +
        `</td><td data-slot="table-cell">` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-put&quot;}" class="flex items-center gap-2" action="/admin/users/u1/grants">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-put">` +
        `<input type="hidden" name="client_id" value="c2">` +
        `<fieldset data-slot="field" data-orientation="vertical" class="${FIELD_ROLE}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL_HIDDEN}" for="field-tasks-role">Role in Tasks</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="member" spellcheck="false" required id="field-tasks-role" name="role">` +
        `</fieldset>` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" data-ref="issuer-grant-submit">Grant access</button>` +
        `</form></td><td data-slot="table-cell"></td></tr></tbody></table></section>${BACK_TO_GRACE}</div>`,
    );
  });

  it("sends the administrator to register an app when none is registered", async () => {
    expect(
      await render(
        <AuthIssuerUserGrantsView
          user={GRACE}
          rows={[]}
          error={null}
          invitedTo={null}
          putToken='t-put'
          revokeToken='t-revoke'
          paths={adminPaths}
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<h1 class="text-xl font-semibold text-foreground">Access for grace@example.com</h1>` +
        `<div data-slot="empty-state" class="${EMPTY_STATE}">` +
        `<h2 data-slot="empty-state-title" class="text-base font-semibold">No apps registered yet</h2>` +
        `<p data-slot="empty-state-description" class="${EMPTY_STATE_DESCRIPTION}">Access is granted per app, so register one first.</p>` +
        `<div data-slot="empty-state-actions" class="mt-2 flex flex-wrap justify-center gap-2">` +
        `<a href="/admin/clients/new" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]" data-slot="button">Register an app</a>` +
        `</div></div>${BACK_TO_GRACE}</div>`,
    );
  });
});
