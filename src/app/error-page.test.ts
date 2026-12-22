import { describe, expect, it } from "bun:test";

import { createConfig, createEnvRef } from "../config/config";
import { requestIdCtx } from "../security/request-id";
import { createTestContext } from "../testing/context";
import { mapHandler } from "../testing/route";
import { v } from "../validation/validation";
import { createApp } from "./app";
import { createErrorPage, createErrorPageWith, fallbackErrorDocument } from "./error-page";
import { discloseThrownMessage } from "./error-page.dev";
import type { ErrorPageOptions } from "./types";

const ERROR_CLASSES =
  "relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]";

const FIXED_MESSAGE = "An unexpected error occurred.";

interface ExpectedPage {
  title?: string;
  link?: string;
  announce?: string;
  reference?: string;
  home?: string;
}

function errorDocument({ title = "Something went wrong", link = "", announce = FIXED_MESSAGE, reference = "", home = "" }: ExpectedPage): string {
  return [
    `<!DOCTYPE html><html lang="en">`,
    `      <head>`,
    `        <meta charset="UTF-8" />`,
    `        <meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
    `        <title>${title}</title>`,
    `        ${link}`,
    `      </head>`,
    `      <body>`,
    `        <main class="error-page mx-auto max-w-xl p-8">`,
    `          <h1 class="mb-4 text-xl font-semibold">${title}</h1>`,
    `          <div class="${ERROR_CLASSES}" data-announce-failure="${announce}"><p>${announce}</p></div> ${reference}`,
    `          ${home}`,
    `        </main>`,
    `      </body>`,
    `    </html>`,
  ].join("\n");
}

const at = (url = "http://test/") => createTestContext(new Request(url));

describe("createErrorPage — debug gate", () => {
  it("hides the real error message by default, in a build not armed for development", async () => {
    const res = createErrorPage()(new Error("secret db string"), at());
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(errorDocument({}));
  });

  it("shows the real error message under a relaxation that discloses it", async () => {
    const body = await createErrorPageWith({}, discloseThrownMessage)(new Error("database timeout"), at()).text();
    expect(body).toBe(errorDocument({ announce: "database timeout" }));
  });

  it("HTML-escapes the disclosed error message", async () => {
    const body = await createErrorPageWith({}, discloseThrownMessage)(new Error("<script>alert(1)</script>"), at()).text();
    expect(body).toBe(errorDocument({ announce: "&lt;script&gt;alert(1)&lt;/script&gt;" }));
  });

  it("ignores a disclosure smuggled in as an option, a development build being the only path", async () => {
    const page = createErrorPage({ dev: discloseThrownMessage } as ErrorPageOptions);
    expect(await page(new Error("smuggled detail"), at()).text()).toBe(errorDocument({}));
  });
});

describe("createErrorPage — page structure", () => {
  it("returns a full HTML document with 500 status and text/html content-type", async () => {
    const res = createErrorPage()(new Error("x"), at());
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe(errorDocument({}));
  });

  it("renders a custom title, stylesheet link, and home link", async () => {
    const page = createErrorPage({ title: "Oops", stylesheetHref: "/assets/css/main.css", homeHref: "/" });
    expect(await page(new Error("x"), at()).text()).toBe(
      errorDocument({
        title: "Oops",
        link: '<link rel="stylesheet" href="/assets/css/main.css" />',
        home: '<p class="mt-4"><a href="/">Back to safety</a></p>',
      }),
    );
  });

  it("collapses a javascript: home or stylesheet href, since the `html` tag leaves `sanitizeUrl` to its caller", async () => {
    const page = createErrorPage({ stylesheetHref: "javascript:alert(1)", homeHref: "javascript:alert(1)" });
    expect(await page(new Error("x"), at()).text()).toBe(
      errorDocument({ link: '<link rel="stylesheet" href="#" />', home: '<p class="mt-4"><a href="#">Back to safety</a></p>' }),
    );
  });

  it("resolves a per-request stylesheet href and survives a throwing resolver", async () => {
    const dynamic = createErrorPage<{ CSS: string }>({ stylesheetHref: (c) => c.env.CSS });
    const res = dynamic(new Error("x"), createTestContext(new Request("http://test/"), { env: { CSS: "/hashed/app.css" } }));
    expect(await res.text()).toBe(errorDocument({ link: '<link rel="stylesheet" href="/hashed/app.css" />' }));

    const broken = createErrorPage({
      stylesheetHref: () => {
        throw new Error("asset manifest missing");
      },
    });
    const fallback = broken(new Error("x"), at());
    expect(fallback.status).toBe(500);
    expect(await fallback.text()).toBe(errorDocument({}));
  });
});

describe("createErrorPage — the request id", () => {
  it("renders no reference when createRequestIdMiddleware never ran", async () => {
    expect(await createErrorPage()(new Error("x"), at()).text()).toBe(errorDocument({}));
  });

  it("quotes the id the middleware assigned", async () => {
    const c = at();
    requestIdCtx.set(c, "req-42");
    expect(await createErrorPage()(new Error("x"), c).text()).toBe(errorDocument({ reference: '<p class="mt-4 text-sm">Reference: req-42</p>' }));
  });

  it("escapes the id it renders", async () => {
    const c = at();
    requestIdCtx.set(c, "<script>alert(1)</script>");
    expect(await createErrorPage()(new Error("x"), c).text()).toBe(
      errorDocument({ reference: '<p class="mt-4 text-sm">Reference: &lt;script&gt;alert(1)&lt;/script&gt;</p>' }),
    );
  });
});

describe("createErrorPage — integration via createApp onError", () => {
  it("serves the styled page when a route throws", async () => {
    const app = createApp({ onError: createErrorPage({ title: "App Error" }) });
    mapHandler(app, "GET", "/boom", () => {
      throw new Error("kaboom");
    });
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(errorDocument({ title: "App Error" }));
  });

  it("carries the baseline headers on a throw outside the middleware chain", async () => {
    const config = createConfig({ x: createEnvRef("X") }, v.object({ x: v.string() }));
    const res = await createApp({ config, onError: createErrorPage() }).request("/");
    expect(res.status).toBe(500);
    expect([res.headers.get("x-content-type-options"), res.headers.get("content-security-policy"), res.headers.get("referrer-policy")]).toEqual([
      "nosniff",
      "default-src 'none'; style-src 'self'",
      "no-referrer",
    ]);
  });

  it("lets the page load its same-origin stylesheet on a throw outside the middleware chain", async () => {
    const config = createConfig({ x: createEnvRef("X") }, v.object({ x: v.string() }));
    const res = await createApp({ config, onError: createErrorPage({ stylesheetHref: "/assets/css/main.css" }) }).request("/");
    expect(await res.text()).toBe(errorDocument({ link: '<link rel="stylesheet" href="/assets/css/main.css" />' }));
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'self'");
  });

  it("keeps a baseline header the onError page set itself", async () => {
    const config = createConfig({ x: createEnvRef("X") }, v.object({ x: v.string() }));
    const onError = () => new Response("down", { status: 500, headers: { "content-security-policy": "style-src 'self'" } });
    const res = await createApp({ config, onError }).request("/");
    expect([res.headers.get("content-security-policy"), res.headers.get("x-content-type-options")]).toEqual(["style-src 'self'", "nosniff"]);
  });
});

describe("fallbackErrorDocument", () => {
  const FIXED = "<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><p>An unexpected error occurred.</p></body></html>";

  it("renders the fixed message when the disclosure gives nothing", () => {
    expect(fallbackErrorDocument(new Error("secret db string"), undefined, () => undefined)).toBe(FIXED);
  });

  it("renders the disclosed message, HTML-escaped, under a relaxation that discloses it", () => {
    expect(fallbackErrorDocument(new Error("<b>kaboom</b> & 'co'"), undefined, discloseThrownMessage)).toBe(
      "<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><p>&lt;b&gt;kaboom&lt;/b&gt; &amp; &#39;co&#39;</p></body></html>",
    );
  });

  it("quotes the request id it is given, HTML-escaped", () => {
    expect(fallbackErrorDocument(new Error("x"), "<id>", () => undefined)).toBe(
      "<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><p>An unexpected error occurred.</p><p>Reference: &lt;id&gt;</p></body></html>",
    );
  });
});
