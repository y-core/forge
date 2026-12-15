/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import { shellCtx } from "../../../app/shell";
import type { PageShell } from "../../../app/types";
import type { FC } from "../../../render/jsx/types";
import { findElements } from "../../../testing/markup";
import { render } from "../../../testing/render";
import { Button } from "../../../ui/core/button";
import { AuthLayout, AuthStep } from "../../web/views/layout";
import { HOSTILE_TEXT } from "../../web/web.fixture";
import type { AuthIssuerDeniedViewProps, AuthIssuerRefusal, AuthIssuerRefusedViewProps, AuthIssuerViews } from "./types";
import { AuthIssuerDeniedView, AuthIssuerRefusedView, renderAuthIssuerDenied, renderAuthIssuerRefused } from "./views";

function refusedPage(title: string, detail: string): Promise<string> {
  return render(
    <AuthLayout id='issuer-refused'>
      <AuthStep heading={title} description={detail} />
    </AuthLayout>,
  );
}

const BRAND = { name: "Acme ID", logo: "/brand.svg" };

const SWITCH_ACCOUNT = (
  <Button asChild class='w-full'>
    <a href='/signout' data-ref='issuer-switch-account'>
      Sign out
    </a>
  </Button>
);

describe("AuthIssuerRefusedView", () => {
  it.each<{ refusal: AuthIssuerRefusal; expected: Promise<string> }>([
    {
      refusal: "malformed",
      expected: refusedPage("This sign-in link can't be used", "The app that sent you here built the request wrongly. Go back and try again."),
    },
    {
      refusal: "unknown-client",
      expected: refusedPage("This app cannot sign you in here", "The app that sent you here is not registered with this sign-in service."),
    },
    {
      refusal: "unregistered-redirect",
      expected: refusedPage("This sign-in link can't be used", "The app that sent you here asked to return to an address it has not registered."),
    },
    {
      refusal: "unregistered-post-logout",
      expected: refusedPage("This sign-out link can't be used", "The app that sent you here asked to return to an address it has not registered."),
    },
  ])("renders the $refusal refusal in its own words, one step in the page's <main>, and no link anywhere", async ({ refusal, expected }) => {
    const html = await render(<AuthIssuerRefusedView refusal={refusal} />);
    expect([html, findElements(html, "main").length, findElements(html, "a")]).toEqual([await expected, 1, []]);
  });

  it("draws the brand it is handed in the top bar", async () => {
    expect(await render(<AuthIssuerRefusedView refusal='unknown-client' brand={BRAND} />)).toBe(
      await render(
        <AuthLayout id='issuer-refused' topBar={{ brand: BRAND }}>
          <AuthStep
            heading='This app cannot sign you in here'
            description='The app that sent you here is not registered with this sign-in service.'
          />
        </AuthLayout>,
      ),
    );
  });
});

describe("AuthIssuerDeniedView", () => {
  it("names the app and the account, the app's name escaped, with the sign-out as its one action, in the page's <main>", async () => {
    expect(await render(<AuthIssuerDeniedView clientName={HOSTILE_TEXT} email='ada@example.com' signoutPath='/signout' returnTo={null} />)).toBe(
      await render(
        <AuthLayout id='issuer-denied'>
          <AuthStep
            heading={`You do not have access to ${HOSTILE_TEXT}`}
            description={`You are signed in as ada@example.com. Ask an administrator of ${HOSTILE_TEXT} for access, or sign in with another account.`}
            action={SWITCH_ACCOUNT}
          />
        </AuthLayout>,
      ),
    );
  });

  it("links back to the app from the top bar when it is handed one", async () => {
    const returnTo = { name: HOSTILE_TEXT, href: "https://notes.example.test" };
    expect(await render(<AuthIssuerDeniedView clientName='Notes' email='ada@example.com' signoutPath='/signout' returnTo={returnTo} />)).toBe(
      await render(
        <AuthLayout id='issuer-denied' topBar={{ link: { href: returnTo.href, label: `Back to ${HOSTILE_TEXT}`, kind: "app" } }}>
          <AuthStep
            heading='You do not have access to Notes'
            description='You are signed in as ada@example.com. Ask an administrator of Notes for access, or sign in with another account.'
            action={SWITCH_ACCOUNT}
          />
        </AuthLayout>,
      ),
    );
  });

  it("draws the brand it is handed in the top bar, beside the link back", async () => {
    const returnTo = { name: "Notes", href: "https://notes.example.test" };
    expect(
      await render(<AuthIssuerDeniedView clientName='Notes' email='ada@example.com' signoutPath='/signout' returnTo={returnTo} brand={BRAND} />),
    ).toBe(
      await render(
        <AuthLayout id='issuer-denied' topBar={{ brand: BRAND, link: { href: returnTo.href, label: "Back to Notes", kind: "app" } }}>
          <AuthStep
            heading='You do not have access to Notes'
            description='You are signed in as ada@example.com. Ask an administrator of Notes for access, or sign in with another account.'
            action={SWITCH_ACCOUNT}
          />
        </AuthLayout>,
      ),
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

const malformedPage = refusedPage(
  "This sign-in link can't be used",
  "The app that sent you here built the request wrongly. Go back and try again.",
);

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
    expect([res.status, await res.text()]).toEqual([400, documentOf(await malformedPage)]);
  });

  it("hands views.refused the brand, and forge's own page draws it", async () => {
    const own = recording<AuthIssuerRefusedViewProps>((props) => props.brand?.name ?? "");
    const res = await renderAuthIssuerRefused(context(), "malformed", { refused: own.View }, BRAND);
    const fallback = await renderAuthIssuerRefused(context(), "malformed", undefined, BRAND);
    expect({ seen: own.seen, own: await res.text(), fallback: await fallback.text() }).toStrictEqual({
      seen: [{ refusal: "malformed", brand: BRAND }],
      own: documentOf('<main data-view="own">Acme ID</main>'),
      fallback: documentOf(await render(<AuthIssuerRefusedView refusal='malformed' brand={BRAND} />)),
    });
  });

  it("renders forge's own refusal page when only denied is overridden", async () => {
    const own = recording<AuthIssuerDeniedViewProps>((props) => props.clientName);
    const res = await renderAuthIssuerRefused(context(), "malformed", { denied: own.View });
    expect([res.status, await res.text(), own.seen]).toEqual([400, documentOf(await malformedPage), []]);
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

  it("hands views.denied the brand, and forge's own page draws it", async () => {
    const own = recording<AuthIssuerDeniedViewProps>((props) => props.brand?.name ?? "");
    const res = await renderAuthIssuerDenied(context(), DENIED, { denied: own.View }, BRAND);
    const fallback = await renderAuthIssuerDenied(context(), DENIED, undefined, BRAND);
    expect({ seen: own.seen, own: await res.text(), fallback: await fallback.text() }).toStrictEqual({
      seen: [{ ...DENIED, brand: BRAND }],
      own: documentOf('<main data-view="own">Acme ID</main>'),
      fallback: documentOf(await render(<AuthIssuerDeniedView {...DENIED} brand={BRAND} />)),
    });
  });

  it("renders forge's own access-denied page when only refused is overridden", async () => {
    const own = recording<AuthIssuerRefusedViewProps>((props) => props.refusal);
    const res = await renderAuthIssuerDenied(context(), DENIED, { refused: own.View });
    expect([res.status, await res.text(), own.seen]).toEqual([403, documentOf(await render(<AuthIssuerDeniedView {...DENIED} />)), []]);
  });
});

const titledShell: PageShell = (_c, content, slot) => (
  <html lang='en'>
    <head>
      <title>{slot.meta.title}</title>
    </head>
    <body>{content}</body>
  </html>
);

function titled(): RequestContext {
  const c = new RequestContext(new Request("http://localhost/authorize"));
  shellCtx.set(c, titledShell);
  return c;
}

async function titleAndHeading(res: Response): Promise<[string | undefined, string | undefined]> {
  const body = await res.text();
  return [/<title>(.*?)<\/title>/.exec(body)?.[1], /<h1[^>]*>(.*?)<\/h1>/.exec(body)?.[1]];
}

describe("the issuer pages' titles", () => {
  it.each<AuthIssuerRefusal>(["malformed", "unknown-client", "unregistered-redirect", "unregistered-post-logout"])(
    "repeat the %s refusal's heading",
    async (refusal) => {
      const [title, heading] = await titleAndHeading(await renderAuthIssuerRefused(titled(), refusal, undefined));
      expect(title).toBe(heading);
    },
  );

  it("repeat the access-denied heading, the app's name escaped once", async () => {
    expect(await titleAndHeading(await renderAuthIssuerDenied(titled(), DENIED, undefined))).toEqual([
      "You do not have access to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;",
      "You do not have access to Ada &amp; &quot;Bob&quot; &lt;script&gt;&#39;x&#39;",
    ]);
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
