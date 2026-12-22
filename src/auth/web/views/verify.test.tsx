/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { PASSKEY, PASSKEY_MODE_ATTR, PASSKEY_SCOPE } from "../../passkey-contract";
import type { AuthFactorKind } from "../../types";
import {
  attrOf,
  attrsOf,
  authFactorGrid,
  elementOf,
  elementsOf,
  factorDemand,
  HOSTILE_TEXT,
  HOSTILE_TEXT_ESCAPED,
  tagOf,
  textOf,
  valuesOf,
} from "../web.fixture";
import type { AuthPasskeyContract } from "./types";
import type { VerifyViewProps } from "./types";
import { VerifyView } from "./verify";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert" | "key" | "mail">;

const PASSKEY_CONTRACT: AuthPasskeyContract = {
  mode: "authentication",
  optionsPath: "/auth/passkey/authenticate/begin",
  verifyPath: "/auth/passkey/authenticate/finish",
  optionsToken: "tok-options",
  verifyToken: "tok-verify",
};

const headingOf = (html: string) => /<h1[^>]*>(.*?)<\/h1>/s.exec(html)?.[1]?.replace(/<[^>]*>/g, "");
const prompt = (html: string) => textOf(html, "p", 'data-slot="auth-step-description"').replace(/<svg.*?<\/svg>/s, "");
const promptIcon = (html: string) => /<use href="([^"]*)"/.exec(elementOf(html, "p", 'data-slot="auth-step-description"'))?.[1] ?? "";
const TOTP_PROMPT = "Open your authenticator app and enter the code it shows — nothing is sent by email.";

function verify(props: Partial<VerifyViewProps> = {}) {
  return render(
    <VerifyView
      factor='email-otp'
      submitPath='/auth/verify'
      resendPath='/auth/verify/resend'
      signinPath='/auth/signin'
      csrfToken='csrf-1'
      resendToken='csrf-resend'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("VerifyView", () => {
  it("renders a six-cell numeric code field wired to the `code` field id", async () => {
    expect(tagOf(await verify(), 'id="field-code"')).toBe(
      '<input data-slot="otp-input" type="text" inputmode="numeric" autocomplete="one-time-code" data-size="md" ' +
        'class="state-busy -my-(--border-width) otp-editor h-[calc(100%+2*var(--border-width))] shrink-0 border-0 bg-transparent font-mono text-foreground tabular-nums outline-none text-base" ' +
        'autofocus id="field-code" name="code" aria-describedby="field-code-description">',
    );
  });

  it("sizes the field to the presented factor's width, and describes that width in words", async () => {
    const html = await verify({ codeDigits: 8 });
    expect({
      cap: attrOf(html, 'data-slot="otp-input-wrapper"', "data-otp-length"),
      name: attrOf(html, 'id="field-code"', "name"),
      inputs: elementOf(html, "div", 'data-slot="otp-input-wrapper"').match(/<input[\s>]/g)?.length,
    }).toEqual({ name: "code", cap: "8", inputs: 1 });
    expect(textOf(html, "p", 'id="field-code-description"')).toBe("8 digits. Spaces and dashes are ignored.");
  });

  it("sets no native cap or pattern on the code field, either of which would refuse a code typed with a separator where no script runs", async () => {
    const editor = attrsOf(await verify({ codeDigits: 8 }), 'id="field-code"');
    expect({ maxlength: editor.maxlength, pattern: editor.pattern }).toEqual({ maxlength: undefined, pattern: undefined });
  });

  it("names the inbox the code went to and the code's width, escaping whatever the address contains", async () => {
    expect(prompt(await verify({ email: HOSTILE_TEXT, codeDigits: 8 }))).toBe(`We sent a 8-digit code to ${HOSTILE_TEXT_ESCAPED}.`);
  });

  it("says the code went to the visitor's address where the page was given none", async () => {
    expect(prompt(await verify())).toBe("We sent a 6-digit code to your email address.");
  });

  it("carries the invalid triple on a refused code", async () => {
    const html = await verify({ fieldError: "That code has expired." });
    expect(attrsOf(html, 'data-slot="field"')["data-invalid"]).toBe("");
    expect(attrOf(html, 'id="field-code"', "aria-invalid")).toBe("true");
    expect(elementOf(html, "p", 'id="field-code-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-code-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        "That code has expired.</p>",
    );
  });
});

describe("VerifyView per factor", () => {
  it("asks for an emailed code, an app code, or a ceremony — one prompt per factor, never shared", async () => {
    const prompts: string[] = [];
    for (const factor of ["email-otp", "totp-app", "passkey", "recovery-code"] as AuthFactorKind[]) {
      prompts.push(prompt(await verify({ factor, passkey: PASSKEY_CONTRACT })));
    }
    expect(prompts).toEqual([
      "We sent a 6-digit code to your email address.",
      TOTP_PROMPT,
      "Confirm with the passkey saved on this device.",
      "Enter one of your recovery codes.",
    ]);
  });

  it("renders the code field for every code factor and a ceremony scope for none", async () => {
    for (const factor of ["email-otp", "totp-app", "recovery-code"] as AuthFactorKind[]) {
      const html = await verify({ factor, passkey: PASSKEY_CONTRACT });
      expect({ factor, code: tagOf(html, 'id="field-code"') !== "", scope: tagOf(html, `data-scope="${PASSKEY_SCOPE}"`) !== "" }).toEqual({
        factor,
        code: true,
        scope: false,
      });
    }
  });

  it("renders a ceremony scope and no code field for a passkey step-up", async () => {
    const html = await verify({ factor: "passkey", passkey: PASSKEY_CONTRACT });
    expect(tagOf(html, 'id="field-code"')).toBe("");
    expect(attrsOf(html, `data-scope="${PASSKEY_SCOPE}"`)[PASSKEY_MODE_ATTR]).toBe("authentication");
    expect(attrOf(html, `data-ref="${PASSKEY.trigger}"`, "data-ref")).toBe(PASSKEY.trigger);
  });

  it("offers another code only where one can be re-sent — never for an authenticator app or a passkey", async () => {
    const resends: string[] = [];
    for (const factor of ["email-otp", "totp-app", "passkey", "recovery-code"] as AuthFactorKind[]) {
      const html = await verify({ factor, passkey: PASSKEY_CONTRACT });
      resends.push(`${factor}:${elementsOf(html, "form", 'action="/auth/verify/resend"').length}`);
    }
    expect(resends).toEqual(["email-otp:1", "totp-app:0", "passkey:0", "recovery-code:0"]);
  });

  it("draws exactly one primary control per factor, so the resend never competes with the submit", async () => {
    const primary =
      "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap " +
      "focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-primary-foreground)] " +
      "[--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] " +
      "[--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] border-transparent " +
      "bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]";
    for (const factor of ["email-otp", "totp-app", "passkey", "recovery-code"] as AuthFactorKind[]) {
      const html = await verify({ factor, passkey: PASSKEY_CONTRACT });
      const count = valuesOf(html, "class").filter((cls) => cls === primary || cls === `${primary} w-full`).length;
      expect({ factor, primaries: count }).toEqual({ factor, primaries: 1 });
    }
  });

  it("drops the resend affordance when the loader gave no resend path", async () => {
    const props: Partial<VerifyViewProps> = { factor: "email-otp" };
    const html = await render(
      <VerifyView submitPath='/auth/verify' signinPath='/auth/signin' csrfToken='csrf-1' icon={AppIcon} {...props} factor='email-otp' />,
    );
    expect(elementsOf(html, "form", 'action="/auth/verify/resend"')).toEqual([]);
  });

  it("gives the resend form its own token rather than the submit path's", async () => {
    const html = await verify();
    const tokenOf = (action: string) => attrOf(elementOf(html, "form", `action="${action}"`), 'name="_csrf"', "value");

    expect({ submit: tokenOf("/auth/verify"), resend: tokenOf("/auth/verify/resend") }).toEqual({ submit: "csrf-1", resend: "csrf-resend" });
  });

  it("says nothing about a resend nobody asked for, and leaves the control live and undescribed", async () => {
    const html = await verify();
    expect(tagOf(html, 'data-ref="verify-resent"')).toBe("");
    expect(attrsOf(html, 'data-ref="verify-resend"')["disabled"]).toBe(undefined);
    expect(attrsOf(html, 'data-ref="verify-resend"')["aria-describedby"]).toBe(undefined);
  });

  it("marks a requested resend with the factor's own wait, and leaves the control live, described by that notice", async () => {
    const html = await verify({ resent: true, resendWaitMs: 60_000 });
    expect(textOf(html, "div", 'data-slot="alert-description"')).toBe(
      "If another code was due, it is on its way — check your inbox. You can ask again in a minute.",
    );
    const resend = attrsOf(html, 'data-ref="verify-resend"');
    expect(resend["disabled"]).toBe(undefined);
    expect(resend["aria-describedby"]).toBe(attrsOf(html, 'data-ref="verify-resent"')["id"]);
    expect(resend["aria-describedby"]).not.toBe(undefined);
  });

  it("names a sub-minute wait in seconds rather than rounding it away", async () => {
    const html = await verify({ resent: true, resendWaitMs: 30_000 });
    expect(textOf(html, "div", 'data-slot="alert-description"')).toBe(
      "If another code was due, it is on its way — check your inbox. You can ask again in 30 seconds.",
    );
  });

  it("rounds a wait up, so it never names a shorter one than the reissue window leaves, and counts one second as one", async () => {
    const waits: Record<string, string> = {};
    for (const ms of [400, 1_000, 1_001, 59_500, 60_001]) {
      const html = await verify({ resent: true, resendWaitMs: ms });
      waits[ms] = textOf(html, "div", 'data-slot="alert-description"').replace(
        "If another code was due, it is on its way — check your inbox. ",
        "",
      );
    }
    expect(waits).toEqual({
      400: "You can ask again in 1 second.",
      1000: "You can ask again in 1 second.",
      1001: "You can ask again in 2 seconds.",
      59500: "You can ask again in a minute.",
      60001: "You can ask again in 2 minutes.",
    });
  });

  it("promises no wait and leaves the control live after a resend whose window has elapsed", async () => {
    const html = await verify({ resent: true });
    expect({
      notice: textOf(html, "div", 'data-slot="alert-description"'),
      disabled: attrsOf(html, 'data-ref="verify-resend"')["disabled"],
    }).toEqual({ notice: "If another code was due, it is on its way — check your inbox.", disabled: undefined });
  });

  it("drops the resend affordance when a path arrived without its token, rather than rendering a guaranteed 403", async () => {
    const html = await verify({ resendToken: undefined });
    expect(elementsOf(html, "form", 'action="/auth/verify/resend"')).toEqual([]);
  });
});

describe("VerifyView and the step-up/enrollment distinction", () => {
  it("is the page for a step-up demand, and renders a code field rather than an enrollment ceremony", async () => {
    const cell = authFactorGrid(["totp-app"]).find((entry) => entry.label === "totp-app / mandatory:totp-app");
    expect(await factorDemand(cell as never)).toEqual({ status: "step-up-required", kinds: ["totp-app"] });

    const html = await verify({ factor: "totp-app" });
    expect(prompt(html)).toBe(TOTP_PROMPT);
    expect(tagOf(html, 'id="field-code"') !== "").toBe(true);
    expect(tagOf(html, `data-scope="${PASSKEY_SCOPE}"`)).toBe("");
  });

  it("never renders the enrollment page's heading, so the two demands cannot read the same", async () => {
    const headings: Record<string, string | undefined> = {};
    for (const factor of ["email-otp", "totp-app", "passkey", "recovery-code"] as AuthFactorKind[]) {
      headings[factor] = headingOf(await verify({ factor, passkey: PASSKEY_CONTRACT }));
    }
    expect(headings).toEqual({
      "email-otp": "Check your email",
      "totp-app": "Confirm it&#39;s you",
      passkey: "Confirm it&#39;s you",
      "recovery-code": "Confirm it&#39;s you",
    });
  });
});

describe("VerifyView's step-up picker", () => {
  const CHOICES: VerifyViewProps["choices"] = [
    { kind: "totp-app", href: "/auth/verify?factor=totp-app" },
    { kind: "recovery-code", href: "/auth/verify?next=%2Fapp&factor=recovery-code" },
    { kind: "passkey", href: "/auth/verify?factor=passkey" },
  ];
  const linksOf = (html: string) =>
    elementsOf(html, "a", 'data-ref="verify-choice"').map((link) => [attrOf(link, "href", "href"), textOf(link, "a", 'data-ref="verify-choice"')]);

  it("links every choice but the one on screen, each named by what it switches to", async () => {
    expect(linksOf(await verify({ factor: "totp-app", choices: CHOICES }))).toEqual([
      ["/auth/verify?next=%2Fapp&amp;factor=recovery-code", "Use a recovery code instead"],
      ["/auth/verify?factor=passkey", "Use a passkey instead"],
    ]);
  });

  it("offers the same switch beside a passkey ceremony, which renders no code form, the recovery code first", async () => {
    expect(linksOf(await verify({ factor: "passkey", passkey: PASSKEY_CONTRACT, choices: CHOICES }))).toEqual([
      ["/auth/verify?next=%2Fapp&amp;factor=recovery-code", "Use a recovery code instead"],
      ["/auth/verify?factor=totp-app", "Use your authenticator app instead"],
    ]);
  });

  it("puts the recovery code directly under the submit button, in the form's own action group, apart from the other choices", async () => {
    const html = await verify({ factor: "totp-app", choices: CHOICES });
    const actions = elementOf(elementOf(html, "form", 'action="/auth/verify"'), "div", 'data-ref="verify-actions"');
    const order = [...actions.matchAll(/<(button|a)\b/g)].map((tag) => tag[1]);
    expect({ order, actions: linksOf(actions), list: linksOf(elementOf(html, "ul", 'data-ref="verify-choices"')) }).toEqual({
      order: ["button", "a"],
      actions: [["/auth/verify?next=%2Fapp&amp;factor=recovery-code", "Use a recovery code instead"]],
      list: [["/auth/verify?factor=passkey", "Use a passkey instead"]],
    });
  });

  it("renders no list when the recovery code is the only other choice", async () => {
    const html = await verify({ factor: "totp-app", choices: [CHOICES[0]!, CHOICES[1]!] });
    expect({ list: elementsOf(html, "ul", 'data-ref="verify-choices"'), links: linksOf(html).length }).toEqual({ list: [], links: 1 });
  });

  it("renders no picker when there is nothing to switch to", async () => {
    expect(elementsOf(await verify({ factor: "totp-app" }), "ul", 'data-ref="verify-choices"')).toEqual([]);
  });

  it("asks for a recovery code in a free-text field, never the digit cells a numeric code gets", async () => {
    const field = attrsOf(await verify({ factor: "recovery-code" }), 'id="field-code"');
    expect({
      name: field.name,
      type: field.type,
      autocomplete: field.autocomplete,
      inputmode: field.inputmode,
      maxlength: field.maxlength,
    }).toEqual({ name: "code", type: "text", autocomplete: "off", inputmode: undefined, maxlength: undefined });
  });
});

describe("VerifyView and its Turnstile challenges", () => {
  const CODE_WIDGET = { siteKey: "site-key", action: "auth-verify" };
  const RESEND_WIDGET = { siteKey: "site-key", action: "auth-resend" };
  const challengeOf = (form: string) => {
    const attrs = attrsOf(form, 'data-scope="turnstile"');
    return {
      sitekey: attrs["data-sitekey"],
      action: attrs["data-action"],
      challenge: attrs["data-challenge"],
      appearance: attrs["data-appearance"],
    };
  };
  const formOf = (html: string, action: string) => elementOf(html, "form", `action="${action}"`);
  const widgetsIn = (html: string) =>
    elementsOf(html, "div", 'data-scope="turnstile"').map((widget) => attrOf(widget, 'data-scope="turnstile"', "data-action"));

  it("renders each form's own widget, held to the press and shown only for an interaction", async () => {
    const html = await verify({ turnstile: CODE_WIDGET, resendTurnstile: RESEND_WIDGET });
    expect({ code: challengeOf(formOf(html, "/auth/verify")), resend: challengeOf(formOf(html, "/auth/verify/resend")) }).toEqual({
      code: { sitekey: "site-key", action: "auth-verify", challenge: "submit", appearance: "interaction-only" },
      resend: { sitekey: "site-key", action: "auth-resend", challenge: "submit", appearance: "interaction-only" },
    });
  });

  it("places each widget immediately before its form's submit button", async () => {
    const html = await verify({ turnstile: CODE_WIDGET, resendTurnstile: RESEND_WIDGET });
    const follows = (form: string) => {
      const widget = elementOf(form, "div", 'data-scope="turnstile"');
      const submit = elementOf(form, "button", 'type="submit"');
      return form.indexOf(widget) + widget.length === form.indexOf(submit);
    };
    expect({ code: follows(formOf(html, "/auth/verify")), resend: follows(formOf(html, "/auth/verify/resend")) }).toEqual({
      code: true,
      resend: true,
    });
  });

  it("renders no widget on either form when the deployment guards neither", async () => {
    expect(widgetsIn(await verify())).toEqual([]);
  });

  it("renders no widget beside a passkey ceremony, which posts no form", async () => {
    expect(
      widgetsIn(await verify({ factor: "passkey", passkey: PASSKEY_CONTRACT, turnstile: CODE_WIDGET, resendTurnstile: RESEND_WIDGET })),
    ).toEqual([]);
  });

  it("renders no resend widget when the loader gave no resend path", async () => {
    const html = await render(
      <VerifyView
        factor='email-otp'
        submitPath='/auth/verify'
        signinPath='/auth/signin'
        csrfToken='csrf-1'
        turnstile={CODE_WIDGET}
        resendTurnstile={RESEND_WIDGET}
        icon={AppIcon}
      />,
    );
    expect(widgetsIn(html)).toEqual(["auth-verify"]);
  });

  for (const [label, props] of [
    ["with widgets", { turnstile: CODE_WIDGET, resendTurnstile: RESEND_WIDGET }],
    ["without them", {}],
  ] as const) {
    it(`submits both forms over htmx into its own page root, keeping each native action, ${label}`, async () => {
      const html = await verify(props);
      const routing = (action: string) => {
        const form = attrsOf(formOf(html, action), 'data-slot="form"');
        return { action: form.action, post: form["hx-post"], target: form["hx-target"], swap: form["hx-swap"] };
      };
      expect({ code: routing("/auth/verify"), resend: routing("/auth/verify/resend"), root: attrsOf(html, 'data-slot="auth-layout"').id }).toEqual({
        code: { action: "/auth/verify", post: "/auth/verify", target: "#auth-verify", swap: "outerHTML" },
        resend: { action: "/auth/verify/resend", post: "/auth/verify/resend", target: "#auth-verify", swap: "outerHTML" },
        root: "auth-verify",
      });
    });
  }
});

describe("VerifyView and the app the sign-in continues to", () => {
  it("names the registered app above the step when given one, escaped, and renders no journey line otherwise", async () => {
    const named = elementOf(await verify({ appName: HOSTILE_TEXT }), "p", 'data-ref="journey-app"');
    expect({
      named: textOf(named, "span", 'data-ref="journey-app-name"'),
      before: (await verify({ appName: "Notes" })).indexOf('data-ref="journey-app"') < (await verify({ appName: "Notes" })).indexOf("<h1"),
      unnamed: elementsOf(await verify(), "p", 'data-ref="journey-app"'),
    }).toEqual({ named: HOSTILE_TEXT_ESCAPED, before: true, unnamed: [] });
  });
});

describe("VerifyView on the auth layout", () => {
  const linksOf = (html: string) => elementOf(html, "div", 'data-slot="auth-step-links"');

  it("is one step in the page's <main>: check your email, the code field, the action, and the two ways out", async () => {
    const html = await verify({ email: "ada@example.com" });
    const links = linksOf(html);
    expect({
      mains: html.match(/<main[\s>]/g)?.length,
      heading: headingOf(html),
      description: prompt(html),
      label: textOf(html, "label", 'for="field-code"'),
      action: textOf(elementOf(html, "form", 'action="/auth/verify"'), "button", 'type="submit"'),
      different: [attrOf(links, 'data-slot="link"', "href"), textOf(links, "a", 'data-slot="link"')],
      resend: textOf(links, "button", 'data-ref="verify-resend"'),
      resendPosts: attrOf(links, 'data-slot="form"', "action"),
    }).toEqual({
      mains: 1,
      heading: "Check your email",
      description: "We sent a 6-digit code to ada@example.com.",
      label: "Emailed code",
      action: "Verify code",
      different: ["/auth/signin", "Use a different email"],
      resend: "Resend code",
      resendPosts: "/auth/verify/resend",
    });
  });

  it("is a step-up asking for the authenticator app: its own prompt, label and description, no resend, and a sign-out for a way off", async () => {
    const html = await verify({ factor: "totp-app", resendPath: undefined, resendToken: undefined, signoutPath: "/auth/signout" });
    const links = linksOf(html);
    expect({
      heading: headingOf(html),
      description: prompt(html),
      icon: promptIcon(html),
      label: textOf(html, "label", 'for="field-code"'),
      hint: textOf(html, "p", 'id="field-code-description"'),
      resend: elementsOf(html, "button", 'data-ref="verify-resend"'),
      signout: [attrOf(links, 'data-ref="verify-signout"', "href"), textOf(links, "a", 'data-ref="verify-signout"')],
      exits: elementsOf(links, "a", 'data-slot="link"').map((link) => textOf(link, "a", 'data-slot="link"')),
    }).toEqual({
      heading: "Confirm it&#39;s you",
      description: TOTP_PROMPT,
      icon: "/assets/icons.svg#icon-key",
      label: "Authenticator app code",
      hint: "6 digits. Your app shows a new code every 30 seconds.",
      resend: [],
      signout: ["/auth/signout", "Not you? Sign out"],
      exits: ["Not you? Sign out"],
    });
  });

  it("names the brand the authenticator app files the code under, where the page has one", async () => {
    const html = await verify({ factor: "totp-app", topBar: { brand: { name: "Forge Demo" } } });
    expect(prompt(html)).toBe("Open your authenticator app and enter the code it shows for Forge Demo — nothing is sent by email.");
  });

  it("marks the recovery-code prompt with the key, and the emailed-code prompt with none", async () => {
    expect([promptIcon(await verify({ factor: "recovery-code" })), promptIcon(await verify({}))]).toEqual(["/assets/icons.svg#icon-key", ""]);
  });

  it("offers to send the first code, under the confirmation heading, where none was mailed yet", async () => {
    const html = await verify({ codeSent: false });
    expect({ heading: headingOf(html), description: prompt(html), resend: textOf(linksOf(html), "button", 'data-ref="verify-resend"') }).toEqual({
      heading: "Confirm it&#39;s you",
      description: "Send yourself a code by email, then enter it here.",
      resend: "Send a code",
    });
  });

  it("marks a refused code inline and sums it up in an alert above the form that links to the field", async () => {
    const html = await verify({ fieldError: "That code has expired." });
    const summary = elementOf(html, "div", 'data-ref="auth-error-summary"');
    expect({
      title: textOf(summary, "div", 'data-slot="alert-title"'),
      link: attrOf(summary, 'data-slot="link"', "href"),
      above: html.indexOf('data-ref="auth-error-summary"') < html.indexOf('action="/auth/verify"'),
    }).toEqual({ title: "1 problem to fix", link: "#field-code", above: true });
  });

  it("names the attempt's refusal in its own alert, with no field summary when no field was refused", async () => {
    const html = await verify({ error: "Too many wrong codes." });
    expect({
      title: textOf(html, "div", 'data-slot="alert-title"'),
      description: textOf(html, "div", 'data-slot="alert-description"'),
      summary: elementsOf(html, "div", 'data-ref="auth-error-summary"'),
    }).toEqual({ title: "We could not confirm that", description: "Too many wrong codes.", summary: [] });
  });

  it("summarizes no field beside a passkey ceremony, which has none to link to", async () => {
    const html = await verify({ factor: "passkey", passkey: PASSKEY_CONTRACT, fieldError: "x" });
    expect(elementsOf(html, "div", 'data-ref="auth-error-summary"')).toEqual([]);
  });
});
