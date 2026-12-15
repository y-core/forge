/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { createIcon } from "../../../ui/core/icon";
import type { ForgeIcon } from "../../../ui/core/types";
import { elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED } from "../web.fixture";
import { AuthFormErrors } from "./form-errors";

const AppIcon = createIcon("/assets/icons.svg") as ForgeIcon<"alert">;

const ALERT_OPEN =
  '<div data-slot="alert" data-tone="destructive" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 ' +
  "text-sm [--tone:var(--color-destructive)] [--tone-fg:var(--color-destructive-foreground)] [--tone-text:var(--color-destructive-text)] " +
  "[--tone-soft:var(--color-status-danger-subtle)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] " +
  "[--tone-soft-border:var(--color-status-danger-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) " +
  '[--focus-ring:var(--color-ring)]"';
const ICON = '<svg data-slot="icon" class="size-4" aria-hidden="true"><use href="/assets/icons.svg#icon-alert"></use></svg>';
const TITLE = '<div data-slot="alert-title" class="leading-none font-medium tracking-tight">';
const DESCRIPTION = '<div data-slot="alert-description" class="text-sm leading-relaxed text-pretty">';

function errors(props: Partial<Parameters<typeof AuthFormErrors>[0]> = {}) {
  return render(<AuthFormErrors title='Sign-in failed' error={undefined} fields={[]} icon={AppIcon} {...props} />);
}

describe("AuthFormErrors", () => {
  it("renders nothing when neither the attempt nor a field was refused", async () => {
    expect(await errors({ fields: [{ name: "email", message: undefined }] })).toBe("");
  });

  it("names the attempt's refusal in a titled destructive alert, escaping what it says", async () => {
    expect(await errors({ error: HOSTILE_TEXT })).toBe(
      `${ALERT_OPEN}>${ICON}${TITLE}Sign-in failed</div>${DESCRIPTION}${HOSTILE_TEXT_ESCAPED}</div></div>`,
    );
  });

  it("summarizes one refused field with its count and a link to the control its inline error sits beside", async () => {
    expect(await errors({ fields: [{ name: "email", message: HOSTILE_TEXT }] })).toBe(
      `${ALERT_OPEN} data-ref="auth-error-summary">${ICON}${TITLE}1 problem to fix</div>${DESCRIPTION}<ul class="flex flex-col gap-1"><li>` +
        '<a data-slot="link" data-tone="primary" data-decoration="underline" class="[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] ' +
        "[--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] " +
        '[--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4" href="#field-email">' +
        `${HOSTILE_TEXT_ESCAPED}</a></li></ul></div></div>`,
    );
  });

  it("counts every refused field and skips the ones that were not", async () => {
    const html = await errors({
      fields: [
        { name: "email", message: "Enter an email address." },
        { name: "name", message: undefined },
        { name: "code", message: "That code has expired." },
      ],
    });
    expect({ title: /alert-title[^>]*>([^<]*)</.exec(html)?.[1], links: [...html.matchAll(/href="(#[^"]*)"/g)].map((match) => match[1]) }).toEqual({
      title: "2 problems to fix",
      links: ["#field-email", "#field-code"],
    });
  });

  it("renders the attempt's alert before the field summary when both were refused", async () => {
    const html = await errors({ error: "Too many attempts.", fields: [{ name: "email", message: "Enter an email address." }] });
    expect({
      alerts: elementsOf(html, "div", 'data-slot="alert"').length,
      order: html.indexOf("Too many attempts.") < html.indexOf('data-ref="auth-error-summary"'),
    }).toEqual({ alerts: 2, order: true });
  });
});
