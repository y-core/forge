/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { resolveButtonClasses } from "../../../ui/core/button";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { createAuthPaths } from "../paths";
import { defineAccountRoutes } from "../routes";
import { attrOf, documentOrderOf, elementOf, elementsOf, tagOf, textOf } from "../web.fixture";
import { AUTH_FACTORS_ID, AuthFactorsTrigger, AuthFactorsView } from "./factors";
import type { AuthFactorRow, AuthFactorsViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"key">;

const fixedAccount = createAuthPaths(defineAccountRoutes("/account"));

const CONFIRMED_AT = 1735689600000;

const LAST_USED_AT = 1738368000000;

function words(element: string): string {
  return element.replace(/<[^>]*>/g, "");
}

function headings(html: string): string[] {
  return [...html.matchAll(/<(h[1-6])[\s>][\s\S]*?<\/\1>/g)].map((match) => `${match[1]} ${words(match[0])}`);
}

function hrefs(elements: readonly string[]): string[] {
  return elements.map((element) => /href="([^"]*)"/.exec(element)?.[1] ?? "");
}

const OFFERED: readonly AuthFactorRow[] = [
  { kind: "email-otp", state: "always", at: null, lastUsedAt: null },
  { kind: "passkey", state: "enrolled", at: CONFIRMED_AT, lastUsedAt: null },
  { kind: "totp-app", state: "none", at: null, lastUsedAt: null },
];

function panel(props: Partial<AuthFactorsViewProps> = {}) {
  return render(<AuthFactorsView factors={OFFERED} icon={AppIcon} {...props} />);
}

describe("AuthFactorsView", () => {
  it("lays the methods out as one table labeled Sign-in methods, with Method, Status and an action column", async () => {
    const html = await panel();
    expect({
      tables: elementsOf(html, "table", 'data-slot="table"').length,
      label: attrOf(html, 'data-slot="table-scroll"', "aria-label"),
      heads: elementsOf(html, "th", 'data-slot="table-head"').map(words),
      rows: elementsOf(html, "tr", 'data-ref="factor"').length,
    }).toEqual({ tables: 1, label: "Sign-in methods", heads: ["Method", "Status", "Action"], rows: 3 });
  });

  it("names the action column for a screen reader only", async () => {
    expect(textOf(elementsOf(await panel(), "th", 'data-slot="table-head"')[2] ?? "", "span", 'class="sr-only"')).toBe("Action");
  });

  it("wraps the table in no card and no section of its own", async () => {
    const html = await panel();
    expect({ card: tagOf(html, 'data-slot="card"'), section: tagOf(html, 'data-slot="auth-account-section"') }).toEqual({ card: "", section: "" });
  });

  it("names every offered method", async () => {
    expect(elementsOf(await panel(), "span", 'data-ref="factor-name"').map(words)).toEqual(["Emailed code", "Passkey", "Authenticator app"]);
  });

  it.each([
    { state: "always", label: "Always on", tone: "success" },
    { state: "enrolled", label: "On", tone: "success" },
    { state: "pending", label: "Unconfirmed", tone: "warning" },
    { state: "none", label: "Off", tone: "neutral" },
  ] as const)("reports $state as a $tone dot beside the words $label, never the dot alone", async ({ state, label, tone }) => {
    const html = await panel({ factors: [{ kind: "totp-app", state, at: state === "pending" ? CONFIRMED_AT : null, lastUsedAt: null }] });
    const cell = elementOf(html, "span", 'data-ref="factor-state"');
    expect({
      dot: attrOf(cell, 'data-slot="status"', "data-tone"),
      hidden: attrOf(cell, 'data-slot="status"', "aria-hidden"),
      words: words(cell),
    }).toEqual({ dot: tone, hidden: "true", words: label });
  });

  it("describes no method in the table: a method cell holds its name and date alone", async () => {
    const html = await panel({ factors: [...OFFERED, { kind: "recovery-code", state: "none", at: null, lastUsedAt: null }] });
    expect(elementsOf(html, "tr", 'data-ref="factor"').map((row) => words(elementOf(row, "td", 'data-slot="table-cell"')))).toEqual([
      "Emailed code",
      "PasskeyAdded 2025-01-01",
      "Authenticator app",
      "Recovery codes",
    ]);
  });

  it("dates a method by its last use where it has one, else by when it was added, and dates nothing it has no date for", async () => {
    const html = await panel({
      factors: [
        { kind: "email-otp", state: "always", at: null, lastUsedAt: null },
        { kind: "passkey", state: "enrolled", at: CONFIRMED_AT, lastUsedAt: LAST_USED_AT },
        { kind: "totp-app", state: "enrolled", at: CONFIRMED_AT, lastUsedAt: null },
      ],
    });
    expect(elementsOf(html, "span", 'data-ref="factor-at"').map(words)).toEqual(["Last used 2025-02-01", "Added 2025-01-01"]);
  });

  it("says when an enrollment was only started", async () => {
    const html = await panel({ factors: [{ kind: "totp-app", state: "pending", at: CONFIRMED_AT, lastUsedAt: null }] });
    expect(elementsOf(html, "span", 'data-ref="factor-at"').map(words)).toEqual(["Started 2025-01-01"]);
  });

  it("offers a ghost Manage on a method in use and a ghost Set up on one that is off, each to its own page", async () => {
    const html = await panel({
      manage: fixedAccount,
      factors: [...OFFERED, { kind: "recovery-code", state: "pending", at: CONFIRMED_AT, lastUsedAt: null }],
    });
    const actions = elementsOf(html, "a", 'data-ref="factor-manage"');
    expect({
      labels: actions.map(words),
      hrefs: hrefs(actions),
      classes: actions.map((action) => attrOf(action, 'data-ref="factor-manage"', "class")),
    }).toEqual({
      labels: ["Manage", "Set up", "Manage"],
      hrefs: ["/account/passkeys", "/account/totp", "/account/recovery-codes"],
      classes: Array(3).fill(resolveButtonClasses({ appearance: "ghost", tone: "neutral", size: "sm" })),
    });
  });

  it("offers no action on the emailed code, which has no page of its own", async () => {
    const html = await panel({ manage: fixedAccount, factors: [OFFERED[0] as AuthFactorRow] });
    expect(elementsOf(html, "a", 'data-ref="factor-manage"')).toEqual([]);
  });

  it("links the holder to their session list, once a holder's paths are given", async () => {
    const html = await panel({ manage: fixedAccount });
    expect(hrefs(elementsOf(html, "a", 'data-ref="factors-sessions"'))).toEqual([fixedAccount.sessions()]);
  });

  it("offers no session link when no holder's paths are given", async () => {
    expect(elementsOf(await panel(), "a", 'data-ref="factors-sessions"')).toEqual([]);
  });

  it("offers no action at all to an administrator, who is given no holder's paths", async () => {
    expect(elementsOf(await panel({ reset: { path: "/r", csrfToken: "t" } }), "a", 'data-ref="factor-manage"')).toEqual([]);
  });

  it("lists no registered passkey, which the passkeys page owns", async () => {
    const html = await panel();
    expect({ list: elementsOf(html, "ul", 'data-ref="passkey-list"'), none: tagOf(html, 'data-ref="passkey-none"') }).toEqual({
      list: [],
      none: "",
    });
  });

  it("designs the empty state for a deployment offering no factor at all, in place of the table", async () => {
    const html = await panel({ factors: [] });
    expect({
      table: elementsOf(html, "table", 'data-slot="table"'),
      title: elementsOf(html, "h2", 'data-slot="empty-state-title"').map(words),
    }).toEqual({ table: [], title: ["No sign-in methods offered"] });
  });

  it("names the page at h1 by default, with the empty state under it at h2", async () => {
    expect(headings(await panel({ factors: [] }))).toEqual(["h1 Sign-in methods", "h2 No sign-in methods offered"]);
  });

  it("takes its heading level from the host, and nests every heading under it", async () => {
    expect(headings(await panel({ factors: [], level: 3 }))).toEqual(["h3 Sign-in methods", "h4 No sign-in methods offered"]);
  });

  it("puts the administrator's actions under their own h2, after the table, only where an administrator's forms are given", async () => {
    const form = { path: "/admin/users/u2/factors/reset", csrfToken: "t" };
    const html = await panel({ reset: form });
    expect({
      reset: headings(html),
      clearLocks: headings(await panel({ clearLocks: form })),
      holder: headings(await panel({ manage: fixedAccount })),
      order: documentOrderOf(html, 'id="auth-factors-admin-heading"', 'data-slot="table"'),
    }).toEqual({
      reset: ["h1 Sign-in methods", "h2 Administrator actions", "h2 Reset second factors"],
      clearLocks: ["h1 Sign-in methods", "h2 Administrator actions"],
      holder: ["h1 Sign-in methods"],
      order: ['data-slot="table"', 'id="auth-factors-admin-heading"'],
    });
  });

  it("is a page of its own at level 1: one <main> carrying the panel's id, holding the one h1", async () => {
    const html = await panel();
    expect({
      main: attrOf(html, 'data-slot="auth-layout"', "id"),
      mains: html.match(/<main[\s>]/g)?.length,
      h1: elementsOf(html, "h1", 'class="text-xl').length,
    }).toEqual({ main: AUTH_FACTORS_ID, mains: 1, h1: 1 });
  });

  it("is a bare section at level 1 too where the page's own frame holds the <main>", async () => {
    const html = await panel({ bare: true });
    expect({
      section: attrOf(html, 'data-slot="auth-step"', "id"),
      mains: html.match(/<main[\s>]/g),
      h1: elementsOf(html, "h1", 'class="text-xl').length,
    }).toEqual({ section: AUTH_FACTORS_ID, mains: null, h1: 1 });
  });

  it("is a bare section carrying the panel's id below level 1, so the fragment an admin page swaps in holds no <main>", async () => {
    const html = await panel({ level: 2 });
    expect({ section: attrOf(html, 'data-slot="auth-step"', "id"), mains: html.match(/<main[\s>]/g) }).toEqual({
      section: AUTH_FACTORS_ID,
      mains: null,
    });
  });

  it("labels the administrator's section by its own heading", async () => {
    const html = await panel({ reset: { path: "/r", csrfToken: "t" } });
    expect(
      elementsOf(html, "section", 'data-slot="auth-account-section"').map((section) => {
        const labelledBy = attrOf(section, 'data-slot="auth-account-section"', "aria-labelledby");
        return [labelledBy, words(elementOf(section, "h2", `id="${labelledBy}"`))];
      }),
    ).toEqual([["auth-factors-admin-heading", "Administrator actions"]]);
  });
});

describe("AuthFactorsView after a step-up by recovery code", () => {
  const REPAIR = "Replace the sign-in method you lost, or continue and do it later from your account.";

  it("counts the codes left, singular and plural, and offers the repair now or later", async () => {
    const notices = [];
    for (const recovered of [1, 0, 9]) notices.push(textOf(await panel({ recovered }), "div", 'data-slot="alert-description"'));
    expect(notices).toEqual([`1 unused code left. ${REPAIR}`, `0 unused codes left. ${REPAIR}`, `9 unused codes left. ${REPAIR}`]);
  });

  it("says nothing about recovery on a panel reached any other way", async () => {
    expect(tagOf(await panel(), 'data-ref="factors-recovered"')).toBe("");
  });

  it("links the app replacement after the notice's copy when the holder's app can be replaced", async () => {
    const html = await panel({ recovered: 2, replaceAppPath: "/account/totp/replace" });
    expect([words(elementOf(html, "div", 'data-slot="alert-description"')), attrOf(html, 'data-ref="factors-replace-app"', "href")]).toEqual([
      "2 unused codes left. Replace the sign-in method you lost, or continue and do it later from your account. If it was your authenticator app, replace it.",
      "/account/totp/replace",
    ]);
  });

  it.each([
    { label: "the app the way on names", appName: "Notes", expected: "Continue to Notes" },
    { label: "no app", appName: null, expected: "Continue" },
  ])("offers the way on as a primary button naming $label", async ({ appName, expected }) => {
    const html = await panel({ recovered: 2, onward: { href: "/authorize?client_id=c", appName } });
    expect(elementOf(html, "a", 'data-ref="auth-continue"')).toBe(
      `<a href="/authorize?client_id=c" data-ref="auth-continue" class="${resolveButtonClasses({ class: "w-full" })}" data-slot="button">${expected}</a>`,
    );
  });

  it("offers no way on when none was carried", async () => {
    expect(tagOf(await panel({ recovered: 2 }), 'data-ref="auth-continue"')).toBe("");
  });
});

describe("AuthFactorsView's administrative reset", () => {
  it("posts the reset from a dialog the opening button only opens, carrying its own token", async () => {
    const html = await panel({ reset: { path: "/admin/users/u2/factors/reset", csrfToken: "csrf-reset" } });
    const form = elementOf(html, "form", 'action="/admin/users/u2/factors/reset"');
    expect({
      post: attrOf(form, "hx-post", "hx-post"),
      confirm: words(elementOf(elementOf(html, "dialog", 'id="auth-factors-reset"'), "p", 'data-slot="dialog-description"')),
      opener: attrOf(html, 'data-ref="factors-reset-open"', "type"),
      token: attrOf(form, 'name="_csrf"', "value"),
      button: words(elementOf(form, "button", 'data-ref="factors-reset-submit"')),
    }).toEqual({
      post: "/admin/users/u2/factors/reset",
      confirm: "Remove every second factor and recovery code on this account, and sign it out everywhere? This cannot be undone.",
      opener: "button",
      token: "csrf-reset",
      button: "Reset second factors",
    });
  });

  it("draws no paragraph beside the reset, which its confirmation states", async () => {
    const html = await panel({ reset: { path: "/admin/users/u2/factors/reset", csrfToken: "csrf-reset" } });
    expect(elementsOf(elementOf(html, "form", 'action="/admin/users/u2/factors/reset"'), "p", "class=")).toEqual([]);
  });

  it("sends the token on a renamed CSRF header when the app configured one", async () => {
    const html = await panel({ reset: { path: "/admin/users/u2/factors/reset", csrfToken: "csrf-reset", csrfHeader: "X-Custom-CSRF" } });
    expect(attrOf(html, "hx-headers", "hx-headers")).toBe("{&quot;X-Custom-CSRF&quot;:&quot;csrf-reset&quot;}");
  });

  it("offers no reset on a panel given none, which is what the account holder reads", async () => {
    expect(tagOf(await panel({ manage: fixedAccount }), 'data-ref="factors-reset-submit"')).toBe("");
  });
});

describe("AuthFactorsView's administrative lock clearing", () => {
  const UNLOCK = { path: "/admin/users/u2/factors/unlock", csrfToken: "csrf-unlock" };

  it("posts an unconfirmed lock clearing to the path it is given, on a neutral button carrying its own token", async () => {
    const html = await panel({ clearLocks: UNLOCK });
    const form = elementOf(html, "form", 'action="/admin/users/u2/factors/unlock"');
    expect({
      post: attrOf(form, "hx-post", "hx-post"),
      confirm: tagOf(form, "hx-confirm"),
      token: attrOf(form, 'name="_csrf"', "value"),
      button: words(elementOf(form, "button", 'data-ref="factors-clear-locks"')),
      tone: attrOf(form, 'data-ref="factors-clear-locks"', "class"),
      notes: elementsOf(form, "p", "class="),
    }).toEqual({
      post: "/admin/users/u2/factors/unlock",
      confirm: "",
      token: "csrf-unlock",
      button: "Clear locks",
      tone: resolveButtonClasses({ tone: "neutral", class: "self-start" }),
      notes: [],
    });
  });

  it("offers no lock clearing on a panel given none, which is what the account holder reads", async () => {
    const html = await panel({ manage: fixedAccount });
    expect({
      form: elementsOf(html, "form", 'action="/admin/users/u2/factors/unlock"'),
      button: tagOf(html, 'data-ref="factors-clear-locks"'),
    }).toEqual({ form: [], button: "" });
  });
});

describe("AuthFactorsView's administrative forms and the level they swap", () => {
  const FORMS = { reset: { path: "/r", csrfToken: "t" }, clearLocks: { path: "/u", csrfToken: "t" } };
  const swapOf = (html: string, path: string) => {
    const form = elementOf(html, "form", `action="${path}"`);
    return {
      target: attrOf(form, "hx-target", "hx-target"),
      swap: attrOf(form, "hx-swap", "hx-swap"),
      select: attrOf(form, "hx-select", "hx-select"),
    };
  };

  it("on a full page, selects the page's own root out of the answer, so the <main> is replaced by a <main>", async () => {
    const html = await panel(FORMS);
    const page = { target: `#${AUTH_FACTORS_ID}`, swap: "outerHTML", select: `#${AUTH_FACTORS_ID}` };
    expect({ reset: swapOf(html, "/r"), clearLocks: swapOf(html, "/u") }).toEqual({ reset: page, clearLocks: page });
  });

  it("nested in a host page, selects nothing, so the bare panel the answer holds replaces the panel", async () => {
    const html = await panel({ ...FORMS, level: 2 });
    const nested = { target: `#${AUTH_FACTORS_ID}`, swap: "outerHTML", select: "" };
    expect({ reset: swapOf(html, "/r"), clearLocks: swapOf(html, "/u") }).toEqual({ reset: nested, clearLocks: nested });
  });
});

describe("AuthFactorsTrigger", () => {
  it("fetches the panel and replaces itself with it", async () => {
    const html = await render(<AuthFactorsTrigger loadPath='/account/factors' />);
    expect(elementsOf(html, "a", 'data-ref="factors-trigger"')).toHaveLength(1);
    expect(attrOf(html, 'data-ref="factors-trigger"', "href")).toBe("/account/factors");
    expect(attrOf(html, 'data-ref="factors-trigger"', "hx-get")).toBe("/account/factors");
    expect(attrOf(html, 'data-ref="factors-trigger"', "hx-swap")).toBe("outerHTML");
    expect(words(elementOf(html, "a", 'data-ref="factors-trigger"'))).toBe("Show factors");
  });

  it("takes the host's own wording for the panel it opens", async () => {
    const html = await render(<AuthFactorsTrigger loadPath='/admin/users/u1/factors' label='Show their factors' />);
    expect(words(elementOf(html, "a", 'data-ref="factors-trigger"'))).toBe("Show their factors");
  });
});
