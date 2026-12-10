/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { attrOf, attrsOf, elementOf, tagOf, textOf } from "../web.fixture";
import { ApprovalView, AUTH_APPROVAL_ID } from "./approval";
import type { ApprovalViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

function prompt(props: Partial<ApprovalViewProps> = {}) {
  return render(<ApprovalView submitPath='/approve?next=%2Fadmin' csrfToken='csrf-1' icon={AppIcon} {...props} />);
}

describe("ApprovalView", () => {
  it("asks for the administrator code in the words a visitor stopped on the way somewhere reads", async () => {
    const html = await prompt();
    expect(textOf(html, "div", 'data-slot="card-description"')).toBe("Enter a valid administrator code to continue.");
  });

  it("posts the code to the path it was given, return-to included, with the token as a field", async () => {
    const html = await prompt();
    expect({
      action: attrOf(html, 'data-slot="form"', "action"),
      method: attrOf(html, 'data-slot="form"', "method"),
      token: attrOf(html, 'data-slot="form-csrf"', "value"),
      type: attrOf(html, 'data-ref="approval-code"', "type"),
    }).toEqual({ action: "/approve?next=%2Fadmin", method: "post", token: "csrf-1", type: "password" });
  });

  it("marks the field invalid and wires the refusal to it, only when there is one", async () => {
    const clean = await prompt();
    const refused = await prompt({ fieldError: "Approval failed. Please try again." });
    expect({
      before: attrOf(clean, 'data-ref="approval-code"', "aria-invalid"),
      after: attrOf(refused, 'data-ref="approval-code"', "aria-describedby"),
      error: textOf(refused, "p", 'id="field-code-error"').split("</svg>").at(-1),
    }).toEqual({ before: "", after: "field-code-error", error: "Approval failed. Please try again." });
  });

  it("draws the alert glyph from its icon inside the code field's error, ahead of the message", async () => {
    const html = await prompt({ fieldError: "Approval failed. Please try again." });
    expect(elementOf(html, "p", 'id="field-code-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-code-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        "Approval failed. Please try again.</p>",
    );
  });

  it("draws no glyph while nothing was refused", async () => {
    expect(tagOf(await prompt(), 'data-slot="icon"')).toBe("");
  });

  it("renders the challenge it is handed before the submit button, and none without one", async () => {
    const html = await prompt({ turnstile: { siteKey: "site-key", action: "approval" } });
    expect({
      widget: attrOf(html, 'data-sitekey="site-key"', "data-action"),
      before: html.indexOf('data-sitekey="site-key"') < html.indexOf('data-ref="approval-submit"'),
      absent: tagOf(await prompt(), 'data-sitekey="site-key"'),
    }).toEqual({ widget: "approval", before: true, absent: "" });
  });

  it("submits over htmx into its own card beside the submit-mode challenge, keeping the native action", async () => {
    const html = await prompt({ turnstile: { siteKey: "site-key", action: "approval" } });
    const form = attrsOf(html, 'data-slot="form"');
    expect({
      action: form.action,
      post: form["hx-post"],
      target: form["hx-target"],
      swap: form["hx-swap"],
      card: attrsOf(html, 'data-slot="card"').id,
      challenge: attrOf(elementOf(html, "form", 'data-slot="form"'), 'data-sitekey="site-key"', "data-challenge"),
    }).toEqual({
      action: "/approve?next=%2Fadmin",
      post: "/approve?next=%2Fadmin",
      target: `#${AUTH_APPROVAL_ID}`,
      swap: "outerHTML",
      card: "auth-approval",
      challenge: "submit",
    });
  });

  it("takes its heading level and its width from the host page", async () => {
    const html = await prompt({ level: 2, class: "max-w-none" });
    expect({ heading: textOf(html, "h2", 'class="text-xl"'), root: attrOf(html, 'data-slot="card"', "class").split(" ").at(-1) }).toEqual({
      heading: "Administrator approval",
      root: "max-w-none",
    });
  });
});
