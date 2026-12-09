/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createFakeAuthIcon, HOSTILE_TEXT } from "../../web/web.fixture";
import { adminRoutes, NOTES } from "./admin.fixture";
import { AuthIssuerClientNewView, AuthIssuerClientSecretView, AuthIssuerClientsView, AuthIssuerClientView } from "./client-views";
import {
  BADGE_SUCCESS,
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

const TOKENS = { uris: "t-uris", rotate: "t-rotate", retire: "t-retire", status: "t-status" };

describe("AuthIssuerClientsView", () => {
  it("lists each app with its slug and its status in words, escaping its name, and links the next page", async () => {
    expect(
      await render(
        <AuthIssuerClientsView clients={[{ ...NOTES, name: HOSTILE_TEXT }]} nextCursor='notes' routes={adminRoutes} icon={createFakeAuthIcon()} />,
      ),
    ).toBe(
      `<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">` +
        `<div class="flex items-center justify-between gap-4">` +
        `<h1 class="text-xl font-semibold text-foreground">Apps</h1>` +
        `<a href="/admin/clients/new" data-ref="issuer-client-new" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]" data-slot="button">Register an app</a>` +
        `</div><section data-slot="table-scroll" aria-label="Apps" tabindex="0" class="${TABLE_SCROLL}">` +
        `<table data-slot="table" data-size="md" class="${TABLE}"><thead data-slot="table-header">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0">` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Name</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Slug</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">Status</th>` +
        `<th data-slot="table-head" class="text-start font-medium text-muted-foreground">` +
        `<span class="sr-only">Manage</span></th></tr></thead><tbody data-slot="table-body">` +
        `<tr data-slot="table-row" class="border-b border-border last:border-b-0" data-ref="issuer-client-row">` +
        `<td data-slot="table-cell">Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</td>` +
        `<td data-slot="table-cell" class="font-mono">notes</td><td data-slot="table-cell">` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-client-status">Enabled</span>` +
        `</td><td data-slot="table-cell">` +
        `<a data-slot="link" data-tone="primary" data-decoration="hover" class="${LINK_HOVER}" href="/admin/clients/01920000-0000-7000-8000-000000000001" data-ref="issuer-client-manage">Manage</a>` +
        `</td></tr></tbody></table></section><nav aria-label="App pages" data-slot="pagination" class="self-end">` +
        `<ul data-slot="pagination-list" class="flex items-center gap-1"><li>` +
        `<a data-slot="pagination-next" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-sm px-3 text-sm [--tone:var(--color-foreground)] [--tone-fg:var(--color-background)] [--tone-text:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft-border:var(--color-border)] border-transparent bg-transparent [--focus-ring:var(--color-ring)] text-foreground hover:bg-accent hover:text-accent-foreground" href="/admin/clients?after=notes" data-ref="issuer-client-next">` +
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
        `<a href="/admin/clients/new" data-ref="issuer-client-new" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]" data-slot="button">Register an app</a>` +
        `</div></div></div>`,
    );
  });
});

describe("AuthIssuerClientNewView", () => {
  it("keeps what was typed and marks the refused field three ways, its message beside it", async () => {
    const values = { name: "Tasks", slug: "Tasks", redirectUris: "https://t.example.test/cb", postLogoutUris: "" };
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
        `<div data-slot="alert" data-tone="warning" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone:var(--color-warning)] [--tone-fg:var(--color-warning-foreground)] [--tone-text:var(--color-warning-text)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft-border:var(--color-status-warning-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]">` +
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
        `<div data-slot="alert" data-tone="warning" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone:var(--color-warning)] [--tone-fg:var(--color-warning-foreground)] [--tone-text:var(--color-warning-text)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft-border:var(--color-status-warning-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]">` +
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
    const uris = { redirectUris: "https://notes.example.test/auth/callback", postLogoutUris: "" };
    expect(
      await render(
        <AuthIssuerClientView client={NOTES} uris={uris} fieldError={null} tokens={TOKENS} routes={adminRoutes} icon={createFakeAuthIcon()} />,
      ),
    ).toBe(
      `<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-2xl">` +
        `<div data-slot="card-header" class="${CARD_HEADER}"><div data-slot="card-title" class="${CARD_TITLE}">` +
        `<h1 class="text-xl">Notes</h1></div>` +
        `<div data-slot="card-description" class="${CARD_DESCRIPTION}">Slug <span class="font-mono">notes</span> · Client id <span class="font-mono break-all">01920000-0000-7000-8000-000000000001</span>` +
        `</div><div data-slot="card-action" class="col-start-2 row-span-2 row-start-1 self-start justify-self-end">` +
        `<span data-slot="badge" data-tone="success" data-appearance="soft" class="${BADGE_SUCCESS}" data-ref="issuer-client-status">Enabled</span>` +
        `</div></div><div data-slot="card-content" class="px-6 py-5 flex flex-col gap-6">` +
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
        `<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;t-status&quot;}" action="/admin/clients/01920000-0000-7000-8000-000000000001/status">` +
        `<input data-slot="form-csrf" type="hidden" name="_csrf" value="t-status">` +
        `<input type="hidden" name="status" value="disabled">` +
        `<button type="submit" data-slot="button" class="state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-destructive)] [--tone-fg:var(--color-destructive-foreground)] [--tone-text:var(--color-destructive-text)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft-border:var(--color-status-danger-border)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]" data-ref="issuer-status-submit">Disable this app</button>` +
        `</form></section></div>` +
        `<div data-slot="card-footer" class="items-center border-t border-border px-6 py-4 flex gap-6">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-client-members">Who has access</a>` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients">Back to apps</a>` +
        `</div></div>`,
    );
  });

  it("offers retiring and enabling for a disabled app holding a previous secret, a new secret disabled with its reason, the refused list marked at its field", async () => {
    const client = { ...NOTES, disabledAt: 5, previousSecretHash: new Uint8Array(32) };
    expect(
      await render(
        <AuthIssuerClientView
          client={client}
          uris={{ redirectUris: "x", postLogoutUris: "" }}
          fieldError={{ field: "redirect_uris", message: "Bad list." }}
          tokens={TOKENS}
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
        `<span data-slot="badge" data-tone="warning" data-appearance="soft" class="inline-flex items-center rounded-selector border-field font-medium px-2.5 py-0.5 text-xs [--tone:var(--color-warning)] [--tone-fg:var(--color-warning-foreground)] [--tone-text:var(--color-warning-text)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft-border:var(--color-status-warning-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" data-ref="issuer-client-status">Disabled</span>` +
        `</div></div><div data-slot="card-content" class="px-6 py-5 flex flex-col gap-6">` +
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
        `<button type="submit" data-slot="button" class="${BUTTON_NEUTRAL_OUTLINE}" data-ref="issuer-status-submit">Enable this app</button>` +
        `</form></section></div>` +
        `<div data-slot="card-footer" class="items-center border-t border-border px-6 py-4 flex gap-6">` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients/01920000-0000-7000-8000-000000000001/members" data-ref="issuer-client-members">Who has access</a>` +
        `<a data-slot="link" data-tone="primary" data-decoration="underline" class="${LINK}" href="/admin/clients">Back to apps</a>` +
        `</div></div>`,
    );
  });
});
