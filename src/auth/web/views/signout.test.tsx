/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { Button } from "../../../ui/core/button";
import { createAuthPaths } from "../paths";
import { defineAuthRoutes } from "../routes";
import { attrOf, attrsOf, AUTH_STEP_HEADING_CLASS, elementOf, elementsOf, tagOf, textOf } from "../web.fixture";
import { AuthSignout, SignoutConfirmView } from "./signout";

const fixedAuth = createAuthPaths(defineAuthRoutes("/auth"));

describe("AuthSignout", () => {
  it("submits the sign-out route as a POST carrying the token", async () => {
    const html = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' />);

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signout");
    expect(attrOf(html, 'data-slot="form"', "method")).toBe("post");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("tok");
    expect(attrOf(html, 'data-ref="signout"', "type")).toBe("submit");
  });

  it("names the action in its own words", async () => {
    const html = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' />);

    expect(textOf(html, "button", 'data-ref="signout"')).toBe("Sign out");
  });

  it("carries the token on the header the app renamed it to", async () => {
    const html = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' csrfHeader='X-App-Token' />);

    expect(attrOf(html, 'data-slot="form"', "hx-headers")).toBe("{&quot;X-App-Token&quot;:&quot;tok&quot;}");
  });

  it("takes the wording a host gives it instead", async () => {
    const html = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' label='Leave' />);

    expect(textOf(html, "button", 'data-ref="signout"')).toBe("Leave");
  });

  it("is an item of the menu it is placed in, when it is placed in one", async () => {
    const html = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' menuitem />);

    expect(attrOf(html, 'data-ref="signout"', "role")).toBe("menuitem");
  });

  it("claims no menu role where no host asked for one", async () => {
    const html = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' />);

    const attrs = attrsOf(html, 'data-ref="signout"');
    expect({ ref: attrs["data-ref"], role: attrs.role }).toEqual({ ref: "signout", role: undefined });
  });

  it("composes the host's classes onto the button it submits with, not the form", async () => {
    const plain = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' />);
    const placed = await render(<AuthSignout action={fixedAuth.signout()} csrfToken='tok' class='w-full' />);

    expect(attrOf(placed, 'data-ref="signout"', "class")).toBe(`${attrOf(plain, 'data-ref="signout"', "class")} w-full`);
    expect(attrOf(placed, 'data-slot="form"', "class")).toBe("");
  });
});

describe("SignoutConfirmView", () => {
  it("offers one form that posts the sign-out with the token it was given", async () => {
    const html = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='fresh-tok' />);

    expect({
      forms: elementsOf(html, "form", 'data-slot="form"').length,
      action: attrOf(html, 'data-slot="form"', "action"),
      method: attrOf(html, 'data-slot="form"', "method"),
      token: attrsOf(html, 'data-slot="form-csrf"'),
      type: attrOf(html, 'data-ref="signout"', "type"),
      label: textOf(html, "button", 'data-ref="signout"'),
    }).toEqual({
      forms: 1,
      action: "/auth/signout",
      method: "post",
      token: { "data-slot": "form-csrf", type: "hidden", name: "_csrf", value: "fresh-tok" },
      type: "submit",
      label: "Sign out",
    });
  });

  it("is one step in the page's <main>, headed Sign out, saying what the button does", async () => {
    const html = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='tok' />);

    expect({
      mains: html.match(/<main[\s>]/g)?.length,
      heading: elementOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`),
      description: textOf(html, "p", 'data-slot="auth-step-description"'),
    }).toEqual({ mains: 1, heading: `<h1 class="${AUTH_STEP_HEADING_CLASS}">Sign out</h1>`, description: "End your session on this device." });
  });

  it("heads the page at the level the host places it, with no <main> below level 1", async () => {
    const html = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='tok' level={2} />);

    expect([
      elementsOf(html, "h2", `class="${AUTH_STEP_HEADING_CLASS}"`).length,
      elementsOf(html, "main", 'data-slot="auth-layout"').length,
    ]).toEqual([1, 0]);
  });

  it("makes the sign-out the page's primary solid control, at the column's width", async () => {
    const html = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='tok' />);
    const primary = await render(
      <Button tone='primary' appearance='solid' class='w-full'>
        x
      </Button>,
    );

    expect(attrOf(html, 'data-ref="signout"', "class")).toBe(attrOf(primary, 'data-slot="button"', "class"));
  });

  it("carries the token on the header the app renamed it to", async () => {
    const html = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='tok' csrfHeader='X-App-Token' />);

    expect(attrOf(html, 'data-slot="form"', "hx-headers")).toBe("{&quot;X-App-Token&quot;:&quot;tok&quot;}");
  });

  it("lands the host's class after its own on the page root", async () => {
    const plain = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='tok' />);
    const placed = await render(<SignoutConfirmView submitPath={fixedAuth.signout()} csrfToken='tok' class='mt-8' />);

    expect(attrOf(placed, 'data-slot="auth-layout"', "class")).toBe(`${attrOf(plain, 'data-slot="auth-layout"', "class")} mt-8`);
    expect(tagOf(placed, 'data-slot="form"')).toBe(tagOf(plain, 'data-slot="form"'));
  });
});
