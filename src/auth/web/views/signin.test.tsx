/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { PASSKEY, PASSKEY_SCOPE } from "../../passkey-contract";
import { attrOf, attrsOf, elementOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf, textOf, valuesOf } from "../web.fixture";
import { SigninView } from "./signin";
import type { SigninViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert" | "mail">;

const BUTTON_BASE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap " +
  "focus-ring motion-safe:transition-colors h-control-md px-4 text-sm ";

const PRIMARY_CLASS =
  `${BUTTON_BASE}[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] ` +
  "[--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] " +
  "[--tone-soft-border:var(--color-primary-soft-border)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] " +
  "hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]";

function signin(props: Partial<SigninViewProps> = {}) {
  return render(<SigninView submitPath='/auth/signin' signupPath='/auth/signup' csrfToken='csrf-1' icon={AppIcon} {...props} />);
}

describe("SigninView", () => {
  it("renders the address field as the primary affordance when email-OTP is primary", async () => {
    expect(tagOf(await signin(), 'id="field-email"')).toBe(
      '<input data-slot="input" data-size="md" class="state-busy state-disabled state-invalid field-chrome focus-ring h-control-md text-sm" ' +
        'type="email" autocomplete="email" autofocus required id="field-email" name="email" aria-describedby="field-email-description">',
    );
  });

  it("keeps the address the visitor typed, escaped, across a refusal", async () => {
    const html = await signin({ email: HOSTILE_TEXT, fieldError: "That address was not accepted." });
    expect(attrOf(html, 'id="field-email"', "value")).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("carries `data-invalid`, `aria-invalid` and an icon together on a refused field", async () => {
    const html = await signin({ fieldError: "That address was not accepted." });
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBe("");
    expect(attrOf(html, 'id="field-email"', "aria-invalid")).toBe("true");
    expect(elementOf(html, "p", 'id="field-email-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-email-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        "That address was not accepted.</p>",
    );
  });

  it("leaves the field valid and renders no error paragraph when nothing was refused", async () => {
    const html = await signin();
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBeUndefined();
    expect(elementOf(html, "p", 'id="field-email-error"')).toBe("");
  });

  it("names the failure in a titled destructive alert, so status is never color alone", async () => {
    expect(elementOf(await signin({ error: "Too many attempts. Try again in an hour." }), "div", 'data-tone="destructive"')).toBe(
      '<div data-slot="alert" data-tone="destructive" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 ' +
        "text-sm [--tone:var(--color-destructive)] [--tone-fg:var(--color-destructive-foreground)] [--tone-text:var(--color-destructive-text)] " +
        "[--tone-soft:var(--color-status-danger-subtle)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] " +
        "[--tone-soft-border:var(--color-status-danger-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) " +
        '[--focus-ring:var(--color-ring)]">' +
        '<svg data-slot="icon" class="size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        '<div data-slot="alert-title" class="leading-none font-medium tracking-tight">Sign-in failed</div>' +
        '<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">Too many attempts. Try again in an hour.</div>' +
        "</div>",
    );
  });

  it("says the account's codes were unlocked in a titled success alert, only where it was", async () => {
    const unlocked = await signin({ unlocked: true });
    expect({
      alert: elementsOf(unlocked, "div", 'data-ref="signin-unlocked"').length,
      tone: attrOf(unlocked, 'data-ref="signin-unlocked"', "data-tone"),
      title: textOf(unlocked, "div", 'data-slot="alert-title"'),
      plain: elementsOf(await signin(), "div", 'data-ref="signin-unlocked"').length,
      refused: elementsOf(await signin({ unlocked: false }), "div", 'data-ref="signin-unlocked"').length,
    }).toEqual({ alert: 1, tone: "success", title: "Sign-in codes unlocked", plain: 0, refused: 0 });
  });

  it("merges the CSRF token into `hx-headers` and renders exactly one hidden field for it", async () => {
    const html = await signin();
    expect(tagOf(html, 'data-slot="form"')).toBe(
      '<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}" class="flex flex-col gap-6" ' +
        'action="/auth/signin" hx-post="/auth/signin" hx-target="#auth-signin" hx-swap="outerHTML">',
    );
    expect(valuesOf(html, "value")).toEqual(["csrf-1"]);
  });
});

describe("SigninView, whose props carry no factor configuration", () => {
  it("draws the address field and one primary control, and no passkey or authenticator-app affordance", async () => {
    const html = await signin();
    expect({
      emailField: tagOf(html, 'id="field-email"') !== "",
      primaries: valuesOf(html, "class").filter((cls) => cls === PRIMARY_CLASS || cls === `${PRIMARY_CLASS} w-full`).length,
      passkeyScope: tagOf(html, `data-scope="${PASSKEY_SCOPE}"`),
      passkeyTrigger: tagOf(html, `data-ref="${PASSKEY.trigger}"`),
      authenticatorNamed: /authenticator/.test(html),
      heading: textOf(html, "h1", 'class="text-xl"'),
    }).toEqual({ emailField: true, primaries: 1, passkeyScope: "", passkeyTrigger: "", authenticatorNamed: false, heading: "Sign in" });
  });
});

describe("SigninView and its Turnstile challenge", () => {
  const WIDGET = { siteKey: "site-key", action: "auth-signin" };
  const challengeOf = (html: string) => {
    const attrs = attrsOf(html, 'data-scope="turnstile"');
    return {
      scope: attrs["data-scope"],
      sitekey: attrs["data-sitekey"],
      action: attrs["data-action"],
      challenge: attrs["data-challenge"],
      appearance: attrs["data-appearance"],
    };
  };

  it("renders the widget bound to the auth-signin action, held to the press and shown only for an interaction", async () => {
    expect(challengeOf(await signin({ turnstile: WIDGET }))).toEqual({
      scope: "turnstile",
      sitekey: "site-key",
      action: "auth-signin",
      challenge: "submit",
      appearance: "interaction-only",
    });
  });

  it("places the widget immediately before the submit button", async () => {
    const form = elementOf(await signin({ turnstile: WIDGET }), "form", 'action="/auth/signin"');
    const widget = elementOf(form, "div", 'data-scope="turnstile"');
    const submit = elementOf(form, "button", 'type="submit"');
    expect({ follows: form.indexOf(widget) + widget.length === form.indexOf(submit), label: textOf(submit, "button", 'type="submit"') }).toEqual({
      follows: true,
      label: "Sign in",
    });
  });

  it("renders no widget when the deployment guards no such form", async () => {
    expect(elementsOf(await signin(), "div", 'data-scope="turnstile"')).toEqual([]);
  });

  for (const [label, props] of [
    ["with a widget", { turnstile: WIDGET }],
    ["without one", {}],
  ] as const) {
    it(`submits over htmx into its own card, keeping the native action, ${label}`, async () => {
      const html = await signin(props);
      const form = attrsOf(html, 'data-slot="form"');
      expect({
        action: form.action,
        post: form["hx-post"],
        target: form["hx-target"],
        swap: form["hx-swap"],
        card: attrsOf(html, 'data-slot="card"').id,
      }).toEqual({ action: "/auth/signin", post: "/auth/signin", target: "#auth-signin", swap: "outerHTML", card: "auth-signin" });
    });
  }
});

describe("SigninView and the app the sign-in continues to", () => {
  it("names the registered app in the header when given one, and renders no journey line otherwise", async () => {
    const named = elementOf(await signin({ appName: "Notes" }), "div", 'data-slot="card-header"');
    expect({
      named: textOf(named, "span", 'data-ref="journey-app-name"'),
      unnamed: elementsOf(await signin(), "div", 'data-ref="journey-app"'),
    }).toEqual({ named: "Notes", unnamed: [] });
  });
});
