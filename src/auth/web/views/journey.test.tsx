/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { HOSTILE_TEXT } from "../web.fixture";
import { AuthJourneyApp, AuthReturnToApp } from "./journey";

describe("AuthJourneyApp", () => {
  it("renders nothing when no registered app was resolved", async () => {
    expect(await render(<AuthJourneyApp appName={undefined} />)).toBe("");
  });

  it("says which app the sign-in continues to, the name set apart from the sentence", async () => {
    expect(await render(<AuthJourneyApp appName='Notes' />)).toBe(
      '<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground" data-ref="journey-app">Continue to ' +
        '<span data-ref="journey-app-name" class="font-semibold text-foreground">Notes</span></div>',
    );
  });

  it("escapes an administrator-chosen name", async () => {
    expect(await render(<AuthJourneyApp appName={HOSTILE_TEXT} />)).toBe(
      '<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground" data-ref="journey-app">Continue to ' +
        '<span data-ref="journey-app-name" class="font-semibold text-foreground">Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</span></div>',
    );
  });
});

const RETURN_LINK_OPEN =
  '<a data-slot="link" data-tone="primary" data-decoration="underline" class="[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] ' +
  "[--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] " +
  '[--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4" ';

describe("AuthReturnToApp", () => {
  it("links to the app's origin, naming it with its administrator-chosen name escaped", async () => {
    expect(await render(<AuthReturnToApp returnTo={{ name: HOSTILE_TEXT, href: "https://a.example" }} />)).toBe(
      `${RETURN_LINK_OPEN}href="https://a.example" data-ref="auth-return-to-app">Return to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</a>`,
    );
  });

  it("renders nothing when no app was resolved", async () => {
    expect(await render(<AuthReturnToApp returnTo={null} />)).toBe("");
  });

  it.each([
    { label: "a javascript: URL", href: "javascript:alert(1)", expected: "" },
    { label: "a scheme-relative URL", href: "//evil.example", expected: "" },
    { label: "an http origin", href: "http://a.example", expected: "" },
    { label: "an https URL carrying a path", href: "https://a.example/path", expected: "" },
    {
      label: "a bare https origin",
      href: "https://a.example",
      expected: `${RETURN_LINK_OPEN}href="https://a.example" data-ref="auth-return-to-app">Return to Notes</a>`,
    },
  ])("links only to a bare https origin, given $label", async ({ href, expected }) => {
    expect(await render(<AuthReturnToApp returnTo={{ name: "Notes", href }} />)).toBe(expected);
  });
});
