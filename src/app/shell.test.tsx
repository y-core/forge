/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import { createSecurityHeaders } from "../security/headers";
import { mapHandler } from "../testing/route";
import { createApp } from "./app";
import { createPageShell, renderShell, shellCtx } from "./shell";
import type { PageShell } from "./types";

const SLOT = { mount: "auth", page: "signin", meta: { title: "Sign in" } };

const HEAD = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">';

function context(shell?: PageShell): RequestContext {
  const c = new RequestContext(new Request("http://localhost/auth/signin"));
  if (shell) shellCtx.set(c, shell);
  return c;
}

describe("renderShell without a registered shell", () => {
  it("renders a complete document titled from the slot, not a doctype in front of the content", async () => {
    const res = await renderShell(context(), <p>hello</p>, SLOT);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe(`<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title></head><body><p>hello</p></body></html>`);
  });

  it("escapes a title the mount did not write itself, leaving no unescaped copy anywhere in the document", async () => {
    const res = await renderShell(context(), <p>hello</p>, { ...SLOT, meta: { title: "Ada & Co <admin>" } });
    expect(await res.text()).toBe(
      `<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Ada &amp; Co &lt;admin&gt;</title></head><body><p>hello</p></body></html>`,
    );
  });

  it("carries the status and headers the mount asked for", async () => {
    const res = await renderShell(context(), <p>no</p>, SLOT, { status: 401, headers: { "x-auth-step": "signin" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("x-auth-step")).toBe("signin");
  });
});

describe("createPageShell", () => {
  it("links one stylesheet and loads one module script in <head> from single values, leaving <body> to the content", async () => {
    const shell = createPageShell({ stylesheet: "/app.css", script: "/app.js" });
    const res = await renderShell(context(shell), <p>hi</p>, SLOT);
    expect(await res.text()).toBe(
      `<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title><link rel="stylesheet" href="/app.css">` +
        '<script type="module" src="/app.js"></script></head><body><p>hi</p></body></html>',
    );
  });

  it("keeps every stylesheet and script of a list in <head>, scripts after stylesheets, in the order given", async () => {
    const shell = createPageShell({ stylesheet: ["/a.css", "/b.css"], script: ["/a.js", "/b.js"], lang: "cy" });
    const body = await (await renderShell(context(shell), <p>hi</p>, SLOT)).text();
    expect(body).toBe(
      `<!DOCTYPE html><html lang="cy"><head>${HEAD}<title>Sign in</title>` +
        '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">' +
        '<script type="module" src="/a.js"></script><script type="module" src="/b.js"></script></head>' +
        "<body><p>hi</p></body></html>",
    );
  });

  it("titles each page from its own slot, so one registration serves every mount", async () => {
    const shell = createPageShell();
    const signin = await (await renderShell(context(shell), <p>a</p>, SLOT)).text();
    const logs = await (await renderShell(context(shell), <p>b</p>, { mount: "logs", page: "logs", meta: { title: "Logs" } })).text();
    expect(signin).toBe(`<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title></head><body><p>a</p></body></html>`);
    expect(logs).toBe(`<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Logs</title></head><body><p>b</p></body></html>`);
  });
});

describe("createPageShell colorScheme", () => {
  it("stamps the system theme preference on <html> and declares both schemes in <head> for `system`", async () => {
    const body = await (await renderShell(context(createPageShell({ colorScheme: "system", stylesheet: "/app.css" })), <p>hi</p>, SLOT)).text();
    expect(body).toBe(
      `<!DOCTYPE html><html lang="en" data-theme-preference="system"><head>${HEAD}<meta name="color-scheme" content="light dark">` +
        '<title>Sign in</title><link rel="stylesheet" href="/app.css"></head><body><p>hi</p></body></html>',
    );
  });

  const LIGHT = `<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title></head><body><p>hi</p></body></html>`;

  for (const [name, document] of [
    ["`light`", { colorScheme: "light" }],
    ["no colorScheme", {}],
  ] as const) {
    it(`renders ${name} with no theme preference and no color-scheme meta, so the page paints light`, async () => {
      expect(await (await renderShell(context(createPageShell(document)), <p>hi</p>, SLOT)).text()).toBe(LIGHT);
    });
  }
});

describe("createPageShell theme", () => {
  for (const { theme, root, scheme } of [
    { theme: "light", root: 'data-theme-preference="light"', scheme: "light" },
    { theme: "dark", root: 'data-theme-preference="dark" class="dark"', scheme: "dark" },
    { theme: "system", root: 'data-theme-preference="system"', scheme: "light dark" },
  ] as const) {
    it(`renders \`${theme}\` on <html> and declares color-scheme ${scheme} in <head>, with no script`, async () => {
      const body = await (await renderShell(context(createPageShell({ theme: () => theme })), <p>hi</p>, SLOT)).text();
      expect(body).toBe(
        `<!DOCTYPE html><html lang="en" ${root}><head>${HEAD}<meta name="color-scheme" content="${scheme}">` +
          "<title>Sign in</title></head><body><p>hi</p></body></html>",
      );
    });
  }

  it("asks the theme of each request it renders", async () => {
    const shell = createPageShell({ theme: (c) => (c.url.searchParams.get("t") === "dark" ? "dark" : "light") });
    const page = async (url: string) => {
      const c = new RequestContext(new Request(url));
      shellCtx.set(c, shell);
      return (await renderShell(c, <p>hi</p>, SLOT)).text();
    };
    const [dark, light] = [await page("http://localhost/?t=dark"), await page("http://localhost/")];
    const document = (root: string, scheme: string) =>
      `<!DOCTYPE html><html lang="en" ${root}><head>${HEAD}<meta name="color-scheme" content="${scheme}">` +
      "<title>Sign in</title></head><body><p>hi</p></body></html>";
    expect([dark, light]).toEqual([
      document('data-theme-preference="dark" class="dark"', "dark"),
      document('data-theme-preference="light"', "light"),
    ]);
  });

  it("takes the theme over colorScheme when both are given", async () => {
    const body = await (await renderShell(context(createPageShell({ colorScheme: "system", theme: () => "dark" })), <p>hi</p>, SLOT)).text();
    expect(body).toBe(
      `<!DOCTYPE html><html lang="en" data-theme-preference="dark" class="dark"><head>${HEAD}<meta name="color-scheme" content="dark">` +
        "<title>Sign in</title></head><body><p>hi</p></body></html>",
    );
  });
});

describe("createPageShell and a page's structured data", () => {
  const LD_SLOT = { ...SLOT, meta: { title: "Sign in", jsonLd: { "@type": "WebPage" } } };

  it("renders meta.jsonLd under the nonce createSecurityHeaders set, in the bare floor and a built shell alike", async () => {
    for (const shell of [undefined, createPageShell()]) {
      const app = createApp(shell === undefined ? {} : { shell });
      app.use("*", createSecurityHeaders({}));
      mapHandler(app, "GET", "/page", (c) => renderShell(c, <p>hi</p>, LD_SLOT));

      const res = await app.request("/page");
      const nonce = /'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
      expect(await res.text()).toBe(
        `<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title>` +
          `<script type="application/ld+json" nonce="${nonce}">{"@type":"WebPage"}</script></head><body><p>hi</p></body></html>`,
      );
    }
  });

  it("stamps each module script under the nonce createSecurityHeaders set, so a 'strict-dynamic' policy admits it", async () => {
    const app = createApp({ shell: createPageShell({ script: ["/a.js", "/b.js"] }) });
    app.use("*", createSecurityHeaders({}));
    mapHandler(app, "GET", "/page", (c) => renderShell(c, <p>hi</p>, SLOT));

    const res = await app.request("/page");
    const nonce = /'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
    expect(nonce).toBeString();
    expect(await res.text()).toBe(
      `<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title>` +
        `<script type="module" src="/a.js" nonce="${nonce}"></script><script type="module" src="/b.js" nonce="${nonce}"></script>` +
        "</head><body><p>hi</p></body></html>",
    );
  });

  it("renders meta.jsonLd without a nonce where none was set", async () => {
    const res = await renderShell(context(createPageShell()), <p>hi</p>, LD_SLOT);
    expect(await res.text()).toBe(
      `<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title>` +
        `<script type="application/ld+json">{"@type":"WebPage"}</script></head><body><p>hi</p></body></html>`,
    );
  });
});

describe("renderShell with a registered shell", () => {
  it("hands the shell this request, the content and the slot, and renders what it returns", async () => {
    const seen: { c: unknown; slot: unknown }[] = [];
    const shell: PageShell = (c, content, slot) => {
      seen.push({ c, slot });
      return (
        <html lang='en'>
          <body data-app>{content}</body>
        </html>
      );
    };
    const c = context(shell);
    const res = await renderShell(c, <p>hi</p>, SLOT);

    expect(seen).toEqual([{ c, slot: SLOT }]);
    expect(await res.text()).toBe('<!DOCTYPE html><html lang="en"><body data-app><p>hi</p></body></html>');
  });

  it("awaits a shell that resolves its chrome per request", async () => {
    const shell: PageShell = async (_c, content) => {
      const theme = await Promise.resolve("dark");
      return (
        <html lang='en' class={theme}>
          <body>{content}</body>
        </html>
      );
    };
    const res = await renderShell(context(shell), <p>hi</p>, SLOT);
    expect(await res.text()).toBe('<!DOCTYPE html><html lang="en" class="dark"><body><p>hi</p></body></html>');
  });

  it("lets a throwing shell reach the error boundary rather than emitting a partial document", async () => {
    const app = createApp({
      shell: () => {
        throw new Error("shell boom");
      },
      onError: () => new Response("boundary", { status: 500 }),
    });
    mapHandler(app, "GET", "/page", (c) => renderShell(c, <p>hi</p>, SLOT));

    const res = await app.request("/page");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("boundary");
  });
});

describe("createApp shell registration", () => {
  it("provisions the registered shell on every request, without the route asking for it", async () => {
    const app = createApp({
      shell: (_c, content, slot) => (
        <html lang='en'>
          <body data-page={slot.page}>{content}</body>
        </html>
      ),
    });
    mapHandler(app, "GET", "/page", (c) => renderShell(c, <p>hi</p>, SLOT));

    const body = await (await app.request("/page")).text();
    expect(body).toBe('<!DOCTYPE html><html lang="en"><body data-page="signin"><p>hi</p></body></html>');
  });

  it("renders the bare document when the app registered no shell at all", async () => {
    const app = createApp({});
    mapHandler(app, "GET", "/page", (c) => renderShell(c, <p>hi</p>, SLOT));

    const body = await (await app.request("/page")).text();
    expect(body).toBe(`<!DOCTYPE html><html lang="en"><head>${HEAD}<title>Sign in</title></head><body><p>hi</p></body></html>`);
  });

  it("takes the shell `setShell` registered last, so one app has one shell", async () => {
    const app = createApp({ shell: (_c, content) => <html lang='en'>{content}</html> });
    app.setShell((_c, content) => (
      <html lang='cy'>
        <body data-second>{content}</body>
      </html>
    ));
    mapHandler(app, "GET", "/page", (c) => renderShell(c, <p>hi</p>, SLOT));

    const body = await (await app.request("/page")).text();
    expect(body).toBe('<!DOCTYPE html><html lang="cy"><body data-second><p>hi</p></body></html>');
  });
});
