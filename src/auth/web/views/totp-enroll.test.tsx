/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import { readQrCode } from "../../../ui/core/qr-code.fixture";
import type { ForgeIcon } from "../../../ui/core/types";
import { createAuthPaths } from "../paths";
import { defineAccountRoutes } from "../routes";
import { attrOf, attrsOf, elementOf, elementsOf, tagOf, textOf, valuesOf } from "../web.fixture";
import { AUTH_TOTP_ID, groupTotpKey, TotpEnrollView } from "./totp-enroll";
import type { TotpEnrollViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const fixedAccount = createAuthPaths(defineAccountRoutes("/account"));

const SECRET = "JBSWY3DPEHPK3PXP";

const URI = "otpauth://totp/Forge:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Forge&algorithm=SHA1&digits=6&period=30";

const ENROLLED_AT = 1738368000000;

const ENROLLING = { status: "enrolling", secret: SECRET, uri: URI } as const;

const ENROLLED = { status: "enrolled", enrolledAt: ENROLLED_AT } as const;

const ONBOARDING = { steps: ["email-otp", "totp-app", "recovery-code"] } as const;

const COPY_ATTRS = ["type", "data-scope", "data-copy-value", "data-copy-copied"];

const headingOf = (html: string, tag = "h1") => new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, "s").exec(html)?.[1] ?? "";

const stepsOf = (html: string) =>
  elementsOf(html, "li", 'data-slot="steps-step"').map((step) => ({
    state: attrOf(step, 'data-slot="steps-step"', "data-state"),
    label: textOf(step, "span", 'data-slot="steps-label"'),
  }));

function pick(attrs: Record<string, string>, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, attrs[name] ?? ""]));
}

function totp(props: Partial<TotpEnrollViewProps> = {}) {
  return render(
    <TotpEnrollView
      state={ENROLLING}
      enrollPath={fixedAccount.totpEnroll()}
      removePath={fixedAccount.totpRemove()}
      csrfToken='csrf-1'
      mandatory={false}
      icon={AppIcon}
      {...props}
    />,
  );
}

const TOTP_ABOUT = "An authenticator app confirms it&#39;s you with a code that changes every few seconds, as a second factor.";

describe("TotpEnrollView while enrolling", () => {
  it("heads the setup as its task, under the trail naming it step 2 of 3 of the onboarding", async () => {
    const html = await totp({ onboarding: ONBOARDING });
    expect({ heading: headingOf(html), trail: attrOf(html, 'data-slot="steps"', "aria-label"), steps: stepsOf(html) }).toEqual({
      heading: "Set up your authenticator app",
      trail: "Step 2 of 3",
      steps: [
        { state: "complete", label: "Email" },
        { state: "current", label: "Authenticator app" },
        { state: "upcoming", label: "Recovery codes" },
      ],
    });
  });

  it("numbers its step among every factor the onboarding holds", async () => {
    const html = await totp({ onboarding: { steps: ["email-otp", "passkey", "totp-app", "recovery-code"] } });
    expect({ trail: attrOf(html, 'data-slot="steps"', "aria-label"), steps: stepsOf(html) }).toEqual({
      trail: "Step 3 of 4",
      steps: [
        { state: "complete", label: "Email" },
        { state: "complete", label: "Passkey" },
        { state: "current", label: "Authenticator app" },
        { state: "upcoming", label: "Recovery codes" },
      ],
    });
  });

  it("draws no trail outside an onboarding, as on the account's own authenticator-app page", async () => {
    const html = await totp();
    expect({ heading: headingOf(html), trail: tagOf(html, 'data-slot="steps"') }).toEqual({ heading: "Set up your authenticator app", trail: "" });
  });

  it("draws no trail for an onboarding that holds no authenticator app", async () => {
    expect(tagOf(await totp({ onboarding: { steps: ["email-otp", "passkey", "recovery-code"] } }), 'data-slot="steps"')).toBe("");
  });

  it("draws the otpauth URI as a QR code an app reads back to that URI, named for what scanning it does", async () => {
    const html = await totp();
    expect({
      role: attrOf(html, 'data-ref="totp-qr"', "role"),
      label: attrOf(html, 'data-ref="totp-qr"', "aria-label"),
      reads: readQrCode(html),
    }).toEqual({ role: "img", label: "QR code that adds this account to your authenticator app", reads: URI });
  });

  it("offers the key for an app that cannot scan, grouped in fours, beside a button copying it ungrouped", async () => {
    const html = await totp();
    expect({
      prompt: textOf(elementOf(html, "div", 'data-ref="totp-key"'), "p", 'class="text-sm font-medium text-foreground"'),
      key: textOf(html, "code", 'data-ref="totp-secret"'),
      copy: { name: textOf(html, "button", 'data-ref="totp-copy"'), ...pick(attrsOf(html, 'data-ref="totp-copy"'), COPY_ATTRS) },
    }).toEqual({
      prompt: "Can&#39;t scan it? Enter this key",
      key: "JBSW Y3DP EHPK 3PXP",
      copy: { name: "Copy key", type: "button", "data-scope": "copy-button", "data-copy-value": SECRET, "data-copy-copied": "Key copied" },
    });
  });

  it.each([
    { key: "JBSWY3DPEHPK3PXP", grouped: "JBSW Y3DP EHPK 3PXP" },
    { key: "JBSWY3DPEHPK3PXPA", grouped: "JBSW Y3DP EHPK 3PXP A" },
    { key: "KRSXG5CT", grouped: "KRSX G5CT" },
    { key: "ABC", grouped: "ABC" },
    { key: "", grouped: "" },
  ])("groups the key $key in fours, a short last group kept", ({ key, grouped }) => {
    expect(groupTotpKey(key)).toBe(grouped);
  });

  it("links the enrollment's own otpauth URI as the way into the authenticator app on this device", async () => {
    const html = await totp();
    expect({
      name: textOf(html, "a", 'data-ref="totp-open-app"'),
      href: attrOf(html, 'data-ref="totp-open-app"', "href").replaceAll("&amp;", "&"),
    }).toEqual({ name: "Open in authenticator app", href: URI });
  });

  it("prints the otpauth URI nowhere but in that link's href", async () => {
    const html = await totp();
    expect([...html.matchAll(/otpauth:\/\//g)].map((match) => html.slice(match.index - 7, match.index))).toEqual([' href="']);
  });

  it("offers the link for a replacement too, carrying the replacement's URI", async () => {
    const replacing = URI.replace("JBSWY3DPEHPK3PXP", "KRSXG5CTMVRXEZLU");
    const html = await totp({ state: { status: "replacing", secret: "KRSXG5CTMVRXEZLU", uri: replacing } });
    expect(attrOf(html, 'data-ref="totp-open-app"', "href").replaceAll("&amp;", "&")).toBe(replacing);
  });

  it.each([
    { shape: "an HOTP URI", uri: URI.replace("otpauth://totp/", "otpauth://hotp/") },
    { shape: "a URI with a parameter appended", uri: `${URI}&secret=AAAAAAAAAAAAAAAA` },
    { shape: "a javascript: URL", uri: "javascript:alert(1)" },
  ])("renders no link, and no '#' left pointing nowhere, for $shape", async ({ uri }) => {
    const html = await totp({ state: { ...ENROLLING, uri } });
    expect([tagOf(html, 'data-ref="totp-open-app"'), valuesOf(html, "href").filter((href) => href === "#")]).toEqual(["", []]);
  });

  it("tells the visitor to scan the QR code, replacing any entry their app already holds, in the page's one sentence", async () => {
    const html = await totp();
    expect({
      says: textOf(html, "span", 'data-ref="totp-replaces"'),
      descriptions: elementsOf(html, "p", 'data-slot="auth-step-description"').length,
    }).toEqual({ says: "Scan the QR code with your authenticator app, replacing any entry it already holds for this account.", descriptions: 1 });
  });

  it("says nothing about replacing anything once the enrollment is settled", async () => {
    expect(elementOf(await totp({ state: ENROLLED }), "span", 'data-ref="totp-replaces"')).toBe("");
  });

  it("says beside the code field that the QR code and key are not shown again once a code confirms them", async () => {
    expect(textOf(await totp(), "p", 'data-slot="field-description"')).toBe(
      "The app shows a new code every 30 seconds. The QR code and key are not shown again once you confirm one.",
    );
  });

  it("asks for the code the app now shows, six digits wide by default", async () => {
    const html = await totp();
    const editor = attrsOf(html, 'data-slot="otp-input"');
    expect({
      label: textOf(html, "label", 'for="field-code"'),
      cap: attrOf(html, 'data-slot="otp-input-wrapper"', "data-otp-length"),
      name: editor.name,
      autocomplete: editor.autocomplete,
      description: textOf(html, "p", 'data-slot="field-description"'),
    }).toEqual({
      label: "Enter the 6-digit code from the app",
      name: "code",
      cap: "6",
      autocomplete: "one-time-code",
      description: "The app shows a new code every 30 seconds. The QR code and key are not shown again once you confirm one.",
    });
  });

  it("takes the width and the refresh interval from the factor, rather than restating forge's own", async () => {
    const html = await totp({ codeDigits: 8, codePeriodSeconds: 60 });
    expect({
      label: textOf(html, "label", 'for="field-code"'),
      cap: attrOf(html, 'data-slot="otp-input-wrapper"', "data-otp-length"),
      description: textOf(html, "p", 'data-slot="field-description"'),
    }).toEqual({
      label: "Enter the 8-digit code from the app",
      cap: "8",
      description: "The app shows a new code every 60 seconds. The QR code and key are not shown again once you confirm one.",
    });
  });

  it("sets no native cap or pattern on the code field, either of which would refuse a code typed with a separator where no script runs", async () => {
    const editor = attrsOf(await totp({ codeDigits: 8 }), 'data-slot="otp-input"');
    expect({ maxlength: editor.maxlength, pattern: editor.pattern }).toEqual({ maxlength: undefined, pattern: undefined });
  });

  it("submits inside the form with one full-width primary button naming the action", async () => {
    const form = elementOf(await totp(), "form", 'data-slot="form"');
    expect({
      text: textOf(form, "button", 'data-ref="totp-confirm"'),
      type: attrOf(form, 'data-ref="totp-confirm"', "type"),
      wide: attrOf(form, 'data-ref="totp-confirm"', "class").split(" ").includes("w-full"),
    }).toEqual({ text: "Confirm the code", type: "submit", wide: true });
  });

  it("posts the confirmation to the enroll path read off the route map", async () => {
    expect(attrOf(await totp(), 'data-slot="form"', "action")).toBe("/account/totp");
  });

  it("carries the CSRF token in the header htmx sends and the field a plain post sends", async () => {
    const html = await totp();
    expect(attrOf(html, 'data-slot="form"', "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-1");
  });

  it("marks the field invalid inline and links it from the error summary, in its own copy, since the domain returns only a field name", async () => {
    const message = "That code did not match. Check your app and try the current one.";
    const html = await totp({ fieldError: message });
    expect({
      inline: textOf(html, "p", 'data-slot="field-error"'),
      invalid: attrOf(html, 'id="field-code"', "aria-invalid"),
      summary: {
        href: attrOf(elementOf(html, "div", 'data-ref="auth-error-summary"'), 'data-slot="link"', "href"),
        text: textOf(elementOf(html, "div", 'data-ref="auth-error-summary"'), "a", 'data-slot="link"'),
      },
    }).toEqual({
      inline:
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' + message,
      invalid: "true",
      summary: { href: "#field-code", text: message },
    });
  });

  it("states a replacement whose row went first in its own titled alert", async () => {
    const html = await totp({ state: { status: "replacing", secret: SECRET, uri: URI }, error: "Your app was removed." });
    expect({ title: textOf(html, "div", 'data-slot="alert-title"'), description: textOf(html, "div", 'data-slot="alert-description"') }).toEqual({
      title: "Your authenticator app changed",
      description: "Your app was removed.",
    });
  });

  it("keeps the key and the QR code on screen through a rejected code, so a retry needs no second enrollment", async () => {
    const html = await totp({ fieldError: "That code did not match." });
    expect({ key: textOf(html, "code", 'data-ref="totp-secret"'), reads: readQrCode(html) }).toEqual({ key: "JBSW Y3DP EHPK 3PXP", reads: URI });
  });

  it("says nothing about an error until there is one", async () => {
    const html = await totp();
    expect([tagOf(html, 'data-slot="field-error"'), tagOf(html, 'data-slot="alert"')]).toEqual(["", ""]);
  });
});

describe("TotpEnrollView while replacing", () => {
  const REPLACING = { status: "replacing", secret: SECRET, uri: URI } as const;

  it("heads the new app's setup, says the current one keeps working, and draws no account-setup trail", async () => {
    const html = await totp({ state: REPLACING });
    expect({
      heading: headingOf(html),
      keeps: textOf(html, "span", 'data-ref="totp-replacing"'),
      trail: tagOf(html, 'data-slot="steps"'),
      reads: readQrCode(html),
      copies: attrOf(html, 'data-ref="totp-copy"', "data-copy-value"),
    }).toEqual({
      heading: "Set up your new authenticator app",
      keeps: "Scan the QR code with your new authenticator app; your current one keeps working until you confirm a code.",
      trail: "",
      reads: URI,
      copies: SECRET,
    });
  });
});

describe("TotpEnrollView once enrolled", () => {
  it("does not render the secret, on the page or anywhere in the document", async () => {
    const html = await totp({ state: ENROLLED });
    expect(tagOf(html, 'data-ref="totp-secret"')).toBe("");
    expect(html.includes(SECRET)).toBe(false);
  });

  it("does not draw the QR code either, which carries the same secret in its URI", async () => {
    const html = await totp({ state: ENROLLED });
    expect(tagOf(html, 'data-ref="totp-qr"')).toBe("");
    expect(html.includes("otpauth://")).toBe(false);
  });

  it("offers no copy of a key, and draws no account-setup trail", async () => {
    const html = await totp({ state: ENROLLED });
    expect([tagOf(html, 'data-ref="totp-copy"'), tagOf(html, 'data-slot="steps"')]).toEqual(["", ""]);
  });

  it("asks for no code, because there is nothing left to confirm", async () => {
    expect(tagOf(await totp({ state: ENROLLED }), 'data-slot="otp-input"')).toBe("");
  });

  it("describes the method in one sentence, then dates the enrollment and marks it settled", async () => {
    const html = await totp({ state: ENROLLED });
    expect(textOf(html, "span", 'data-ref="totp-about"')).toBe(TOTP_ABOUT);
    expect(textOf(html, "span", 'data-ref="totp-enrolled"')).toBe(
      'Confirmed <time datetime="2025-02-01T00:00:00.000Z" class="tabular-nums">2025-02-01</time>',
    );
    expect(textOf(html, "span", 'data-ref="totp-status"')).toBe("Enrolled");
  });

  it("offers removal as the one destructive action, on the path read off the route map", async () => {
    const html = await totp({ state: ENROLLED });
    expect(attrsOf(html, 'data-ref="totp-remove"')["data-slot"]).toBe("button");
    expect(attrOf(html, 'data-slot="form"', "hx-post")).toBe("/account/totp/remove");
  });

  it("sends the remove's CSRF token as a header and in the form body its POST carries", async () => {
    const html = await totp({ state: ENROLLED });
    expect(attrOf(html, 'data-slot="form"', "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}");
    expect(valuesOf(html, "name")).toEqual(["_csrf"]);
  });

  it("swaps the remove's answer over the view's own root", async () => {
    const html = await totp({ state: ENROLLED });
    expect(attrsOf(html, 'data-slot="form"')).toMatchObject({ "hx-target": `#${AUTH_TOTP_ID}`, "hx-swap": "outerHTML" });
  });
});

describe("TotpEnrollView and a mandatory app", () => {
  it("disables the remove control and names the reason as its description", async () => {
    const html = await totp({ state: ENROLLED, mandatory: true });
    expect({
      disabled: attrsOf(html, 'data-ref="totp-remove"')["disabled"],
      describedBy: attrOf(html, 'data-ref="totp-remove"', "aria-describedby"),
      id: attrOf(html, 'data-ref="totp-mandatory"', "id"),
      reason: textOf(html, "span", 'data-ref="totp-mandatory"'),
      replace: tagOf(html, 'data-ref="totp-mandatory-replace"'),
    }).toEqual({
      disabled: "",
      describedBy: "totp-mandatory",
      id: "totp-mandatory",
      reason: "Your account requires an authenticator app, so it can&#39;t be removed.",
      replace: "",
    });
  });

  it("points the reason at replacing the app where replacing is offered", async () => {
    const html = await totp({ state: ENROLLED, mandatory: true, replacePath: fixedAccount.totpReplace() });
    expect({
      href: attrOf(html, 'data-ref="totp-mandatory-replace"', "href"),
      text: textOf(html, "a", 'data-ref="totp-mandatory-replace"'),
    }).toEqual({ href: fixedAccount.totpReplace(), text: "Replace it instead." });
  });

  it("leaves the remove control live and gives no reason when the app is optional", async () => {
    const html = await totp({ state: ENROLLED, mandatory: false });
    expect({ disabled: attrsOf(html, 'data-ref="totp-remove"')["disabled"], reason: tagOf(html, 'data-ref="totp-mandatory"') }).toEqual({
      disabled: undefined,
      reason: "",
    });
  });

  it("states a refused removal in a destructive alert", async () => {
    const html = await totp({ state: ENROLLED, error: "Add another first." });
    expect({
      tone: attrsOf(html, 'data-ref="totp-error"')["data-tone"],
      title: textOf(html, "div", 'data-slot="alert-title"'),
      description: textOf(html, "div", 'data-slot="alert-description"'),
    }).toEqual({ tone: "destructive", title: "We could not remove your authenticator app", description: "Add another first." });
  });
});

describe("TotpEnrollView paths", () => {
  it("follows the mount point, so no path in the markup is a literal", async () => {
    const settings = createAuthPaths(defineAccountRoutes("/settings"));
    expect(attrOf(await totp({ enrollPath: settings.totpEnroll() }), 'data-slot="form"', "action")).toBe("/settings/totp");
    expect(attrOf(await totp({ state: ENROLLED, removePath: settings.totpRemove() }), 'data-slot="form"', "hx-post")).toBe("/settings/totp/remove");
  });

  it("marks the page's <main> with one id in either state", async () => {
    expect(attrOf(await totp(), 'data-slot="auth-layout"', "id")).toBe(AUTH_TOTP_ID);
    expect(attrOf(await totp({ state: ENROLLED }), 'data-slot="auth-layout"', "id")).toBe(AUTH_TOTP_ID);
  });

  it("renders the bare step with that id and no <main> under a host page's own heading", async () => {
    const html = await totp({ level: 2, class: "mt-8" });
    expect({ main: tagOf(html, 'data-slot="auth-layout"'), step: attrsOf(html, 'data-slot="auth-step"'), h2: headingOf(html, "h2") }).toEqual({
      main: "",
      step: { id: AUTH_TOTP_ID, "data-slot": "auth-step", class: "flex flex-col gap-6 mt-8" },
      h2: "Set up your authenticator app",
    });
  });

  it("heads the two states differently, so a visitor can tell which one they are on", async () => {
    expect([headingOf(await totp()), headingOf(await totp({ state: ENROLLED }))]).toEqual([
      "Set up your authenticator app",
      "Your authenticator app",
    ]);
  });
});

describe("TotpEnrollView before a setup has begun", () => {
  const UNSTARTED = { status: "unstarted", mode: "enroll", beginPath: fixedAccount.totpBegin() } as const;
  const REPLACE = { status: "unstarted", mode: "replace", beginPath: fixedAccount.totpReplaceBegin() } as const;

  it("offers one button that posts to the begin path with its token, and no secret, link, notice or code field", async () => {
    const html = await totp({ state: UNSTARTED, onboarding: ONBOARDING });
    expect({
      heading: headingOf(html),
      step: attrOf(html, 'data-slot="steps"', "aria-label"),
      says: textOf(html, "span", 'data-ref="totp-unstarted"'),
      button: textOf(html, "button", 'data-ref="totp-begin"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
      token: attrOf(html, 'data-slot="form-csrf"', "value"),
      absent: [
        elementOf(html, "code", 'data-ref="totp-secret"'),
        tagOf(html, 'data-ref="totp-qr"'),
        elementOf(html, "span", 'data-ref="totp-once"'),
        tagOf(html, 'name="code"'),
      ],
    }).toEqual({
      heading: "Add an authenticator app",
      step: "Step 2 of 3",
      says: TOTP_ABOUT,
      button: "Set up authenticator app",
      posts: "/account/totp/begin",
      token: "csrf-1",
      absent: ["", "", "", ""],
    });
  });

  it("draws no trail before a setup outside an onboarding begins", async () => {
    expect(tagOf(await totp({ state: UNSTARTED }), 'data-slot="steps"')).toBe("");
  });

  it("names the replacement, and that the current app keeps working, while a replacement has not begun", async () => {
    const html = await totp({ state: REPLACE });
    expect({
      heading: headingOf(html),
      trail: tagOf(html, 'data-slot="steps"'),
      keeps: textOf(html, "span", 'data-ref="totp-replacing"'),
      button: textOf(html, "button", 'data-ref="totp-begin"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
    }).toEqual({
      heading: "Replace your authenticator app",
      trail: "",
      keeps: "Your current app keeps working until you confirm a code from the new one.",
      button: "Set up the new app",
      posts: "/account/totp/replace/begin",
    });
  });

  it("states a page error and a setup to restart each in its own alert, and neither until there is one", async () => {
    const both = await totp({ state: UNSTARTED, error: "Your app was removed.", fieldError: "That setup expired." });
    const neither = await totp({ state: UNSTARTED });
    expect({
      error: textOf(elementOf(both, "div", 'data-ref="totp-error"'), "div", 'data-slot="alert-description"'),
      restart: textOf(elementOf(both, "div", 'data-ref="totp-restart"'), "div", 'data-slot="alert-description"'),
      quiet: [elementOf(neither, "div", 'data-ref="totp-error"'), elementOf(neither, "div", 'data-ref="totp-restart"')],
    }).toEqual({ error: "Your app was removed.", restart: "That setup expired.", quiet: ["", ""] });
  });
});

describe("TotpEnrollView and the app the sign-in continues to", () => {
  it.each([
    { label: "before a setup has begun", state: { status: "unstarted", mode: "enroll", beginPath: fixedAccount.totpBegin() } as const },
    { label: "while enrolling", state: ENROLLING },
    { label: "once enrolled", state: ENROLLED },
  ])("names the registered app in the header $label when given one, and renders no journey line otherwise", async ({ state }) => {
    const named = elementOf(await totp({ state, appName: "Notes" }), "p", 'data-ref="journey-app"');
    expect({
      named: textOf(named, "span", 'data-ref="journey-app-name"'),
      unnamed: elementsOf(await totp({ state }), "p", 'data-ref="journey-app"'),
    }).toEqual({ named: "Notes", unnamed: [] });
  });
});
