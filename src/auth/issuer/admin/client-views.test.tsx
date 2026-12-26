/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { findElement, findElements, findTags, readAttribute, readAttributes, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import { render } from "../../../testing/render";
import { createFakeAuthIcon, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED } from "../../web/web.fixture";
import type { AuthClientEvent, AuthClientEventAction } from "../types";
import { adminRoutes, NOTES } from "./admin.fixture";
import { AuthIssuerClientNewView, AuthIssuerClientSecretView, AuthIssuerClientsView, AuthIssuerClientView, FormRefusal } from "./client-views";
import type { AuthIssuerClientHistoryEntry } from "./types";
import {
  BADGE_SUCCESS,
  BUTTON_DESTRUCTIVE,
  BUTTON_NEUTRAL_OUTLINE,
  BUTTON_SUBMIT,
  CARD_DESCRIPTION,
  CARD_HEADER,
  CARD_TITLE,
  CODE_BLOCK,
  EMPTY_STATE,
  EMPTY_STATE_DESCRIPTION,
  FIELD,
  FIELD_LABEL,
  INPUT,
  LINK,
  LINK_HOVER,
  TABLE,
  TABLE_SCROLL,
  TEXTAREA,
} from "./views.fixture";

const TOKENS = { uris: "t-uris", rotate: "t-rotate", retire: "t-retire", status: "t-status", access: "t-access", roles: "t-roles" };

const COUNTED = { ...NOTES, members: 3, liveSessions: 2 };

const INVITE = { accessPolicy: "invite", defaultRole: "" };

const RADIO =
  "state-busy state-disabled shrink-0 appearance-none rounded-full border-field state-invalid border-input bg-background focus-ring-outset checked:bg-primary size-4";

const RADIO_ITEM = "inline-flex min-h-control-sm items-center gap-2 text-sm text-foreground";

const INVITE_FIELDS =
  `<fieldset data-slot="radio-group" role="radiogroup" aria-describedby="field-access_policy-description" data-size="md" data-orientation="vertical" class="state-busy m-0 flex gap-x-2 border-0 state-invalid p-0 flex-col">` +
  `<legend data-slot="radio-group-label" class="mb-1 text-sm font-medium text-foreground">Who can sign in</legend>` +
  `<label data-slot="radio-group-item" class="${RADIO_ITEM}"><input type="radio" data-slot="radio-group-input" id="field-access_policy-invite" name="access_policy" value="invite" class="${RADIO}" checked>Only accounts given access</label>` +
  `<label data-slot="radio-group-item" class="${RADIO_ITEM}"><input type="radio" data-slot="radio-group-input" id="field-access_policy-open" name="access_policy" value="open" class="${RADIO}">Anyone with an account</label>` +
  `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-access_policy-description">When anyone with an account can sign in, each account gets the default role the first time it does.</p>` +
  `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
  `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-default_role">Default role</label>` +
  `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="" spellcheck="false" id="field-default_role" name="default_role" aria-describedby="field-default_role-description">` +
  `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-default_role-description">The role an account gets the first time it signs in, when anyone with an account can. Leave it empty for an invite-only app.</p>` +
  `</fieldset>`;

const EMPTY_HISTORY_SECTION =
  `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
  `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">History</h2>` +
  `<p class="text-sm text-muted-foreground">No changes recorded yet.</p></section>`;

const ACCESS_SECTION =
  `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
  `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Who can sign in</h2>` +
  `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-access&quot;}" class="flex flex-col gap-6" action="/admin/clients/01920000-0000-7000-8000-000000000001/access">` +
  `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-access">` +
  INVITE_FIELDS +
  `<button type="submit" data-slot="button" class="${BUTTON_SUBMIT}" data-ref="issuer-access-submit">Save who can sign in</button>` +
  `</form></section>`;

const FACTS =
  `<dl class="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">` +
  `<div class="flex flex-col gap-1"><dt class="text-muted-foreground">Members</dt><dd class="text-foreground tabular-nums"><a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-client-members-count">3</a></dd></div>` +
  `<div class="flex flex-col gap-1"><dt class="text-muted-foreground">Live sessions</dt><dd class="text-foreground tabular-nums"><a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/sessions?app=01920000-0000-7000-8000-000000000001" data-ref="issuer-client-sessions-count">2</a></dd></div>` +
  `<div class="flex flex-col gap-1"><dt class="text-muted-foreground">Registered</dt><dd class="text-foreground tabular-nums"><time data-ref="issuer-client-created" datetime="1970-01-01T00:00:00.001Z" class="flex flex-col text-sm whitespace-nowrap tabular-nums"><span class="text-foreground">1970-01-01</span><span class="text-muted-foreground">00:00 UTC</span></time></dd></div>` +
  `<div class="flex flex-col gap-1"><dt class="text-muted-foreground">Last changed</dt><dd class="text-foreground tabular-nums"><time data-ref="issuer-client-updated" datetime="1970-01-01T00:00:00.001Z" class="flex flex-col text-sm whitespace-nowrap tabular-nums"><span class="text-foreground">1970-01-01</span><span class="text-muted-foreground">00:00 UTC</span></time></dd></div></dl>`;

const ROLES_SECTION =
  `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Roles</h2>` +
  `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-roles&quot;}" class="flex flex-col gap-6" action="/admin/clients/01920000-0000-7000-8000-000000000001/roles">` +
  `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-roles"><fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
  `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-roles">Roles the app knows</label>` +
  `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" id="field-roles" name="roles" aria-describedby="field-roles-description"></textarea>` +
  `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-roles-description">One role per line, spelled as the app spells it. Only these can then be given. Leave it empty to accept any role.</p></fieldset>` +
  `<button type="submit" data-slot="button" class="${BUTTON_SUBMIT}" data-ref="issuer-roles-submit">Save the roles</button></form></section>`;

describe("AuthIssuerClientsView", () => {
  it("lists each app with its slug and its status in words, escaping its name, and links the next page", async () => {
    expect(
      await render(
        <AuthIssuerClientsView
          clients={[{ ...COUNTED, name: HOSTILE_TEXT }]}
          nextCursor='notes'
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<div class="flex items-center justify-between gap-4">` +
        `<h1 class="text-xl font-semibold text-foreground">Apps</h1>` +
        `<a href="/admin/clients/new" data-ref="issuer-client-new" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]" data-slot="button">Register an app</a>` +
        `</div><section data-slot="table-scroll" aria-label="Apps" tabindex="0" class="${TABLE_SCROLL}">` +
        `<table data-slot="table" data-size="md" class="${TABLE}"><thead data-slot="table-header">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0">` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Name</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Slug</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Status</th>` +
        `<th data-slot="table-head" class="font-medium text-muted-foreground text-end">Members</th>` +
        `<th data-slot="table-head" class="font-medium text-muted-foreground text-end">Live sessions</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">` +
        `<span class="sr-only">Manage</span></th></tr></thead><tbody data-slot="table-body">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0" data-ref="issuer-client-row">` +
        `<td data-slot="table-cell">Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</td>` +
        `<td data-slot="table-cell" class="font-mono">notes</td><td data-slot="table-cell">` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-client-status">Enabled</span>` +
        `</td><td data-slot="table-cell" class="text-end tabular-nums" data-ref="issuer-client-members-count">3</td>` +
        `<td data-slot="table-cell" class="text-end tabular-nums" data-ref="issuer-client-sessions-count">2</td><td data-slot="table-cell">` +
        `<a data-slot="link" data-tone="primary" data-decoration="hover" class="${LINK_HOVER}" href="/admin/clients/01920000-0000-7000-8000-000000000001" data-ref="issuer-client-manage">Manage</a>` +
        `</td></tr></tbody></table></section><nav aria-label="App pages" data-slot="pagination" class="self-end">` +
        `<ul data-slot="pagination-list" class="flex items-center gap-1"><li>` +
        `<a data-slot="pagination-next" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-sm px-3 text-sm [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] border-transparent bg-transparent [--focus-ring:var(--color-ring)] text-foreground hover:bg-accent hover:text-accent-foreground" href="/admin/clients?after=notes" data-ref="issuer-client-next">` +
        `<span class="sr-only">Next page</span></a></li></ul></nav></div>`,
    );
  });

  it("offers the registration from an empty state when no app is registered", async () => {
    expect(await render(<AuthIssuerClientsView clients={[]} nextCursor={null} routes={adminRoutes} icon={createFakeAuthIcon()} />)).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<div class="flex items-center justify-between gap-4">` +
        `<h1 class="text-xl font-semibold text-foreground">Apps</h1></div>` +
        `<div data-slot="empty-state" class="${EMPTY_STATE}">` +
        `<h2 data-slot="empty-state-title" class="text-base font-semibold">No apps registered yet</h2>` +
        `<p data-slot="empty-state-description" class="${EMPTY_STATE_DESCRIPTION}">An app appears here once it is registered, and can then send people here to sign in.</p>` +
        `<div data-slot="empty-state-actions" class="mt-2 flex flex-wrap justify-center gap-2">` +
        `<a href="/admin/clients/new" data-ref="issuer-client-new" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]" data-slot="button">Register an app</a>` +
        `</div></div></div>`,
    );
  });
});

describe("AuthIssuerClientNewView", () => {
  it("keeps what was typed and marks the refused field three ways, its message beside it", async () => {
    const values = { name: "Tasks", slug: "Tasks", redirectUris: "https://t.example.test/cb", postLogoutUris: "", ...INVITE };
    expect(
      await render(
        <AuthIssuerClientNewView
          values={values}
          fieldError={{ field: "slug", message: "Bad slug." }}
          csrfToken='t-create'
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-2xl">` +
        `<div data-slot="card-header" class="${CARD_HEADER}"><div data-slot="card-title" class="${CARD_TITLE}">` +
        `<h1 class="text-xl">Register an app</h1></div>` +
        `<div data-slot="card-description" class="${CARD_DESCRIPTION}">The app gets an id and a secret to call this service with. The secret is shown once, right after this form.</div>` +
        `</div><div data-slot="card-content" class="px-6 py-5">` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-create&quot;}" class="flex flex-col gap-6" action="/admin/clients">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-create">` +
        `<fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-name">Name</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="Tasks" required id="field-name" name="name" aria-describedby="field-name-description">` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-name-description">What people see when this service asks them to sign in to the app.</p>` +
        `</fieldset><fieldset data-slot="field" data-invalid="" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-slug">Slug</label>` +
        `<input data-slot="input" data-size="md" class="${INPUT}" type="text" value="Tasks" spellcheck="false" required id="field-slug" name="slug" aria-describedby="field-slug-description field-slug-error" aria-invalid="true">` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-slug-description">Lowercase letters, digits and dashes. It names the app in addresses and logs, and cannot change.</p>` +
        `<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-slug-error">Bad slug.</p>` +
        `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-redirect_uris">Sign-in return addresses</label>` +
        `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" required id="field-redirect_uris" name="redirect_uris" aria-describedby="field-redirect_uris-description">https://t.example.test/cb</textarea>` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-redirect_uris-description">Where the app receives a sign-in, one https address per line. Each is matched character for character.</p>` +
        `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-post_logout_uris">Sign-out return addresses</label>` +
        `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" id="field-post_logout_uris" name="post_logout_uris" aria-describedby="field-post_logout_uris-description">` +
        `</textarea>` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-post_logout_uris-description">Where the app may send someone after signing out, one https address per line. Leave it empty for none.</p>` +
        `</fieldset>` +
        INVITE_FIELDS +
        `<button type="submit" data-slot="button" class="${BUTTON_SUBMIT}" data-ref="issuer-client-create">Register the app</button>` +
        `</form></div><div data-slot="card-footer" class="flex items-center gap-2 border-t border-border px-6 py-4">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients">Back to apps</a>` +
        `</div></div>`,
    );
  });
});

describe("AuthIssuerClientSecretView", () => {
  it("shows the client id and the secret once, warning they are not shown again", async () => {
    expect(
      await render(<AuthIssuerClientSecretView client={NOTES} secret='s3cr3t' rotated={false} routes={adminRoutes} icon={createFakeAuthIcon()} />),
    ).toBe(
      `<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-2xl">` +
        `<div data-slot="card-header" class="${CARD_HEADER}"><div data-slot="card-title" class="${CARD_TITLE}">` +
        `<h1 class="text-xl">Notes is registered</h1></div>` +
        `<div data-slot="card-description" class="${CARD_DESCRIPTION}">The app calls this service with its client id and this secret.</div>` +
        `</div><div data-slot="card-content" class="px-6 py-5 flex flex-col gap-6">` +
        `<div data-slot="alert" data-tone="warning" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-warning-foreground)] [--tone-soft-border:var(--color-status-warning-border)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-text:var(--color-warning-text)] [--tone:var(--color-warning)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]">` +
        `<div data-slot="alert-title" class="leading-none font-medium tracking-tight">Copy the secret now</div>` +
        `<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">It is not shown again. Store it where the app&#39;s deployment reads its secrets.</div>` +
        `</div><dl class="flex flex-col gap-3"><div class="flex flex-col gap-1">` +
        `<dt class="text-sm font-medium text-foreground">Client id</dt>` +
        `<dd class="${CODE_BLOCK}" data-ref="issuer-client-id">01920000-0000-7000-8000-000000000001</dd></div>` +
        `<div class="flex flex-col gap-1"><dt class="text-sm font-medium text-foreground">Client secret</dt>` +
        `<dd class="${CODE_BLOCK}" data-ref="issuer-client-secret">s3cr3t</dd></div></dl></div>` +
        `<div data-slot="card-footer" class="flex items-center gap-2 border-t border-border px-6 py-4">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001" data-ref="issuer-client-continue">Continue to Notes</a>` +
        `</div></div>`,
    );
  });

  it("says the previous secret keeps working after a rotation", async () => {
    expect(
      await render(<AuthIssuerClientSecretView client={NOTES} secret='s3cr3t' rotated routes={adminRoutes} icon={createFakeAuthIcon()} />),
    ).toBe(
      `<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-2xl">` +
        `<div data-slot="card-header" class="${CARD_HEADER}"><div data-slot="card-title" class="${CARD_TITLE}">` +
        `<h1 class="text-xl">A new secret for Notes</h1></div>` +
        `<div data-slot="card-description" class="${CARD_DESCRIPTION}">The app calls this service with its client id and this secret.</div>` +
        `</div><div data-slot="card-content" class="px-6 py-5 flex flex-col gap-6">` +
        `<div data-slot="alert" data-tone="warning" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-warning-foreground)] [--tone-soft-border:var(--color-status-warning-border)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-text:var(--color-warning-text)] [--tone:var(--color-warning)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]">` +
        `<div data-slot="alert-title" class="leading-none font-medium tracking-tight">Copy the secret now</div>` +
        `<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">It is not shown again. The previous secret keeps working until you retire it, so deploy this one first.</div>` +
        `</div><dl class="flex flex-col gap-3"><div class="flex flex-col gap-1">` +
        `<dt class="text-sm font-medium text-foreground">Client id</dt>` +
        `<dd class="${CODE_BLOCK}" data-ref="issuer-client-id">01920000-0000-7000-8000-000000000001</dd></div>` +
        `<div class="flex flex-col gap-1"><dt class="text-sm font-medium text-foreground">Client secret</dt>` +
        `<dd class="${CODE_BLOCK}" data-ref="issuer-client-secret">s3cr3t</dd></div></dl></div>` +
        `<div data-slot="card-footer" class="flex items-center gap-2 border-t border-border px-6 py-4">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001" data-ref="issuer-client-continue">Continue to Notes</a>` +
        `</div></div>`,
    );
  });
});

describe("AuthIssuerClientView", () => {
  it("offers the addresses, a new secret and disabling, retiring disabled with its reason while one secret works", async () => {
    const values = { redirectUris: "https://notes.example.test/auth/callback", postLogoutUris: "" };
    expect(
      await render(
        <AuthIssuerClientView
          client={COUNTED}
          values={values}
          access={INVITE}
          roles=''
          previousSecretLive={false}
          fieldError={null}
          tokens={TOKENS}
          history={[]}
          historyCursor={null}
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-2xl">` +
        `<div data-slot="card-header" class="${CARD_HEADER}"><div data-slot="card-title" class="${CARD_TITLE}">` +
        `<h1 class="text-xl">Notes</h1></div>` +
        `<div data-slot="card-description" class="${CARD_DESCRIPTION}">Slug <span class="font-mono">notes</span> · Client id <span class="font-mono break-all">01920000-0000-7000-8000-000000000001</span>` +
        `</div><div data-slot="card-action" class="col-start-2 row-span-2 row-start-1 self-start justify-self-end">` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-client-status">Enabled</span>` +
        `</div></div><div data-slot="card-content" class="px-6 py-5 flex flex-col gap-6">` +
        FACTS +
        `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Addresses</h2>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-uris&quot;}" class="flex flex-col gap-6" action="/admin/clients/01920000-0000-7000-8000-000000000001/uris">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-uris">` +
        `<fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-redirect_uris">Sign-in return addresses</label>` +
        `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" required id="field-redirect_uris" name="redirect_uris" aria-describedby="field-redirect_uris-description">https://notes.example.test/auth/callback</textarea>` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-redirect_uris-description">Where the app receives a sign-in, one https address per line. Each is matched character for character.</p>` +
        `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-post_logout_uris">Sign-out return addresses</label>` +
        `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" id="field-post_logout_uris" name="post_logout_uris" aria-describedby="field-post_logout_uris-description">` +
        `</textarea>` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-post_logout_uris-description">Where the app may send someone after signing out, one https address per line. Leave it empty for none.</p>` +
        `</fieldset>` +
        `<button type="submit" data-slot="button" class="${BUTTON_SUBMIT}" data-ref="issuer-uris-submit">Save the addresses</button>` +
        `</form></section>` +
        ACCESS_SECTION +
        `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
        ROLES_SECTION +
        `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
        `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Secret</h2>` +
        `<p class="max-w-prose text-sm text-pretty text-muted-foreground" data-ref="issuer-secret-slots">Only the current secret works. A new one leaves the current one working until you retire it.</p>` +
        `<div class="flex flex-wrap items-start gap-3">` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-rotate&quot;}" class="flex flex-col gap-2" action="/admin/clients/01920000-0000-7000-8000-000000000001/secret">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-rotate">` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" data-ref="issuer-rotate-submit">Issue a new secret</button>` +
        `</form>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-retire&quot;}" class="flex flex-col gap-2" action="/admin/clients/01920000-0000-7000-8000-000000000001/secret/retire">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-retire">` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" disabled aria-describedby="issuer-retire-reason" data-ref="issuer-retire-submit">Retire the previous secret</button>` +
        `<p id="issuer-retire-reason" class="text-sm text-muted-foreground">Only the current secret works, so there is nothing to retire.</p>` +
        `</form></div></section>` +
        `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
        `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Status</h2>` +
        `<p class="max-w-prose text-sm text-pretty text-muted-foreground">Disabling the app stops it signing anyone in, and every session it holds stops working at once.</p>` +
        `<button type="button" data-slot="button" class="${BUTTON_DESTRUCTIVE} self-start" command="show-modal" commandfor="issuer-disable" data-ref="issuer-disable-open">Disable this app</button>` +
        `<dialog id="issuer-disable" data-slot="dialog" role="alertdialog" aria-labelledby="issuer-disable-title" aria-describedby="issuer-disable-description" closedby="closerequest" class="rounded-box border-field border-border bg-popover text-popover-foreground shadow-lg max-w-md">` +
        `<div data-slot="dialog-header" class="${CARD_HEADER}"><h2 data-slot="dialog-title" id="issuer-disable-title" class="text-base font-semibold">Disable this app</h2></div>` +
        `<div data-slot="dialog-content" class="px-6 py-5"><p data-slot="dialog-description" id="issuer-disable-description" class="text-sm text-muted-foreground">Everyone signed in to Notes is signed out of it at once, and no one can sign in to it until you enable it again.</p></div>` +
        `<div data-slot="dialog-footer" class="flex items-center gap-2 border-t border-border px-6 py-4">` +
        `<button type="button" data-slot="dialog-close" command="close" commandfor="issuer-disable" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-sm px-3 text-sm border-transparent">Cancel</button>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-status&quot;}" action="/admin/clients/01920000-0000-7000-8000-000000000001/status">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-status"><input type="hidden" name="status" value="disabled">` +
        `<button type="submit" data-slot="button" class="${BUTTON_DESTRUCTIVE}" data-ref="issuer-disable-submit">Disable the app</button>` +
        `</form></div></dialog></section>` +
        EMPTY_HISTORY_SECTION +
        `</div>` +
        `<div data-slot="card-footer" class="items-center border-t border-border px-6 py-4 flex gap-6">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-client-members">Who has access</a>` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients">Back to apps</a>` +
        `</div></div>`,
    );
  });

  it("offers retiring and enabling for a disabled app holding a previous secret, a new secret disabled with its reason, the refused list marked at its field", async () => {
    const client = { ...COUNTED, disabledAt: 5 };
    expect(
      await render(
        <AuthIssuerClientView
          client={client}
          values={{ redirectUris: "x", postLogoutUris: "" }}
          access={INVITE}
          roles=''
          previousSecretLive
          fieldError={{ field: "redirect_uris", message: "Bad list." }}
          tokens={TOKENS}
          history={[]}
          historyCursor={null}
          routes={adminRoutes}
          icon={createFakeAuthIcon()}
        />,
      ),
    ).toBe(
      `<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-2xl">` +
        `<div data-slot="card-header" class="${CARD_HEADER}"><div data-slot="card-title" class="${CARD_TITLE}">` +
        `<h1 class="text-xl">Notes</h1></div>` +
        `<div data-slot="card-description" class="${CARD_DESCRIPTION}">Slug <span class="font-mono">notes</span> · Client id <span class="font-mono break-all">01920000-0000-7000-8000-000000000001</span>` +
        `</div><div data-slot="card-action" class="col-start-2 row-span-2 row-start-1 self-start justify-self-end">` +
        `<span data-slot="badge" data-tone="warning" data-appearance="soft" class="inline-flex items-center rounded-selector border-field font-medium px-2.5 py-0.5 text-xs [--tone-fg:var(--color-warning-foreground)] [--tone-soft-border:var(--color-status-warning-border)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-text:var(--color-warning-text)] [--tone:var(--color-warning)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-ref="issuer-client-status">Disabled</span>` +
        `</div></div><div data-slot="card-content" class="px-6 py-5 flex flex-col gap-6">` +
        FACTS +
        `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Addresses</h2>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-uris&quot;}" class="flex flex-col gap-6" action="/admin/clients/01920000-0000-7000-8000-000000000001/uris">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-uris">` +
        `<fieldset data-slot="field" data-invalid="" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-redirect_uris">Sign-in return addresses</label>` +
        `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" required id="field-redirect_uris" name="redirect_uris" aria-describedby="field-redirect_uris-description field-redirect_uris-error" aria-invalid="true">x</textarea>` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-redirect_uris-description">Where the app receives a sign-in, one https address per line. Each is matched character for character.</p>` +
        `<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-redirect_uris-error">Bad list.</p>` +
        `</fieldset><fieldset data-slot="field" data-orientation="vertical" class="${FIELD}">` +
        `<label data-slot="field-label" class="${FIELD_LABEL}" for="field-post_logout_uris">Sign-out return addresses</label>` +
        `<textarea data-slot="textarea" data-size="md" class="${TEXTAREA}" spellcheck="false" id="field-post_logout_uris" name="post_logout_uris" aria-describedby="field-post_logout_uris-description">` +
        `</textarea>` +
        `<p data-slot="field-description" class="text-sm leading-normal text-muted-foreground" id="field-post_logout_uris-description">Where the app may send someone after signing out, one https address per line. Leave it empty for none.</p>` +
        `</fieldset>` +
        `<button type="submit" data-slot="button" class="${BUTTON_SUBMIT}" data-ref="issuer-uris-submit">Save the addresses</button>` +
        `</form></section>` +
        ACCESS_SECTION +
        `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
        ROLES_SECTION +
        `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
        `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Secret</h2>` +
        `<p class="max-w-prose text-sm text-pretty text-muted-foreground" data-ref="issuer-secret-slots">The previous secret still works alongside the current one. Retire it once every deployment holds the current one.</p>` +
        `<div class="flex flex-wrap items-start gap-3">` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-rotate&quot;}" class="flex flex-col gap-2" action="/admin/clients/01920000-0000-7000-8000-000000000001/secret">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-rotate">` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" disabled aria-describedby="issuer-rotate-reason" data-ref="issuer-rotate-submit">Issue a new secret</button>` +
        `<p id="issuer-rotate-reason" class="text-sm text-muted-foreground">A new secret now would stop the previous one working. Retire it first, once every deployment holds the current one.</p>` +
        `</form>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-retire&quot;}" class="flex flex-col gap-2" action="/admin/clients/01920000-0000-7000-8000-000000000001/secret/retire">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-retire">` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" data-ref="issuer-retire-submit">Retire the previous secret</button>` +
        `</form></div></section>` +
        `<hr data-slot="separator" aria-orientation="horizontal" class="h-px w-full border-0 bg-border">` +
        `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">Status</h2>` +
        `<p class="max-w-prose text-sm text-pretty text-muted-foreground">The app signs nobody in while it is disabled. Enabling it lets people with access sign in again.</p>` +
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-status&quot;}" action="/admin/clients/01920000-0000-7000-8000-000000000001/status">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-status">` +
        `<input type="hidden" name="status" value="enabled">` +
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" data-ref="issuer-enable-submit">Enable this app</button>` +
        `</form></section>` +
        EMPTY_HISTORY_SECTION +
        `</div>` +
        `<div data-slot="card-footer" class="items-center border-t border-border px-6 py-4 flex gap-6">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-client-members">Who has access</a>` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients">Back to apps</a>` +
        `</div></div>`,
    );
  });
});

describe("the access fields", () => {
  const OPEN_NOTES = { ...COUNTED, access: { policy: "open" as const, defaultRole: "member" } };

  function accessOf(html: string) {
    const radios = findTags(html, 'name="access_policy"').map((tag) => readAttributes(tag));
    const role = readAttributes(html, 'name="default_role"');
    return {
      checked: radios.filter((radio) => "checked" in radio).map((radio) => radio.value),
      radiosInvalid: radios.map((radio) => radio["aria-invalid"] ?? null),
      policyError: readInnerMarkup(findElement(html, "p", 'id="field-access_policy-error"')),
      role: role.value,
      roleInvalid: role["aria-invalid"] ?? null,
      roleError: readInnerMarkup(findElement(html, "p", 'id="field-default_role-error"')),
    };
  }

  function clientPage(
    client: typeof COUNTED,
    access: { accessPolicy: string; defaultRole: string },
    fieldError: { field: string; message: string } | null,
  ) {
    return render(
      <AuthIssuerClientView
        client={client}
        values={{ redirectUris: "https://notes.example.test/auth/callback", postLogoutUris: "" }}
        access={access}
        roles=''
        previousSecretLive={false}
        fieldError={fieldError}
        tokens={TOKENS}
        history={[]}
        historyCursor={null}
        routes={adminRoutes}
        icon={createFakeAuthIcon()}
      />,
    );
  }

  it("checks the open choice, keeps the default role typed and marks only that field when it is refused", async () => {
    const html = await clientPage(OPEN_NOTES, { accessPolicy: "open", defaultRole: "Admin" }, { field: "default_role", message: "Bad role." });
    expect(accessOf(html)).toEqual({
      checked: ["open"],
      radiosInvalid: [null, null],
      policyError: "",
      role: "Admin",
      roleInvalid: "true",
      roleError: "Bad role.",
    });
  });

  it("marks both policy choices and leaves the default role unmarked when the policy is refused", async () => {
    const html = await clientPage(COUNTED, { accessPolicy: "public", defaultRole: "" }, { field: "access_policy", message: "Bad policy." });
    expect(accessOf(html)).toEqual({
      checked: [],
      radiosInvalid: ["true", "true"],
      policyError: "Bad policy.",
      role: "",
      roleInvalid: null,
      roleError: "",
    });
  });

  it("posts the access form to the app's own access path with its own token", async () => {
    const html = await clientPage(COUNTED, INVITE, null);
    const form = findElement(html, "form", 'action="/admin/clients/01920000-0000-7000-8000-000000000001/access"');
    expect([readAttribute(form, "method"), readAttribute(form, "value", 'name="_csrf"')]).toEqual(["post", "t-access"]);
  });

  it("warns that removing someone's access does not keep them out of an open app", async () => {
    const html = await clientPage(OPEN_NOTES, { accessPolicy: "open", defaultRole: "member" }, null);
    expect(readInnerMarkup(findElement(html, "p", 'data-ref="issuer-access-note"'))).toBe(
      "Removing someone&#39;s access does not keep them out: they get the default role again the next time they sign in. To keep one person out, make the app invite only.",
    );
  });

  it("gives no such warning for an invite app, even while an open policy is typed", async () => {
    const html = await clientPage(COUNTED, { accessPolicy: "open", defaultRole: "member" }, null);
    expect(findElements(html, "p", 'data-ref="issuer-access-note"')).toEqual([]);
  });

  it("checks the open choice and keeps the default role on the registration form", async () => {
    const values = {
      name: "Tasks",
      slug: "tasks",
      redirectUris: "https://t.example.test/cb",
      postLogoutUris: "",
      accessPolicy: "open",
      defaultRole: "member",
    };
    const html = await render(
      <AuthIssuerClientNewView values={values} fieldError={null} csrfToken='t-create' routes={adminRoutes} icon={createFakeAuthIcon()} />,
    );
    expect(accessOf(html)).toEqual({
      checked: ["open"],
      radiosInvalid: [null, null],
      policyError: "",
      role: "member",
      roleInvalid: null,
      roleError: "",
    });
  });
});

describe("FormRefusal", () => {
  it("shows a refusal naming no listed field in a destructive alert, escaping its words", async () => {
    expect(await render(<FormRefusal fieldError={{ field: "", message: HOSTILE_TEXT }} fields={["email"]} icon={createFakeAuthIcon()} />)).toBe(
      `<div data-slot="alert" data-tone="destructive" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-ref="issuer-form-refusal">` +
        `<div data-slot="alert-title" class="leading-none font-medium tracking-tight">That change was refused</div>` +
        `<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">${HOSTILE_TEXT_ESCAPED}</div></div>`,
    );
  });

  it.each([
    { name: "no refusal", fieldError: null },
    { name: "a refusal naming a listed field", fieldError: { field: "email", message: "Bad address." } },
  ])("renders nothing for $name", async ({ fieldError }) => {
    expect(await render(<FormRefusal fieldError={fieldError} fields={["email", "role"]} icon={createFakeAuthIcon()} />)).toBe("");
  });
});

describe("where each page shows a refusal", () => {
  const MESSAGE = "Refused here.";

  function placementOf(html: string) {
    return {
      alerts: findElements(html, "div", 'data-ref="issuer-form-refusal"').map((alert) =>
        readInnerMarkup(findElement(alert, "div", 'data-slot="alert-description"')),
      ),
      besideFields: readAttributeValues(html, "id", 'data-slot="field-error"'),
    };
  }

  function newPage(field: string) {
    const values = { name: "", slug: "", redirectUris: "", postLogoutUris: "", ...INVITE };
    return render(
      <AuthIssuerClientNewView
        values={values}
        fieldError={{ field, message: MESSAGE }}
        csrfToken='t-create'
        routes={adminRoutes}
        icon={createFakeAuthIcon()}
      />,
    );
  }

  function clientPage(field: string) {
    return render(
      <AuthIssuerClientView
        client={COUNTED}
        values={{ redirectUris: "", postLogoutUris: "" }}
        access={INVITE}
        roles=''
        previousSecretLive={false}
        fieldError={{ field, message: MESSAGE }}
        tokens={TOKENS}
        history={[]}
        historyCursor={null}
        routes={adminRoutes}
        icon={createFakeAuthIcon()}
      />,
    );
  }

  it.each(["name", "slug", "redirect_uris", "post_logout_uris", "access_policy", "default_role"])(
    "shows a refusal of %s beside it on the registration form, and no form-level alert",
    async (field) => {
      expect(placementOf(await newPage(field))).toEqual({ alerts: [], besideFields: [`field-${field}-error`] });
    },
  );

  it.each(["redirect_uris", "post_logout_uris", "access_policy", "default_role"])(
    "shows a refusal of %s beside it on the app's page, and no form-level alert",
    async (field) => {
      expect(placementOf(await clientPage(field))).toEqual({ alerts: [], besideFields: [`field-${field}-error`] });
    },
  );

  it.each([
    { name: "an oversized body, naming no field", field: "" },
    { name: "a field the form never declared", field: "nickname" },
    { name: "a field only the registration form declares", field: "slug" },
  ])("shows $name in one alert on the app's page, beside no field", async ({ field }) => {
    expect(placementOf(await clientPage(field))).toEqual({ alerts: [MESSAGE], besideFields: [] });
  });

  it.each([
    { name: "an oversized body, naming no field", field: "" },
    { name: "a field the form never declared", field: "nickname" },
  ])("shows $name in one alert on the registration form, beside no field", async ({ field }) => {
    expect(placementOf(await newPage(field))).toEqual({ alerts: [MESSAGE], besideFields: [] });
  });
});

describe("the history block", () => {
  const ADMIN_ID = "01920000-0000-7000-8000-00000000000a";
  const USER_ID = "01920000-0000-7000-8000-00000000000b";
  const JAN_2 = Date.UTC(2026, 0, 2, 9);
  const NEXT =
    "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-sm px-3 text-sm [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] border-transparent bg-transparent [--focus-ring:var(--color-ring)] text-foreground hover:bg-accent hover:text-accent-foreground";

  function entry(serial: number, event: Partial<AuthClientEvent>, emails: Partial<Omit<AuthIssuerClientHistoryEntry, "event">> = {}) {
    const id = `01920000-0000-7000-8000-0000000e${String(serial).padStart(4, "0")}`;
    return {
      event: { id, clientId: NOTES.id, userId: null, adminId: null, action: "client-updated" as const, at: JAN_2, ...event },
      adminEmail: emails.adminEmail ?? null,
      userEmail: emails.userEmail ?? null,
    };
  }

  function historyPage(history: readonly AuthIssuerClientHistoryEntry[], historyCursor: string | null) {
    return render(
      <AuthIssuerClientView
        client={COUNTED}
        values={{ redirectUris: "https://notes.example.test/auth/callback", postLogoutUris: "" }}
        access={INVITE}
        roles=''
        previousSecretLive={false}
        fieldError={null}
        tokens={TOKENS}
        history={history}
        historyCursor={historyCursor}
        routes={adminRoutes}
        icon={createFakeAuthIcon()}
      />,
    );
  }

  function entriesOf(html: string): string[][] {
    return findElements(html, "li", 'data-ref="issuer-client-event"').map((item) =>
      findElements(item, "span").map((span) => readInnerMarkup(span)),
    );
  }

  it("lists each change in the order given, escaping the addresses it names, and links the older changes at the cursor", async () => {
    const html = await historyPage(
      [
        entry(
          2,
          { action: "grant-role-changed", userId: USER_ID, adminId: ADMIN_ID },
          { adminEmail: HOSTILE_TEXT, userEmail: "grace@example.com" },
        ),
        entry(1, { action: "client-disabled" }),
      ],
      "01920000-0000-7000-8000-0000000e0001",
    );
    expect(findElements(html, "section").at(-1)).toBe(
      `<section class="flex flex-col gap-4"><h2 class="text-base font-semibold text-foreground">History</h2>` +
        `<ol data-ref="issuer-client-history" class="flex flex-col gap-3">` +
        `<li data-ref="issuer-client-event" class="flex flex-col gap-1"><span class="text-sm font-medium text-foreground">Role changed</span>` +
        `<span class="text-sm text-muted-foreground">grace@example.com</span>` +
        `<span class="text-sm text-muted-foreground"><time datetime="2026-01-02T09:00:00.000Z" class="tabular-nums">2026-01-02</time> by ${HOSTILE_TEXT_ESCAPED}</span></li>` +
        `<li data-ref="issuer-client-event" class="flex flex-col gap-1"><span class="text-sm font-medium text-foreground">Disabled</span>` +
        `<span class="text-sm text-muted-foreground"><time datetime="2026-01-02T09:00:00.000Z" class="tabular-nums">2026-01-02</time> by the system</span></li></ol>` +
        `<nav aria-label="History pages" data-slot="pagination" class="self-end"><ul data-slot="pagination-list" class="flex items-center gap-1"><li>` +
        `<a data-slot="pagination-next" class="${NEXT}" href="/admin/clients/01920000-0000-7000-8000-000000000001?after=01920000-0000-7000-8000-0000000e0001" data-ref="issuer-client-history-next">` +
        `<span class="sr-only">Older changes</span></a></li></ul></nav></section>`,
    );
  });

  it("offers no older changes without a cursor", async () => {
    const html = await historyPage([entry(1, {})], null);
    expect([entriesOf(html).length, findElements(html, "a", 'data-ref="issuer-client-history-next"')]).toEqual([1, []]);
  });

  it.each([
    { action: "client-created", label: "Registered" },
    { action: "client-updated", label: "Return addresses changed" },
    { action: "client-disabled", label: "Disabled" },
    { action: "client-enabled", label: "Enabled" },
    { action: "client-access-changed", label: "Who can sign in changed" },
    { action: "secret-rotated", label: "New secret issued" },
    { action: "secret-retired", label: "Previous secret retired" },
  ] as const)("names $action in words, with no account line", async ({ action, label }) => {
    const html = await historyPage([entry(1, { action: action as AuthClientEventAction })], null);
    expect(entriesOf(html)).toEqual([[label, `<time datetime="2026-01-02T09:00:00.000Z" class="tabular-nums">2026-01-02</time> by the system`]]);
  });

  it.each([
    { action: "grant-added", label: "Access granted" },
    { action: "grant-role-changed", label: "Role changed" },
    { action: "grant-revoked", label: "Access revoked" },
    { action: "grant-auto", label: "Access granted on first sign-in" },
  ] as const)("names $action in words, with the account it is about, or a deleted account once that address is gone", async ({ action, label }) => {
    const html = await historyPage(
      [entry(2, { action, userId: USER_ID }, { userEmail: "grace@example.com" }), entry(1, { action, userId: USER_ID })],
      null,
    );
    expect(entriesOf(html).map((spans) => spans.slice(0, 2))).toEqual([
      [label, "grace@example.com"],
      [label, "a deleted account"],
    ]);
  });

  it.each([
    { name: "the administrator's address", adminId: ADMIN_ID, adminEmail: "ada@example.com", actor: "ada@example.com" },
    { name: "the system, where no administrator acted", adminId: null, adminEmail: null, actor: "the system" },
    { name: "a removed administrator, once that address is gone", adminId: ADMIN_ID, adminEmail: null, actor: "a removed administrator" },
  ])("names $name as who made the change", async ({ adminId, adminEmail, actor }) => {
    const html = await historyPage([entry(1, { adminId }, { adminEmail })], null);
    expect(entriesOf(html).map((spans) => spans.at(-1))).toEqual([
      `<time datetime="2026-01-02T09:00:00.000Z" class="tabular-nums">2026-01-02</time> by ${actor}`,
    ]);
  });
});
