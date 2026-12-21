/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import {
  AUTH_STEP_HEADING_CLASS,
  attrOf,
  attrsOf,
  elementOf,
  elementsOf,
  HOSTILE_TEXT,
  HOSTILE_TEXT_ESCAPED,
  tagOf,
  textOf,
  valuesOf,
} from "../web.fixture";
import { AUTH_EMAIL_CHANGE_ID, EmailChangeConfirmView, EmailChangeView } from "./email-change";
import type { EmailChangeConfirmState, EmailChangeConfirmViewProps, EmailChangeViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert" | "mail">;

function emailChange(props: Partial<EmailChangeViewProps> = {}) {
  return render(
    <EmailChangeView
      currentEmail='ada@example.com'
      submitPath='/account/email-change'
      accountPath='/account/passkeys'
      csrfToken='csrf-1'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("EmailChangeView", () => {
  it("names the address in force so the visitor can see what they are replacing, escaped", async () => {
    expect(textOf(await emailChange({ currentEmail: HOSTILE_TEXT }), "p", 'data-slot="auth-step-description"')).toBe(
      `You sign in with ${HOSTILE_TEXT_ESCAPED}.`,
    );
  });

  it("posts one new-address field with the CSRF token merged into `hx-headers`", async () => {
    const html = await emailChange();
    expect(tagOf(html, 'data-slot="form"')).toBe(
      '<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}" class="flex flex-col gap-6" ' +
        'action="/account/email-change" hx-post="/account/email-change" hx-target="#auth-email-change" hx-swap="outerHTML">',
    );
    expect(valuesOf(html, "name")).toEqual(["_csrf", "email"]);
  });

  it("keeps the address the visitor typed, escaped, across a refusal", async () => {
    const html = await emailChange({ email: HOSTILE_TEXT, fieldError: "That address is already in use." });
    expect(attrOf(html, 'id="field-email"', "value")).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("carries the invalid triple on a refused address", async () => {
    const html = await emailChange({ fieldError: "That address is already in use." });
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBe("");
    expect(attrOf(html, 'id="field-email"', "aria-invalid")).toBe("true");
    expect(elementOf(html, "p", 'id="field-email-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-email-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        "That address is already in use.</p>",
    );
  });
});

describe("EmailChangeView's page layout and refusals", () => {
  it("is one page: a <main> carrying the form's swap target, holding the one h1, with the way back under it", async () => {
    const html = await emailChange();
    expect({
      main: attrOf(html, 'data-slot="auth-layout"', "id"),
      h1: [...html.matchAll(/<h1[^>]*>(.*?)<\/h1>/g)].map((match) => match[1]),
      back: textOf(elementOf(html, "div", 'data-slot="auth-step-links"'), "a", 'data-slot="link"'),
      submit: textOf(html, "button", 'type="submit"'),
    }).toEqual({ main: AUTH_EMAIL_CHANGE_ID, h1: ["Change your email address"], back: "Back to your account", submit: "Send confirmation link" });
  });

  it("names the attempt's refusal in a titled alert, and sums up a refused field in the error summary linking to it", async () => {
    const attempt = await emailChange({ error: "A change of address was requested recently." });
    const field = await emailChange({ fieldError: "That address is already in use." });
    expect({
      attempt: [textOf(attempt, "div", 'data-slot="alert-title"'), elementsOf(attempt, "div", 'data-ref="auth-error-summary"').length],
      field: [
        textOf(field, "div", 'data-slot="alert-title"'),
        attrOf(field, 'data-ref="auth-error-summary"', "data-tone"),
        attrOf(field, 'data-slot="link"', "href"),
      ],
    }).toEqual({ attempt: ["Your address was not changed", 0], field: ["1 problem to fix", "destructive", "#field-email"] });
  });
});

describe("EmailChangeView once the confirmation has gone out", () => {
  it("replaces the form with a titled success alert naming both addresses", async () => {
    const html = await emailChange({ sentTo: "grace@example.com" });
    expect(elementOf(html, "div", 'data-tone="success"')).toBe(
      '<div data-slot="alert" data-tone="success" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 ' +
        "text-sm [--tone:var(--color-success)] [--tone-fg:var(--color-success-foreground)] [--tone-text:var(--color-success-text)] " +
        "[--tone-soft:var(--color-status-success-subtle)] [--tone-soft-fg:var(--color-status-success-subtle-foreground)] " +
        "[--tone-soft-border:var(--color-status-success-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) " +
        '[--focus-ring:var(--color-ring)]" data-ref="email-change-sent">' +
        '<svg data-slot="icon" class="size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-mail"></use></svg>' +
        '<div data-slot="alert-title" class="leading-none font-medium tracking-tight">Confirmation sent</div>' +
        '<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">Open the link we sent to ' +
        "grace@example.com. Until then you keep signing in with ada@example.com.</div></div>",
    );
  });

  it("renders no form at all in that state, so the change cannot be requested twice by reload", async () => {
    const html = await emailChange({ sentTo: "grace@example.com" });
    expect(tagOf(html, 'data-slot="form"')).toBe("");
    expect(valuesOf(html, "name")).toEqual([]);
  });

  it("keeps the way back to the account either way", async () => {
    expect(attrOf(await emailChange(), 'data-slot="link"', "href")).toBe("/account/passkeys");
    expect(attrOf(await emailChange({ sentTo: "grace@example.com" }), 'data-slot="link"', "href")).toBe("/account/passkeys");
  });
});

type ConfirmingLink = Partial<Omit<Extract<EmailChangeConfirmState, { status: "confirming" }>, "status">>;

function confirmPage({
  stage = "approve",
  address = "grace@example.com",
  token = "link-token-1",
  ...props
}: Partial<EmailChangeConfirmViewProps> & ConfirmingLink = {}) {
  return render(
    <EmailChangeConfirmView
      state={{ status: "confirming", stage, address, token }}
      submitPath='/email/confirm'
      signinPath='/auth/signin'
      accountPath='/account'
      csrfToken='csrf-1'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("EmailChangeView and its Turnstile challenge", () => {
  const WIDGET = { siteKey: "site-key", action: "auth-email-change" };

  it("renders the widget the props carry, deferred to the submit press and seen only when Cloudflare asks", async () => {
    const attrs = attrsOf(await emailChange({ turnstile: WIDGET }), 'data-scope="turnstile"');
    expect({
      sitekey: attrs["data-sitekey"],
      action: attrs["data-action"],
      challenge: attrs["data-challenge"],
      appearance: attrs["data-appearance"],
    }).toEqual({ sitekey: "site-key", action: "auth-email-change", challenge: "submit", appearance: "interaction-only" });
  });

  it("places the widget inside the form, immediately before the submit button", async () => {
    const form = elementOf(await emailChange({ turnstile: WIDGET }), "form", 'action="/account/email-change"');
    const [, afterWidget] = form.split(elementOf(form, "div", 'data-scope="turnstile"'));
    const submit = elementOf(form, "button", 'type="submit"');
    expect({ follows: afterWidget?.slice(0, submit.length), label: textOf(submit, "button", 'type="submit"') }).toEqual({
      follows: submit,
      label: "Send confirmation link",
    });
  });

  it("renders no widget without the prop, and neither form nor widget once the confirmation has gone out", async () => {
    const sent = await emailChange({ turnstile: WIDGET, sentTo: "new@example.com" });
    expect({
      bare: elementsOf(await emailChange(), "div", 'data-scope="turnstile"'),
      sent: { widgets: elementsOf(sent, "div", 'data-scope="turnstile"'), forms: elementsOf(sent, "form", 'data-slot="form"') },
    }).toEqual({ bare: [], sent: { widgets: [], forms: [] } });
  });

  it("submits over htmx into its own <main>, keeping the native action", async () => {
    const html = await emailChange({ turnstile: WIDGET });
    const form = attrsOf(html, 'data-slot="form"');
    expect({
      action: form.action,
      post: form["hx-post"],
      target: form["hx-target"],
      swap: form["hx-swap"],
      card: attrsOf(html, 'data-slot="auth-layout"').id,
    }).toEqual({
      action: "/account/email-change",
      post: "/account/email-change",
      target: `#${AUTH_EMAIL_CHANGE_ID}`,
      swap: "outerHTML",
      card: "auth-email-change",
    });
  });
});

describe("EmailChangeConfirmView", () => {
  it("asks the account's own inbox to approve the move to the new address", async () => {
    const html = await confirmPage({ stage: "approve" });
    expect(textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`)).toBe("Approve the new email address");
    expect(textOf(html, "p", 'data-slot="auth-step-description"')).toBe(
      "Someone signed in to your account asked to move it to grace@example.com; approve only if that was you.",
    );
    expect(textOf(html, "button", 'type="submit"')).toBe("Approve the change");
  });

  it("asks the new inbox to confirm the move, warning that every session signs out", async () => {
    const html = await confirmPage({ stage: "move" });
    expect(textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`)).toBe("Confirm your new email address");
    expect(textOf(html, "p", 'data-slot="auth-step-description"')).toBe(
      "Once grace@example.com is the address you sign in with, every session signs out.",
    );
    expect(textOf(html, "button", 'type="submit"')).toBe("Confirm the new address");
  });

  it("escapes the address at both stages", async () => {
    expect(textOf(await confirmPage({ stage: "approve", address: HOSTILE_TEXT }), "p", 'data-slot="auth-step-description"')).toBe(
      `Someone signed in to your account asked to move it to ${HOSTILE_TEXT_ESCAPED}; approve only if that was you.`,
    );
    expect(textOf(await confirmPage({ stage: "move", address: HOSTILE_TEXT }), "p", 'data-slot="auth-step-description"')).toBe(
      `Once ${HOSTILE_TEXT_ESCAPED} is the address you sign in with, every session signs out.`,
    );
  });

  for (const stage of ["approve", "move"] as const) {
    it(`posts the ${stage} link's token and the CSRF token to the submit path, so opening the link changes nothing`, async () => {
      const html = await confirmPage({ stage });
      expect(tagOf(html, 'data-slot="form"')).toBe(
        '<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}" class="flex flex-col gap-6" ' +
          'action="/email/confirm">',
      );
      expect(attrsOf(html, 'data-slot="form-csrf"')).toEqual({ "data-slot": "form-csrf", type: "hidden", name: "_csrf", value: "csrf-1" });
      expect(attrsOf(html, 'name="token"')).toEqual({ type: "hidden", name: "token", value: "link-token-1" });
      expect(valuesOf(html, "name")).toEqual(["_csrf", "token"]);
    });
  }

  it("escapes a hostile link token in the hidden field", async () => {
    expect(attrOf(await confirmPage({ token: HOSTILE_TEXT }), 'name="token"', "value")).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("sends the CSRF token under a renamed header", async () => {
    expect(attrOf(await confirmPage({ csrfHeader: "X-App-Csrf" }), 'data-slot="form"', "hx-headers")).toBe(
      "{&quot;X-App-Csrf&quot;:&quot;csrf-1&quot;}",
    );
  });

  it("appends the caller's class to its root and renders the heading at the level asked", async () => {
    const html = await confirmPage({ class: "mt-8", level: 2 });
    expect(attrOf(html, 'data-slot="auth-step"', "class").split(" ").slice(-1)).toEqual(["mt-8"]);
    expect(textOf(html, "h2", `class="${AUTH_STEP_HEADING_CLASS}"`)).toBe("Approve the new email address");
    expect(textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`)).toBe("");
  });

  it("offers the account home as the way off a link still being answered, which signs in first where the visitor is not", async () => {
    for (const stage of ["approve", "move"] as const) {
      const html = await confirmPage({ stage });
      expect([valuesOf(html, "href"), textOf(html, "a", 'data-slot="link"')]).toEqual([["/account"], "Go to your account"]);
    }
  });
});

async function answered(state: EmailChangeConfirmState) {
  const html = await confirmPage({ state });
  return {
    heading: textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`),
    descriptions: elementsOf(html, "p", 'data-slot="auth-step-description"').length,
    alert: attrsOf(html, 'data-slot="alert"')["data-ref"],
    tone: attrOf(html, 'data-slot="alert"', "data-tone"),
    title: textOf(html, "div", 'data-slot="alert-title"'),
    description: textOf(html, "div", 'data-slot="alert-description"'),
    forms: elementsOf(html, "form", 'data-slot="form"').length,
    links: elementsOf(html, "a", 'data-slot="link"').map((link) => [
      attrOf(link, 'data-slot="link"', "href"),
      textOf(link, "a", 'data-slot="link"'),
    ]),
  };
}

describe("EmailChangeConfirmView once the link is answered or refused", () => {
  const CASES: readonly { name: string; state: EmailChangeConfirmState; expected: Awaited<ReturnType<typeof answered>> }[] = [
    {
      name: "points an approved link at the second link in the new inbox, and offers the account home as the way off",
      state: { status: "forwarded", sentTo: "grace.new@example.com" },
      expected: {
        heading: "Check your new inbox",
        descriptions: 0,
        alert: "email-change-forwarded",
        tone: "success",
        title: "One step left",
        description: "We sent a link to grace.new@example.com. Your address changes only once you open it there.",
        forms: 0,
        links: [["/account", "Go to your account"]],
      },
    },
    {
      name: "names the address a moved account now signs in with, and sends the signed-out visitor to sign-in",
      state: { status: "moved", address: "grace.new@example.com" },
      expected: {
        heading: "Email address changed",
        descriptions: 0,
        alert: "email-change-moved",
        tone: "success",
        title: "Address changed",
        description: "You now sign in with grace.new@example.com. Every session was signed out, so sign in again.",
        forms: 0,
        links: [["/auth/signin", "Go to sign-in"]],
      },
    },
    {
      name: "tells the holder of a replaced link to use the latest email, with no form to post it again",
      state: { status: "replaced" },
      expected: {
        heading: "Change your email address",
        descriptions: 0,
        alert: "email-change-refused",
        tone: "destructive",
        title: "This link was replaced",
        description: "A newer request replaced it. Use the link in the latest email we sent.",
        forms: 0,
        links: [["/auth/signin", "Go to sign-in"]],
      },
    },
    {
      name: "refuses an expired or spent link, with no form to post it again",
      state: { status: "unusable" },
      expected: {
        heading: "Change your email address",
        descriptions: 0,
        alert: "email-change-refused",
        tone: "destructive",
        title: "This link can&#39;t be used",
        description: "It has expired or was already used. Ask for the change again from your account.",
        forms: 0,
        links: [["/auth/signin", "Go to sign-in"]],
      },
    },
  ];

  for (const { name, state, expected } of CASES) {
    it(name, async () => {
      expect(await answered(state)).toEqual(expected);
    });
  }

  it("leaves no state without a way off the page", async () => {
    const states: readonly EmailChangeConfirmState[] = [
      { status: "confirming", stage: "approve", address: "grace@example.com", token: "t" },
      { status: "confirming", stage: "move", address: "grace@example.com", token: "t" },
      ...CASES.map((one) => one.state),
    ];
    const ways = await Promise.all(states.map(async (state) => (await answered(state)).links.length));
    expect(ways).toEqual(states.map(() => 1));
  });

  it("escapes the address it forwarded to and the one it moved to", async () => {
    expect([
      (await answered({ status: "forwarded", sentTo: HOSTILE_TEXT })).description,
      (await answered({ status: "moved", address: HOSTILE_TEXT })).description,
    ]).toEqual([
      `We sent a link to ${HOSTILE_TEXT_ESCAPED}. Your address changes only once you open it there.`,
      `You now sign in with ${HOSTILE_TEXT_ESCAPED}. Every session was signed out, so sign in again.`,
    ]);
  });
});
