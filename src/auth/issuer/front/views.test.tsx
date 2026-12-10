/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import { shellCtx } from "../../../app/shell";
import type { PageShell } from "../../../app/types";
import type { FC } from "../../../render/jsx/types";
import { render } from "../../../testing/render";
import { HOSTILE_TEXT } from "../../web/web.fixture";
import type { AuthIssuerDeniedViewProps, AuthIssuerRefusal, AuthIssuerRefusedViewProps, AuthIssuerViews } from "./types";
import { AuthIssuerDeniedView, AuthIssuerRefusedView, renderAuthIssuerDenied, renderAuthIssuerRefused } from "./views";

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

const DENIED_CARD =
  '<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-md" data-ref="issuer-denied">' +
  '<div data-slot="card-header" class="grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5">' +
  '<div data-slot="card-title" class="col-start-1 leading-none font-semibold text-card-foreground">' +
  '<h1 class="text-xl">You do not have access to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</h1></div>' +
  '<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground">' +
  "You are signed in as ada@example.com. Ask an administrator of Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39; for access, or sign in with another account.</div>" +
  "</div>" +
  '<div data-slot="card-content" class="px-6 py-5">' +
  '<a data-slot="link" data-tone="primary" data-decoration="underline" class="[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4" href="/signout" data-ref="issuer-switch-account">Sign out</a>' +
  "</div></div>";

describe("AuthIssuerDeniedView", () => {
  it("names the app and the account, the app's name escaped, and links to the sign-out page", async () => {
    expect(await render(<AuthIssuerDeniedView clientName={HOSTILE_TEXT} email='ada@example.com' signoutPath='/signout' returnTo={null} />)).toBe(
      DENIED_CARD,
    );
  });

  it("links back to the app after the sign-out link when it is handed one", async () => {
    expect(
      await render(
        <AuthIssuerDeniedView
          clientName='Notes'
          email='ada@example.com'
          signoutPath='/signout'
          returnTo={{ name: HOSTILE_TEXT, href: "https://notes.example.test" }}
        />,
      ),
    ).toBe(
      '<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-md" data-ref="issuer-denied">' +
        '<div data-slot="card-header" class="grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5">' +
        '<div data-slot="card-title" class="col-start-1 leading-none font-semibold text-card-foreground">' +
        '<h1 class="text-xl">You do not have access to Notes</h1></div>' +
        '<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground">' +
        "You are signed in as ada@example.com. Ask an administrator of Notes for access, or sign in with another account.</div>" +
        "</div>" +
        '<div data-slot="card-content" class="px-6 py-5">' +
        '<a data-slot="link" data-tone="primary" data-decoration="underline" class="[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4" href="/signout" data-ref="issuer-switch-account">Sign out</a>' +
        '<a data-slot="link" data-tone="primary" data-decoration="underline" class="[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4" href="https://notes.example.test" data-ref="auth-return-to-app">Return to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;</a>' +
        "</div></div>",
    );
  });
});

const appShell: PageShell = (_c, content) => (
  <html lang='en'>
    <body>{content}</body>
  </html>
);

function context(): RequestContext {
  const c = new RequestContext(new Request("http://localhost/authorize"));
  shellCtx.set(c, appShell);
  return c;
}

function documentOf(body: string): string {
  return `<!DOCTYPE html><html lang="en"><body>${body}</body></html>`;
}

function recording<Props>(draw: (props: Props) => string) {
  const seen: Props[] = [];
  const View: FC<Props> = (props) => {
    seen.push(props);
    return <main data-view='own'>{draw(props)}</main>;
  };
  return { View, seen };
}

const DENIED: AuthIssuerDeniedViewProps = { clientName: HOSTILE_TEXT, email: "ada@example.com", signoutPath: "/signout", returnTo: null };

const malformedCard = refusedCard("This sign-in link is not valid", "The app that sent you here built the request wrongly. Go back and try again.");

describe("renderAuthIssuerRefused", () => {
  it.each<AuthIssuerRefusal>(["malformed", "unknown-client", "unregistered-redirect", "unregistered-post-logout"])(
    "serves views.refused's markup for the %s refusal, handing it only the refusal, under forge's 400 and headers",
    async (refusal) => {
      const own = recording<AuthIssuerRefusedViewProps>((props) => `refused: ${props.refusal}`);
      const fallback = await renderAuthIssuerRefused(context(), refusal, undefined);
      const res = await renderAuthIssuerRefused(context(), refusal, { refused: own.View });
      expect({ seen: own.seen, status: [res.status, fallback.status], headers: [...res.headers].sort(), body: await res.text() }).toStrictEqual({
        seen: [{ refusal }],
        status: [400, 400],
        headers: [...fallback.headers].sort(),
        body: documentOf(`<main data-view="own">refused: ${refusal}</main>`),
      });
    },
  );

  it.each<[string, AuthIssuerViews | undefined]>([
    ["no views", undefined],
    ["an empty views", {}],
  ])("renders forge's own refusal page given %s", async (_name, views) => {
    const res = await renderAuthIssuerRefused(context(), "malformed", views);
    expect([res.status, await res.text()]).toEqual([400, documentOf(malformedCard)]);
  });

  it("renders forge's own refusal page when only denied is overridden", async () => {
    const own = recording<AuthIssuerDeniedViewProps>((props) => props.clientName);
    const res = await renderAuthIssuerRefused(context(), "malformed", { denied: own.View });
    expect([res.status, await res.text(), own.seen]).toEqual([400, documentOf(malformedCard), []]);
  });
});

describe("renderAuthIssuerDenied", () => {
  it("serves views.denied's markup, escaped, handing it exactly the app, the account and the sign-out path, under forge's 403 and headers", async () => {
    const own = recording<AuthIssuerDeniedViewProps>((props) => `${props.clientName} / ${props.email} / ${props.signoutPath}`);
    const fallback = await renderAuthIssuerDenied(context(), DENIED, undefined);
    const res = await renderAuthIssuerDenied(context(), DENIED, { denied: own.View });
    expect({ seen: own.seen, status: [res.status, fallback.status], headers: [...res.headers].sort(), body: await res.text() }).toStrictEqual({
      seen: [{ clientName: HOSTILE_TEXT, email: "ada@example.com", signoutPath: "/signout", returnTo: null }],
      status: [403, 403],
      headers: [...fallback.headers].sort(),
      body: documentOf('<main data-view="own">Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39; / ada@example.com / /signout</main>'),
    });
  });

  it("hands views.denied the link back to the app", async () => {
    const own = recording<AuthIssuerDeniedViewProps>((props) => `${props.returnTo?.name} at ${props.returnTo?.href}`);
    const returnTo = { name: "Notes", href: "https://notes.example.test" };
    const res = await renderAuthIssuerDenied(context(), { ...DENIED, returnTo }, { denied: own.View });
    expect({ seen: own.seen.map((props) => props.returnTo), body: await res.text() }).toStrictEqual({
      seen: [returnTo],
      body: documentOf('<main data-view="own">Notes at https://notes.example.test</main>'),
    });
  });

  it.each<[string, AuthIssuerViews | undefined]>([
    ["no views", undefined],
    ["an empty views", {}],
  ])("renders forge's own access-denied page given %s", async (_name, views) => {
    const res = await renderAuthIssuerDenied(context(), DENIED, views);
    expect([res.status, await res.text()]).toEqual([403, documentOf(await render(<AuthIssuerDeniedView {...DENIED} />))]);
  });

  it("renders forge's own access-denied page when only refused is overridden", async () => {
    const own = recording<AuthIssuerRefusedViewProps>((props) => props.refusal);
    const res = await renderAuthIssuerDenied(context(), DENIED, { refused: own.View });
    expect([res.status, await res.text(), own.seen]).toEqual([403, documentOf(await render(<AuthIssuerDeniedView {...DENIED} />)), []]);
  });
});

// An unused `@ts-expect-error` is itself an error under this tsconfig, so each one below is a live
// assertion that the compiler holds an override to the props of the page it replaces.
describe("AuthIssuerViews holds an override to its own page's props", () => {
  it("refuses forge's access-denied view as the refused entry", () => {
    // @ts-expect-error -- `refused` is held to `AuthIssuerRefusedViewProps`, which carries no client name, account or sign-out path
    const views: AuthIssuerViews = { refused: AuthIssuerDeniedView };
    expect(views.refused).toBe(AuthIssuerDeniedView);
  });

  it("refuses an entry typed for the refusal page as the denied entry", () => {
    const OwnRefused: FC<AuthIssuerRefusedViewProps> = ({ refusal }) => <p>{refusal}</p>;
    // @ts-expect-error -- `denied` is held to `AuthIssuerDeniedViewProps`, which carries no refusal
    const views: AuthIssuerViews = { denied: OwnRefused };
    expect(views.denied).toBe(OwnRefused);
  });
});
