/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import { createPageShell } from "../../app/shell";
import type { PageShell, ShellSlot } from "../../app/types";
import { getAppContext } from "../../context/types";
import type { RequestHandler } from "../../context/types";
import { render } from "../../testing/render";
import { mapHandler } from "../../testing/route";
import { Button } from "../../ui/core/button";
import { AuthLayout, AuthStep } from "../web/views/layout";
import { renderAuthRelyingFailure } from "./failure";

interface Served {
  readonly res: Response;
  readonly body: string;
  readonly slots: ShellSlot[];
}

async function served(handler: RequestHandler, { secured = true, shell = false } = {}): Promise<Served> {
  const app = new Forge();
  const slots: ShellSlot[] = [];
  if (shell) {
    const appShell: PageShell = (_c, content, slot) => {
      slots.push(slot);
      return (
        <html lang='en' data-shell='app'>
          <head>
            <title>{slot.meta.title}</title>
            <link rel='stylesheet' href='/app.css' />
          </head>
          <body>
            <nav>App chrome</nav>
            {content}
          </body>
        </html>
      );
    };
    app.setShell(appShell);
  }
  if (secured) applyMiddlewareChain(app, { securityHeaders: {} });
  mapHandler(app, "GET", "/page", handler);
  const res = await app.request("https://notes.example.test/page");
  return { res, body: await res.text(), slots };
}

const failure = (status: 400 | 403 | 503, signinPath = "/auth/signin", options?: { secured?: boolean; shell?: boolean }) =>
  served((context) => renderAuthRelyingFailure(getAppContext(context), status, signinPath), options);

const escaped = (text: string) => text.replaceAll("'", "&#39;");

function bareDocument(title: string, main: string): string {
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${title}</title><meta name="robots" content="noindex"></head><body>${main}</body></html>`
  );
}

function appDocument(title: string, main: string): string {
  return (
    `<!DOCTYPE html><html lang="en" data-shell="app"><head><title>${title}</title><link rel="stylesheet" href="/app.css"></head>` +
    `<body><nav>App chrome</nav>${main}</body></html>`
  );
}

const failureMain = (heading: string, description: string, href: string, action = "Sign in again") =>
  render(
    <AuthLayout id='auth-signin-failure'>
      <AuthStep
        heading={heading}
        description={description}
        action={
          <Button asChild class='w-full'>
            <a href={href}>{action}</a>
          </Button>
        }
      />
    </AuthLayout>,
  );

const FAILURES = [
  [400, "Sign-in didn't finish", "It was interrupted or took too long. Start it again from here.", "Sign in again"],
  [403, "You do not have access", "Your account cannot use this app. Ask an administrator for access, then try again.", "Try again"],
  [503, "Sign-in is unavailable", "The sign-in service did not answer. Try again in a few minutes.", "Sign in again"],
] as const;

describe("renderAuthRelyingFailure", () => {
  it.each(FAILURES)(
    "answers %p as a full, uncached HTML page headed %s, its one action signing in again",
    async (status, heading, description, action) => {
      const { res, body } = await failure(status);
      expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control"), res.headers.get("location"), body]).toEqual([
        status,
        "text/html; charset=utf-8",
        "no-store",
        null,
        bareDocument(escaped(heading), await failureMain(heading, description, "/auth/signin", action)),
      ]);
    },
  );

  it.each(FAILURES)(
    "renders %p through the app's own shell, naming itself the auth mount's signinFailure page",
    async (status, heading, description, action) => {
      const { body, slots } = await failure(status, "/auth/signin", { shell: true });
      expect({ body: body, slots }).toEqual({
        body: appDocument(escaped(heading), await failureMain(heading, description, "/auth/signin", action)),
        slots: [{ mount: "auth", page: "signinFailure", meta: { title: heading, robots: "noindex" } }],
      });
    },
  );

  it("escapes the sign-in path it links to", async () => {
    const { body } = await failure(400, '/auth/signin?a=1&b="x"<y>');
    expect(/<a href="([^"]*)"[^>]*>Sign in again<\/a>/.exec(body)?.[1]).toBe("/auth/signin?a=1&amp;b=&quot;x&quot;&lt;y&gt;");
  });

  it("renders the page intact where no security headers ran", async () => {
    const [, heading, description] = FAILURES[0];
    const { res, body } = await failure(400, "/auth/signin", { secured: false });
    expect([res.status, body]).toEqual([400, bareDocument(escaped(heading), await failureMain(heading, description, "/auth/signin"))]);
  });
});

describe("the relying pages under createPageShell", () => {
  it("link the app's stylesheet, so its theme paints them", async () => {
    const app = new Forge();
    app.setShell(createPageShell({ stylesheet: "/app.css", colorScheme: "system" }));
    mapHandler(app, "GET", "/failed", (context) => renderAuthRelyingFailure(getAppContext(context), 400, "/auth/signin"));
    const body = await (await app.request("https://notes.example.test/failed")).text();
    expect(/<head>.*<\/head>/.exec(body)?.[0]).toBe(
      '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">' +
        '<title>Sign-in didn&#39;t finish</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/app.css"></head>',
    );
  });
});
