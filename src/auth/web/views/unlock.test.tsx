/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { createAuthPaths } from "../paths";
import { defineAuthRoutes } from "../routes";
import { attrOf, elementsOf, textOf, valuesOf } from "../web.fixture";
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
    expect(textOf(await unlock(), "div", 'data-slot="card-description"')).toBe(
      "Too many wrong codes were entered for your account, so we stopped sending sign-in codes. Unlocking lets you ask for a new one. It does not sign you in.",
    );
  });

  it("renders the refusal and the way to sign-in, and no form, for a link that cannot be used", async () => {
    const html = await unlock({ token: null });
    expect({
      forms: elementsOf(html, "form", 'data-slot="form"').length,
      tone: attrOf(html, 'data-ref="unlock-refused"', "data-tone"),
      title: textOf(html, "div", 'data-slot="alert-title"'),
      signin: attrOf(html, 'data-slot="link"', "href"),
    }).toEqual({ forms: 0, tone: "destructive", title: "This link can&#39;t be used", signin: "/auth/signin" });
  });

  it("heads the page at the level the host places it, h1 by default", async () => {
    expect([
      elementsOf(await unlock(), "h1", 'class="text-xl"').length,
      elementsOf(await unlock({ level: 3 }), "h3", 'class="text-xl"').length,
    ]).toEqual([1, 1]);
  });

  it("composes the host's classes after its own on the root", async () => {
    const plain = attrOf(await unlock(), 'data-slot="card"', "class");
    expect(attrOf(await unlock({ class: "mt-8" }), 'data-slot="card"', "class")).toBe(`${plain} mt-8`);
  });
});
