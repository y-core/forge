/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { createAuthPaths } from "../paths";
import { defineAuthRoutes } from "../routes";
import { attrOf, AUTH_STEP_HEADING_CLASS, elementOf, elementsOf, textOf, valuesOf } from "../web.fixture";
import type { UnlockViewProps } from "./types";
import { UnlockView } from "./unlock";

const fixedAuth = createAuthPaths(defineAuthRoutes("/auth"));
const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

function unlock(props: Partial<UnlockViewProps> = {}) {
  return render(
    <UnlockView
      submitPath={fixedAuth.unlockSubmit()}
      signinPath={fixedAuth.signin()}
      csrfToken='csrf-1'
      token='dG9rZW4'
      icon={AppIcon}
      {...props}
    />,
  );
}

describe("UnlockView", () => {
  it("offers one form posting the link's token back to the unlock route, behind one button", async () => {
    const html = await unlock();
    expect({
      forms: elementsOf(html, "form", 'data-slot="form"').length,
      action: attrOf(html, 'data-slot="form"', "action"),
      method: attrOf(html, 'data-slot="form"', "method"),
      token: attrOf(html, 'name="token"', "value"),
      values: valuesOf(html, "value"),
      button: textOf(html, "button", 'data-ref="unlock"'),
      refused: elementsOf(html, "div", 'data-ref="unlock-refused"').length,
    }).toEqual({
      forms: 1,
      action: "/auth/unlock",
      method: "post",
      token: "dG9rZW4",
      values: ["csrf-1", "dG9rZW4"],
      button: "Unlock sign-in codes",
      refused: 0,
    });
  });

  it("says unlocking signs nobody in", async () => {
    expect(textOf(await unlock(), "p", 'data-slot="auth-step-description"')).toBe(
      "Too many wrong codes stopped your sign-in codes; unlocking lets you ask for a new one, but does not sign you in.",
    );
  });

  it("renders the refusal, the way to sign-in among its links, no description and no form, for a link that cannot be used", async () => {
    const html = await unlock({ token: null });
    expect({
      forms: elementsOf(html, "form", 'data-slot="form"').length,
      tone: attrOf(html, 'data-ref="unlock-refused"', "data-tone"),
      title: textOf(html, "div", 'data-slot="alert-title"'),
      signin: attrOf(elementOf(html, "div", 'data-slot="auth-step-links"'), 'data-slot="link"', "href"),
      description: elementsOf(html, "p", 'data-slot="auth-step-description"').length,
    }).toEqual({ forms: 0, tone: "destructive", title: "This link can&#39;t be used", signin: "/auth/signin", description: 0 });
  });

  it("is one step in the page's <main> under the heading Unlock sign-in codes, whether or not the link can be used", async () => {
    for (const token of ["dG9rZW4", null]) {
      const html = await unlock({ token });
      expect({ mains: html.match(/<main[\s>]/g)?.length, heading: textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`) }).toEqual({
        mains: 1,
        heading: "Unlock sign-in codes",
      });
    }
  });

  it("heads the page at the level the host places it, h1 by default, with no <main> below level 1", async () => {
    const nested = await unlock({ level: 3 });
    expect([
      elementsOf(await unlock(), "h1", `class="${AUTH_STEP_HEADING_CLASS}"`).length,
      elementsOf(nested, "h3", `class="${AUTH_STEP_HEADING_CLASS}"`).length,
      elementsOf(nested, "main", 'data-slot="auth-layout"').length,
    ]).toEqual([1, 1, 0]);
  });

  it("composes the host's classes after its own on the root", async () => {
    const plain = attrOf(await unlock(), 'data-slot="auth-layout"', "class");
    expect(attrOf(await unlock({ class: "mt-8" }), 'data-slot="auth-layout"', "class")).toBe(`${plain} mt-8`);
  });
});
