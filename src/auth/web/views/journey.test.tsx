/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { resolveButtonClasses } from "../../../ui/core/button";
import { HOSTILE_TEXT } from "../web.fixture";
import { AuthContinue, AuthJourneyLine, authBackToApp } from "./journey";

describe("AuthJourneyLine", () => {
  it("renders nothing when no registered app was resolved", async () => {
    expect(await render(<AuthJourneyLine appName={undefined} />)).toBe("");
  });

  it("says which app the sign-in continues to in a centered line of its own, the name set apart and escaped", async () => {
    expect(await render(<AuthJourneyLine appName={HOSTILE_TEXT} />)).toBe(
      '<p data-ref="journey-app" class="text-center text-sm text-muted-foreground">Continue to ' +
        '<span data-ref="journey-app-name" class="font-semibold text-foreground">Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</span></p>',
    );
  });
});

describe("authBackToApp", () => {
  it("links the top bar back to the app's origin, naming the app as its administrator named it", () => {
    expect(authBackToApp({ name: HOSTILE_TEXT, href: "https://a.example" })).toEqual({
      href: "https://a.example",
      label: `Back to ${HOSTILE_TEXT}`,
      kind: "app",
    });
  });

  it("answers no link when no app was resolved", () => {
    expect(authBackToApp(null)).toBeUndefined();
  });

  it.each([
    { label: "a javascript: URL", href: "javascript:alert(1)" },
    { label: "a scheme-relative URL", href: "//evil.example" },
    { label: "an http origin", href: "http://a.example" },
    { label: "an https URL carrying a path", href: "https://a.example/path" },
  ])("answers no link for $label, linking only to a bare https origin", ({ href }) => {
    expect(authBackToApp({ name: "Notes", href })).toBeUndefined();
  });
});

describe("AuthContinue", () => {
  const button = (href: string, label: string, cls?: string) =>
    `<a href="${href}" data-ref="auth-continue" class="${resolveButtonClasses({ class: cls })}" data-slot="button">${label}</a>`;

  it.each([
    {
      label: "names the registered app it continues to",
      appName: "Notes",
      expected: button("/authorize?client_id=c&amp;state=s", "Continue to Notes"),
    },
    { label: "says Continue alone when no app is known", appName: null, expected: button("/authorize?client_id=c&amp;state=s", "Continue") },
    {
      label: "escapes an administrator-chosen name",
      appName: HOSTILE_TEXT,
      expected: button("/authorize?client_id=c&amp;state=s", "Continue to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;"),
    },
  ])("is a primary button link to its path that $label", async ({ appName, expected }) => {
    expect(await render(<AuthContinue onward={{ href: "/authorize?client_id=c&state=s", appName }} />)).toBe(expected);
  });

  it("composes the caller's class after its own", async () => {
    expect(await render(<AuthContinue onward={{ href: "/app", appName: null }} class='self-start' />)).toBe(
      button("/app", "Continue", "self-start"),
    );
  });
});
