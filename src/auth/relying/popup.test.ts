import { describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import { getAppContext } from "../../context/types";
import { mapHandler } from "../../testing/route";
import { renderAuthSigninPopupDone } from "./popup";

function popupApp(next: string, { secured }: { secured: boolean }): Forge {
  const app = new Forge();
  if (secured) applyMiddlewareChain(app, { securityHeaders: {} });
  mapHandler(app, "GET", "/done", (context) => renderAuthSigninPopupDone(getAppContext(context), next));
  return app;
}

async function rendered(next = "/notes", secured = true): Promise<{ res: Response; body: string }> {
  const res = await popupApp(next, { secured }).request("https://notes.example.test/done");
  return { res, body: await res.text() };
}

const SIGNAL = [
  'const channel = new BroadcastChannel("forge:auth-signin-popup");',
  'channel.postMessage({"kind":"signed-in"});',
  "channel.close();",
  "window.close();",
];

function page(href: string, nonce: string): string {
  return `<!DOCTYPE html><html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Signed in</title>
    </head>
    <body>
      <main>
        <h1>You're signed in</h1>
        <p>You can close this window. <a href="${href}">Continue in this window</a></p>
      </main>
      <script nonce="${nonce}">
        ${SIGNAL.join("\n        ")}
      </script>
    </body>
  </html>`;
}

function nonceOf(body: string): string {
  return /<script nonce="([^"]*)">/.exec(body)?.[1] ?? "";
}

function scriptOf(body: string): string[] {
  return (/<script nonce="[^"]*">([\s\S]*?)<\/script>/.exec(body)?.[1] ?? "").trim().split(/\s*\n\s*/);
}

describe("renderAuthSigninPopupDone", () => {
  it("answers a full, uncached HTML page and no redirect", async () => {
    const { res, body } = await rendered();
    expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control"), res.headers.get("location")]).toEqual([
      200,
      "text/html; charset=utf-8",
      "no-store",
      null,
    ]);
    expect(body).toBe(page("/notes", nonceOf(body)));
  });

  it("carries the nonce the response's CSP allows scripts by", async () => {
    const { res, body } = await rendered();
    const allowed = /script-src[^;]*'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
    expect([typeof allowed, nonceOf(body)]).toEqual(["string", allowed]);
  });

  it("posts the signed-in kind on the contract's channel, and nothing more, before it closes the window", async () => {
    const { body } = await rendered();
    expect(scriptOf(body)).toEqual(SIGNAL);
  });

  it("escapes next in the link it keeps for a browser that refuses to close the window", async () => {
    const { body } = await rendered('/a?b=1&c="x"<y>');
    expect(/<a href="([^"]*)">Continue in this window<\/a>/.exec(body)?.[1]).toBe("/a?b=1&amp;c=&quot;x&quot;&lt;y&gt;");
  });

  it("renders an empty nonce and the rest of the page intact where no security headers ran", async () => {
    const { res, body } = await rendered("/notes", false);
    expect([res.status, body]).toEqual([200, page("/notes", "")]);
  });
});
