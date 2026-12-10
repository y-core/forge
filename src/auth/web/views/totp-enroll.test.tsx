/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { createAuthPaths } from "../paths";
import { defineAccountRoutes } from "../routes";
import { attrOf, attrsOf, elementOf, elementsOf, tagOf, textOf, valuesOf } from "../web.fixture";
import { AUTH_TOTP_ID, TotpEnrollView } from "./totp-enroll";
import type { TotpEnrollViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const fixedAccount = createAuthPaths(defineAccountRoutes("/account"));

const SECRET = "JBSWY3DPEHPK3PXP";

const URI = "otpauth://totp/Forge:ada@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Forge";

const ENROLLED_AT = 1738368000000;

const ENROLLING = { status: "enrolling", secret: SECRET, uri: URI } as const;

const ENROLLED = { status: "enrolled", enrolledAt: ENROLLED_AT } as const;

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

describe("TotpEnrollView while enrolling", () => {
  it("shows the secret while the enrollment is unconfirmed", async () => {
    expect(textOf(await totp(), "code", 'data-ref="totp-secret"')).toBe(SECRET);
  });

  it("tells the visitor to replace any entry their app already holds", async () => {
    expect(textOf(await totp(), "span", 'data-ref="totp-replaces"')).toBe(
      "If your app already holds an entry for this account, replace it. Codes from the old entry are no longer accepted.",
    );
  });

  it("says nothing about replacing anything once the enrollment is settled", async () => {
    expect(elementOf(await totp({ state: ENROLLED }), "span", 'data-ref="totp-replaces"')).toBe("");
  });

  it("shows the setup link beside it, escaping the query the URI carries", async () => {
    expect(textOf(await totp(), "code", 'data-ref="totp-uri"')).toBe(
      "otpauth://totp/Forge:ada@example.com?secret=JBSWY3DPEHPK3PXP&amp;issuer=Forge",
    );
  });

  it("says the secret is not shown again once a code confirms it", async () => {
    expect(textOf(await totp(), "span", 'data-ref="totp-once"')).toBe(
      "Store this secret in your app now. Once you confirm a code, it is not shown again.",
    );
  });

  it("asks for the code the app now shows, six digits wide by default", async () => {
    const editor = attrsOf(await totp(), 'data-slot="otp-input"');
    expect({
      cap: attrOf(await totp(), 'data-slot="otp-input-wrapper"', "data-otp-length"),
      name: editor.name,
      native: "maxlength" in editor,
    }).toEqual({ name: "code", cap: "6", native: false });
    expect(textOf(await totp(), "p", 'data-slot="field-description"')).toBe("6 digits, refreshed by the app every 30 seconds.");
  });

  it("takes the width and the refresh interval from the factor, rather than restating forge's own", async () => {
    const html = await totp({ codeDigits: 8, codePeriodSeconds: 60 });
    const editor = attrsOf(html, 'data-slot="otp-input"');
    expect({ cap: attrOf(html, 'data-slot="otp-input-wrapper"', "data-otp-length"), name: editor.name, native: "maxlength" in editor }).toEqual({
      name: "code",
      cap: "8",
      native: false,
    });
    expect(textOf(html, "p", 'data-slot="field-description"')).toBe("8 digits, refreshed by the app every 60 seconds.");
  });

  it("posts the confirmation to the enroll path read off the route map", async () => {
    expect(attrOf(await totp(), 'data-slot="form"', "action")).toBe("/account/totp");
  });

  it("carries the CSRF token in the header htmx sends and the field a plain post sends", async () => {
    const html = await totp();
    expect(attrOf(html, 'data-slot="form"', "hx-headers")).toBe("{&quot;X-CSRF-Token&quot;:&quot;csrf-1&quot;}");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-1");
  });

  it("marks the field invalid and states its own copy, since the domain returns only a field name", async () => {
    const html = await totp({ fieldError: "That code did not match. Check your app and try the current one." });
    expect(textOf(html, "p", 'data-slot="field-error"')).toBe(
      '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>That code did not match. Check your app and try the current one.',
    );
  });

  it("keeps the secret on screen through a rejected code, so a retry needs no second enrollment", async () => {
    expect(textOf(await totp({ fieldError: "That code did not match." }), "code", 'data-ref="totp-secret"')).toBe(SECRET);
  });

  it("says nothing about an error until there is one", async () => {
    expect(tagOf(await totp(), 'data-slot="field-error"')).toBe("");
  });
});

describe("TotpEnrollView once enrolled", () => {
  it("does not render the secret, on the page or anywhere in the document", async () => {
    const html = await totp({ state: ENROLLED });
    expect(tagOf(html, 'data-ref="totp-secret"')).toBe("");
    expect(html.includes(SECRET)).toBe(false);
  });

  it("does not render the setup link either, which carries the same secret in its query", async () => {
    const html = await totp({ state: ENROLLED });
    expect(tagOf(html, 'data-ref="totp-uri"')).toBe("");
    expect(html.includes("otpauth://")).toBe(false);
  });

  it("asks for no code, because there is nothing left to confirm", async () => {
    expect(tagOf(await totp({ state: ENROLLED }), 'data-slot="otp-input"')).toBe("");
  });

  it("dates the enrollment and marks it settled", async () => {
    const html = await totp({ state: ENROLLED });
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

  it("marks the root with one id in either state", async () => {
    expect(attrOf(await totp(), 'data-slot="card"', "id")).toBe(AUTH_TOTP_ID);
    expect(attrOf(await totp({ state: ENROLLED }), 'data-slot="card"', "id")).toBe(AUTH_TOTP_ID);
  });

  it("heads the two states differently, so a visitor can tell which one they are on", async () => {
    expect(elementOf(await totp(), "h1", 'class="text-xl"')).toBe('<h1 class="text-xl">Add an authenticator app</h1>');
    expect(elementOf(await totp({ state: ENROLLED }), "h1", 'class="text-xl"')).toBe('<h1 class="text-xl">Your authenticator app</h1>');
  });
});

describe("TotpEnrollView before a setup has begun", () => {
  const UNSTARTED = { status: "unstarted", mode: "enroll", beginPath: fixedAccount.totpBegin() } as const;
  const REPLACE = { status: "unstarted", mode: "replace", beginPath: fixedAccount.totpReplaceBegin() } as const;

  it("offers one button that posts to the begin path with its token, and no secret, link, notice or code field", async () => {
    const html = await totp({ state: UNSTARTED });
    expect({
      heading: textOf(html, "h1", 'class="text-xl"'),
      says: textOf(html, "span", 'data-ref="totp-unstarted"'),
      button: textOf(html, "button", 'data-ref="totp-begin"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
      token: attrOf(html, 'data-slot="form-csrf"', "value"),
      absent: [
        elementOf(html, "code", 'data-ref="totp-secret"'),
        elementOf(html, "code", 'data-ref="totp-uri"'),
        elementOf(html, "span", 'data-ref="totp-once"'),
        tagOf(html, 'name="code"'),
      ],
    }).toEqual({
      heading: "Add an authenticator app",
      says: "Setting it up shows a secret to store in your app, then asks for a code from it.",
      button: "Set up authenticator app",
      posts: "/account/totp/begin",
      token: "csrf-1",
      absent: ["", "", "", ""],
    });
  });

  it("names the replacement, and that the current app keeps working, while a replacement has not begun", async () => {
    const html = await totp({ state: REPLACE });
    expect({
      heading: textOf(html, "h1", 'class="text-xl"'),
      keeps: textOf(html, "span", 'data-ref="totp-replacing"'),
      button: textOf(html, "button", 'data-ref="totp-begin"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
    }).toEqual({
      heading: "Replace your authenticator app",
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
    const named = elementOf(await totp({ state, appName: "Notes" }), "div", 'data-slot="card-header"');
    expect({
      named: textOf(named, "span", 'data-ref="journey-app-name"'),
      unnamed: elementsOf(await totp({ state }), "div", 'data-ref="journey-app"'),
    }).toEqual({ named: "Notes", unnamed: [] });
  });
});
