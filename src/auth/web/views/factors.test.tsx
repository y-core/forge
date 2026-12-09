/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { resolveButtonClasses } from "../../../ui/core/button";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthCredential } from "../../types";
import { createAuthPaths } from "../paths";
import { defineAccountRoutes } from "../routes";
import { attrOf, elementOf, elementsOf, tagOf, textOf } from "../web.fixture";
import { AuthFactorsTrigger, AuthFactorsView } from "./factors";
import type { AuthFactorRow, AuthFactorsViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"key">;

const fixedAccount = createAuthPaths(defineAccountRoutes("/account"));

const CONFIRMED_AT = 1735689600000;

function words(element: string): string {
  return element.replace(/<[^>]*>/g, "");
}

function headings(html: string): string[] {
  return [...html.matchAll(/<(h[1-6])[\s>][\s\S]*?<\/\1>/g)].map((match) => `${match[1]} ${words(match[0])}`);
}

function hrefs(elements: readonly string[]): string[] {
  return elements.map((element) => /href="([^"]*)"/.exec(element)?.[1] ?? "");
}

function credential(overrides: Partial<AuthCredential> = {}): AuthCredential {
  return {
    id: "c1",
    userId: "u1",
    credentialId: "cid-1",
    publicKey: new Uint8Array(0) as Uint8Array<ArrayBuffer>,
    algorithm: -7,
    signCount: 0,
    transports: [],
    backupEligible: false,
    backedUp: false,
    label: "Work laptop",
    lastUsedAt: null,
    createdAt: CONFIRMED_AT,
    updatedAt: CONFIRMED_AT,
    ...overrides,
  };
}

const OFFERED: readonly AuthFactorRow[] = [
  { kind: "email-otp", state: "always", at: null },
  { kind: "passkey", state: "enrolled", at: CONFIRMED_AT },
  { kind: "totp-app", state: "none", at: null },
];

function panel(props: Partial<AuthFactorsViewProps> = {}) {
  return render(<AuthFactorsView factors={OFFERED} passkeys={[credential()]} icon={AppIcon} {...props} />);
}

describe("AuthFactorsView", () => {
  it("names every offered factor and the state it is in", async () => {
    const html = await panel();
    expect(elementsOf(html, "span", 'data-ref="factor-name"').map(words)).toEqual(["Emailed code", "Passkey", "Authenticator app"]);
    expect(elementsOf(html, "span", 'data-ref="factor-state"').map(words)).toEqual(["Always available", "Enrolled", "Not enrolled"]);
  });

  it("says the emailed code signs a visitor in and every other factor is a second factor", async () => {
    const html = await panel({ factors: [...OFFERED, { kind: "recovery-code", state: "none", at: null }] });
    const notes = elementsOf(html, "li", 'data-ref="factor"').map((row) => words(elementOf(row, "span", 'class="max-w-prose')));
    expect(notes).toEqual([
      "How you sign in: a single-use code sent to the address on this account.",
      "A second factor: the screen lock or security key held by a registered device.",
      "A second factor: a rotating code from an authenticator app.",
      "Single-use codes. Each code works once, in place of a second factor you can&#39;t reach.",
    ]);
  });

  it("dates an enrollment it has a date for, and dates nothing it does not", async () => {
    expect(elementsOf(await panel(), "span", 'data-ref="factor-at"').map(words)).toEqual(["Enrolled 2025-01-01"]);
  });

  it("says when an enrollment was only started", async () => {
    const html = await panel({ factors: [{ kind: "totp-app", state: "pending", at: CONFIRMED_AT }] });
    expect(elementsOf(html, "span", 'data-ref="factor-state"').map(words)).toEqual(["Unconfirmed"]);
    expect(elementsOf(html, "span", 'data-ref="factor-at"').map(words)).toEqual(["Started 2025-01-01"]);
  });

  it("offers a management link for each factor with a page, once a holder's paths are given", async () => {
    const html = await panel({ manage: fixedAccount });
    expect(hrefs(elementsOf(html, "a", 'data-ref="factor-manage"'))).toEqual(["/account/passkeys", "/account/totp"]);
  });

  it("links the holder to their session list, once a holder's paths are given", async () => {
    const html = await panel({ manage: fixedAccount });
    expect(hrefs(elementsOf(html, "a", 'data-ref="factors-sessions"'))).toEqual([fixedAccount.sessions()]);
  });

  it("offers no session link when no holder's paths are given", async () => {
    expect(elementsOf(await panel(), "a", 'data-ref="factors-sessions"')).toEqual([]);
  });

  it("offers no management link at all when no holder's paths are given", async () => {
    expect(elementsOf(await panel(), "a", 'data-ref="factor-manage"')).toEqual([]);
  });

  it("lists each registered passkey by the name it carries", async () => {
    const html = await panel({ passkeys: [credential(), credential({ id: "c2", label: null })] });
    expect(elementsOf(html, "span", 'data-ref="passkey-label"').map(words)).toEqual(["Work laptop", "Unnamed passkey"]);
  });

  it("says so where no passkey is registered, rather than rendering an empty list", async () => {
    const html = await panel({ passkeys: [] });
    expect(elementsOf(html, "ul", 'data-ref="passkey-list"')).toEqual([]);
    expect(elementsOf(html, "p", 'data-ref="passkey-none"').length).toBe(1);
  });

  it("designs the empty state for a deployment offering no factor at all", async () => {
    const html = await panel({ factors: [] });
    expect(elementsOf(html, "ul", 'data-ref="factor-list"')).toEqual([]);
    expect(elementsOf(html, "h3", 'data-slot="empty-state-title"').map(words)).toEqual(["No factors offered"]);
  });

  it("names the page at h1 by default, with its subsections at h2 and the empty state under them at h3", async () => {
    const html = await panel({ factors: [] });
    expect(headings(html)).toEqual(["h1 Factors", "h2 Factors offered", "h3 No factors offered", "h2 Registered passkeys"]);
  });

  it("takes its heading level from the host, and nests every heading under it", async () => {
    const html = await panel({ factors: [], level: 3 });
    expect(headings(html)).toEqual(["h3 Factors", "h4 Factors offered", "h5 No factors offered", "h4 Registered passkeys"]);
  });

  it("labels its section by its own heading", async () => {
    const html = await panel();
    expect(attrOf(html, 'data-ref="factors"', "aria-labelledby")).toBe("auth-factors-heading");
    expect(elementOf(html, "h1", 'id="auth-factors-heading"')).toBe(
      '<h1 id="auth-factors-heading" class="text-lg font-semibold text-foreground">Factors</h1>',
    );
  });
});

describe("AuthFactorsView after a step-up by recovery code", () => {
  const REPAIR =
    "If your authenticator app or passkey no longer works, add a new one below before you remove the old one, then generate a new set of codes.";

  it("counts the codes left, singular and plural, and says how to repair a broken method", async () => {
    const notices = [];
    for (const recovered of [1, 0, 9]) notices.push(textOf(await panel({ recovered }), "div", 'data-slot="alert-description"'));
    expect(notices).toEqual([
      `You have 1 unused code left. ${REPAIR}`,
      `You have 0 unused codes left. ${REPAIR}`,
      `You have 9 unused codes left. ${REPAIR}`,
    ]);
  });

  it("says nothing about recovery on a panel reached any other way", async () => {
    expect(tagOf(await panel(), 'data-ref="factors-recovered"')).toBe("");
  });
});

describe("AuthFactorsView's administrative reset", () => {
  it("posts a confirm-guarded reset to the path it is given, carrying its own token", async () => {
    const html = await panel({ reset: { path: "/admin/users/u2/factors/reset", csrfToken: "csrf-reset" } });
    const form = elementOf(html, "form", 'action="/admin/users/u2/factors/reset"');
    expect({
      post: attrOf(form, "hx-post", "hx-post"),
      confirm: attrOf(form, "hx-confirm", "hx-confirm"),
      token: attrOf(form, 'name="_csrf"', "value"),
      button: words(elementOf(form, "button", 'data-ref="factors-reset"')),
    }).toEqual({
      post: "/admin/users/u2/factors/reset",
      confirm: "Remove every second factor and recovery code on this account? This cannot be undone.",
      token: "csrf-reset",
      button: "Reset second factors",
    });
  });

  it("says what the reset removes, and that a required second factor is enrolled again before anything else", async () => {
    const html = await panel({ reset: { path: "/admin/users/u2/factors/reset", csrfToken: "csrf-reset" } });
    expect(words(elementOf(elementOf(html, "form", 'action="/admin/users/u2/factors/reset"'), "p", 'class="max-w-prose'))).toBe(
      "Remove every second factor and recovery code on this account, and sign it out everywhere. The holder then signs in with an emailed code and adds any mandatory second factor before reaching anything else.",
    );
  });

  it("sends the token on a renamed CSRF header when the app configured one", async () => {
    const html = await panel({ reset: { path: "/admin/users/u2/factors/reset", csrfToken: "csrf-reset", csrfHeader: "X-Custom-CSRF" } });
    expect(attrOf(html, "hx-headers", "hx-headers")).toBe("{&quot;X-Custom-CSRF&quot;:&quot;csrf-reset&quot;}");
  });

  it("offers no reset on a panel given none, which is what the account holder reads", async () => {
    expect(tagOf(await panel({ manage: fixedAccount }), 'data-ref="factors-reset"')).toBe("");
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
      note: words(elementOf(form, "p", 'class="max-w-prose')),
    }).toEqual({
      post: "/admin/users/u2/factors/unlock",
      confirm: "",
      token: "csrf-unlock",
      button: "Clear locks",
      tone: resolveButtonClasses({ tone: "neutral", class: "self-start" }),
      note: "Unlock an authenticator app or emailed sign-in codes that too many wrong codes locked. Every factor stays as it is, and the holder is told.",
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
