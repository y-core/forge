/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import { HOSTILE_TEXT } from "../../web/web.fixture";
import type { AuthIssuerRefusal } from "./types";
import { AuthIssuerDeniedView, AuthIssuerRefusedView } from "./views";

function refusedCard(title: string, detail: string): string {
  return (
    '<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-md" data-ref="issuer-refused">' +
    '<div data-slot="card-header" class="grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5">' +
    `<div data-slot="card-title" class="col-start-1 leading-none font-semibold text-card-foreground"><h1 class="text-xl">${title}</h1></div>` +
    `<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground">${detail}</div>` +
    "</div></div>"
  );
}

describe("AuthIssuerRefusedView", () => {
  it.each<{ refusal: AuthIssuerRefusal; expected: string }>([
    {
      refusal: "malformed",
      expected: refusedCard("This sign-in link is not valid", "The app that sent you here built the request wrongly. Go back and try again."),
    },
    {
      refusal: "unknown-client",
      expected: refusedCard("This app cannot sign you in here", "The app that sent you here is not registered with this sign-in service."),
    },
    {
      refusal: "unregistered-redirect",
      expected: refusedCard("This sign-in link is not valid", "The app that sent you here asked to return to an address it has not registered."),
    },
    {
      refusal: "unregistered-post-logout",
      expected: refusedCard("This sign-out link is not valid", "The app that sent you here asked to return to an address it has not registered."),
    },
  ])("renders the $refusal refusal in its own words, under one heading and with no link anywhere", async ({ refusal, expected }) => {
    expect(await render(<AuthIssuerRefusedView refusal={refusal} />)).toBe(expected);
  });
});

describe("AuthIssuerDeniedView", () => {
  it("names the app and the account, the app's name escaped, and links to the sign-out page", async () => {
    expect(await render(<AuthIssuerDeniedView clientName={HOSTILE_TEXT} email='ada@example.com' signoutPath='/signout' />)).toBe(
      '<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-md" data-ref="issuer-denied">' +
        '<div data-slot="card-header" class="grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5">' +
        '<div data-slot="card-title" class="col-start-1 leading-none font-semibold text-card-foreground">' +
        '<h1 class="text-xl">You do not have access to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</h1></div>' +
        '<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground">' +
        "You are signed in as ada@example.com. Ask an administrator of Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39; for access, or sign in with another account.</div>" +
        "</div>" +
        '<div data-slot="card-content" class="px-6 py-5">' +
        '<a data-slot="link" data-tone="primary" data-decoration="underline" class="[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4" href="/signout" data-ref="issuer-switch-account">Sign out</a>' +
        "</div></div>",
    );
  });
});
