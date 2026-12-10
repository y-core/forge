/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { PASSKEY_SCOPE } from "../../passkey-contract";
import { attrOf, attrsOf, elementOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf, textOf, valuesOf } from "../web.fixture";
import { SignupView } from "./signup";
import type { SignupViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

function signup(props: Partial<SignupViewProps> = {}) {
  return render(
    <SignupView submitPath='/auth/signup' signinPath='/auth/signin' csrfToken='csrf-1' addsSecondFactor={false} icon={AppIcon} {...props} />,
  );
}

describe("SignupView", () => {
  it("posts one address field to the sign-up path, with the CSRF token merged into `hx-headers`", async () => {
    expect(tagOf(await signup(), 'data-slot="form"')).toBe(
      '<form data-slot="form" method="post" hx-headers="{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}" class="flex flex-col gap-6" ' +
        'action="/auth/signup" hx-post="/auth/signup" hx-target="#auth-signup" hx-swap="outerHTML">',
    );
  });

  it("tells the visitor a six-digit code is coming where no length is given, which is forge's own OTP length", async () => {
    expect(textOf(await signup(), "div", 'data-slot="card-description"')).toBe("We email you a six-digit code to confirm the address.");
  });

  it("states the length of the code the deployment emails", async () => {
    expect(textOf(await signup({ codeDigits: 8 }), "div", 'data-slot="card-description"')).toBe(
      "We email you an eight-digit code to confirm the address.",
    );
  });

  it("promises a second factor only where one is mandatory, without naming a kind", async () => {
    const described = async (addsSecondFactor: boolean) => textOf(await signup({ addsSecondFactor }), "div", 'data-slot="card-description"');

    expect({ adds: await described(true), none: await described(false) }).toEqual({
      adds: "We email you a six-digit code to confirm the address. You then add a second factor.",
      none: "We email you a six-digit code to confirm the address.",
    });
  });

  it("renders exactly one submitted field beyond the CSRF input", async () => {
    const html = await signup();
    expect(valuesOf(html, "name")).toEqual(["_csrf", "email"]);
  });

  it("keeps the address the visitor typed, escaped, across a refusal", async () => {
    const html = await signup({ email: HOSTILE_TEXT, fieldError: "That address is already in use." });
    expect(attrOf(html, 'id="field-email"', "value")).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("carries the invalid triple on a refused address", async () => {
    const html = await signup({ fieldError: "That address is already in use." });
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBe("");
    expect(attrOf(html, 'id="field-email"', "aria-invalid")).toBe("true");
    expect(elementOf(html, "p", 'id="field-email-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-email-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        "That address is already in use.</p>",
    );
  });

  it("names the failure in a titled alert when the attempt as a whole was refused", async () => {
    const html = await signup({ error: "Sign-ups are closed." });
    expect(textOf(html, "div", 'data-slot="alert-title"')).toBe("We could not use that address");
    expect(textOf(html, "div", 'data-slot="alert-description"')).toBe("Sign-ups are closed.");
  });

  it("links back to sign-in rather than dead-ending a visitor who already has an account", async () => {
    expect(attrOf(await signup(), 'data-slot="link"', "href")).toBe("/auth/signin");
  });
});

describe("SignupView and the second factor it may announce", () => {
  it("renders the same single-address form whether or not a second factor follows", async () => {
    const shapes = new Set<string>();
    for (const addsSecondFactor of [false, true]) {
      const html = await signup({ addsSecondFactor });
      shapes.add(`${valuesOf(html, "name").join(",")}|${tagOf(html, `data-scope="${PASSKEY_SCOPE}"`)}`);
    }
    expect([...shapes]).toEqual(["_csrf,email|"]);
  });

  it("offers no passkey and no authenticator affordance at all", async () => {
    const html = await signup();
    expect(tagOf(html, `data-scope="${PASSKEY_SCOPE}"`)).toBe("");
    expect(/passkey|authenticator/.test(textOf(html, "div", 'data-slot="card-content"'))).toBe(false);
  });
});

describe("SignupView and its Turnstile challenge", () => {
  const WIDGET = { siteKey: "site-key", action: "auth-signup" };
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

  it("renders the widget bound to the auth-signup action, held to the press and shown only for an interaction", async () => {
    expect(challengeOf(await signup({ turnstile: WIDGET }))).toEqual({
      scope: "turnstile",
      sitekey: "site-key",
      action: "auth-signup",
      challenge: "submit",
      appearance: "interaction-only",
    });
  });

  it("places the widget immediately before the submit button", async () => {
    const form = elementOf(await signup({ turnstile: WIDGET }), "form", 'action="/auth/signup"');
    const widget = elementOf(form, "div", 'data-scope="turnstile"');
    const submit = elementOf(form, "button", 'type="submit"');
    expect({ follows: form.indexOf(widget) + widget.length === form.indexOf(submit), label: textOf(submit, "button", 'type="submit"') }).toEqual({
      follows: true,
      label: "Sign up",
    });
  });

  it("renders no widget when the deployment guards no such form", async () => {
    expect(elementsOf(await signup(), "div", 'data-scope="turnstile"')).toEqual([]);
  });

  for (const [label, props] of [
    ["with a widget", { turnstile: WIDGET }],
    ["without one", {}],
  ] as const) {
    it(`submits over htmx into its own card, keeping the native action, ${label}`, async () => {
      const html = await signup(props);
      const form = attrsOf(html, 'data-slot="form"');
      expect({
        action: form.action,
        post: form["hx-post"],
        target: form["hx-target"],
        swap: form["hx-swap"],
        card: attrsOf(html, 'data-slot="card"').id,
      }).toEqual({ action: "/auth/signup", post: "/auth/signup", target: "#auth-signup", swap: "outerHTML", card: "auth-signup" });
    });
  }
});

describe("SignupView and the app the sign-in continues to", () => {
  it("names the registered app in the header when given one, and renders no journey line otherwise", async () => {
    const named = elementOf(await signup({ appName: "Notes" }), "div", 'data-slot="card-header"');
    expect({
      named: textOf(named, "span", 'data-ref="journey-app-name"'),
      unnamed: elementsOf(await signup(), "div", 'data-ref="journey-app"'),
    }).toEqual({ named: "Notes", unnamed: [] });
  });
});
