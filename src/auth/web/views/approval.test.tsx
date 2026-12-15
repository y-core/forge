/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { attrOf, attrsOf, AUTH_STEP_HEADING_CLASS, elementOf, elementsOf, tagOf, textOf } from "../web.fixture";
import { ApprovalView, AUTH_APPROVAL_ID } from "./approval";
import type { ApprovalViewProps } from "./types";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

function prompt(props: Partial<ApprovalViewProps> = {}) {
  return render(<ApprovalView submitPath='/approve?next=%2Fadmin' csrfToken='csrf-1' icon={AppIcon} {...props} />);
}

describe("ApprovalView", () => {
  it("is one step in the page's <main>: the heading naming the task, the prompt, and the submit naming its action", async () => {
    const html = await prompt();
    expect({
      mains: html.match(/<main[\s>]/g)?.length,
      heading: textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`),
      description: textOf(html, "p", 'data-slot="auth-step-description"'),
      submit: textOf(html, "button", 'data-ref="approval-submit"'),
    }).toEqual({ mains: 1, heading: "Administrator approval", description: "Enter the administrator code to continue.", submit: "Approve" });
  });

  it("summarizes a refused code above the form, linking to the field, and shows no summary while nothing was refused", async () => {
    const refused = await prompt({ fieldError: "That approval did not go through. Try again." });
    expect({
      before: elementsOf(await prompt(), "div", 'data-ref="auth-error-summary"').length,
      tone: attrOf(refused, 'data-ref="auth-error-summary"', "data-tone"),
      href: attrOf(elementOf(refused, "div", 'data-ref="auth-error-summary"'), 'data-slot="link"', "href"),
      above: refused.indexOf('data-ref="auth-error-summary"') < refused.indexOf('data-slot="form"'),
    }).toEqual({ before: 0, tone: "destructive", href: "#field-code", above: true });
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
    const refused = await prompt({ fieldError: "That approval did not go through. Try again." });
    expect({
      before: attrOf(clean, 'data-ref="approval-code"', "aria-invalid"),
      after: attrOf(refused, 'data-ref="approval-code"', "aria-describedby"),
      error: textOf(refused, "p", 'id="field-code-error"').split("</svg>").at(-1),
    }).toEqual({ before: "", after: "field-code-error", error: "That approval did not go through. Try again." });
  });

  it("draws the alert glyph from its icon inside the code field's error, ahead of the message", async () => {
    const html = await prompt({ fieldError: "That approval did not go through. Try again." });
    expect(elementOf(html, "p", 'id="field-code-error"')).toBe(
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-code-error">' +
        '<svg data-slot="icon" class="me-2 inline-block size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>' +
        "That approval did not go through. Try again.</p>",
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

  it("submits over htmx into its own page root beside the submit-mode challenge, keeping the native action", async () => {
    const html = await prompt({ turnstile: { siteKey: "site-key", action: "approval" } });
    const form = attrsOf(html, 'data-slot="form"');
    expect({
      action: form.action,
      post: form["hx-post"],
      target: form["hx-target"],
      swap: form["hx-swap"],
      root: attrsOf(html, 'data-slot="auth-layout"').id,
      challenge: attrOf(elementOf(html, "form", 'data-slot="form"'), 'data-sitekey="site-key"', "data-challenge"),
    }).toEqual({
      action: "/approve?next=%2Fadmin",
      post: "/approve?next=%2Fadmin",
      target: `#${AUTH_APPROVAL_ID}`,
      swap: "outerHTML",
      root: "auth-approval",
      challenge: "submit",
    });
  });

  it("takes its heading level from the host page, dropping its <main> below level 1, and composes the host's class last", async () => {
    const html = await prompt({ level: 2, class: "max-w-none" });
    expect({
      heading: textOf(html, "h2", `class="${AUTH_STEP_HEADING_CLASS}"`),
      mains: elementsOf(html, "main", 'data-slot="auth-layout"').length,
      root: attrsOf(html, 'data-slot="auth-step"'),
    }).toEqual({
      heading: "Administrator approval",
      mains: 0,
      root: { id: AUTH_APPROVAL_ID, "data-slot": "auth-step", class: "flex flex-col gap-6 max-w-none" },
    });
  });
});
