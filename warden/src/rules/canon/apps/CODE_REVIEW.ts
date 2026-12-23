import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "apps-code-review-raw-env",
    statement:
      "Code shall read a secret or a scalar setting through the validated config, not as a raw `c.env` property outside `src/app/config.ts`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\benv\??\.[A-Z]|\}\s*=\s*(?:[\w$]+\.)*env\b|\benv\[["']`,
        paths: ["src/"],
        exclude: ["src/app/config.ts"],
        level: "warn",
        triage:
          "A binding object — a KV namespace, a database, a rate limiter — is correct and expected; a secret or a scalar setting bypasses schema validation and is a defect (APP_ARCHITECTURE.md §3a).",
        examples: {
          hits: [
            ["src/controllers/a.ts", "const key = c.env.API_KEY;"],
            ["src/controllers/a.ts", "const { API_KEY } = c.env;"],
            ["src/controllers/a.ts", "const key = ctx.env.API_KEY;"],
            ["src/services/a.ts", "const key = env.API_KEY;"],
            ["src/services/a.ts", 'const key = c.env["API_KEY"];'],
          ],
          passes: [["src/controllers/a.ts", "const config = appConfig.get(c.env);"]],
        },
      },
    ],
  },
  {
    id: "apps-code-review-controller-fetch",
    statement: "A controller shall not construct an outbound call, because a service owns every external request.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\bfetch\(`,
        paths: ["src/controllers/"],
        level: "warn",
        triage:
          "Forwarding an incoming `Request` unchanged, or calling a library helper named `fetch`, is fine; constructing an outbound call to an external API is a layer violation (APP_ARCHITECTURE.md §2c).",
      },
    ],
  },
  {
    id: "apps-code-review-facade-breach",
    statement:
      "Code shall not import a package the shared library wraps, in source or in a test, because a test that does bypasses the facade as production code would.",
    detectors: [{ kind: "lint", key: "eslint/no-restricted-imports" }],
  },
  {
    id: "apps-code-review-client-import",
    statement: "Code shall not import a browser-only module into a Worker-reachable file, which is any file outside `src/client/`.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\b(?:from|import)\s*\(?\s*["'][^"']*/client(?:/|["'])`,
        paths: ["src/"],
        exclude: ["src/client/**"],
        level: "warn",
        triage:
          "A hit in a view or a controller typechecks and fails on the first real request (BOUNDARIES.md §1b); a type-only import, or a path whose last segment merely is `client` but is no browser module, is fine.",
        examples: {
          hits: [
            ["src/views/a.tsx", 'import { menu } from "../client/menu";'],
            ["src/views/a.tsx", 'import "../client/menu";'],
            ["src/views/a.tsx", 'const menu = await import("../client/menu");'],
          ],
          passes: [["src/views/a.tsx", 'import { Menu } from "./menu";']],
        },
      },
    ],
  },
  {
    id: "apps-code-review-script-nonce",
    statement: "Every `<script>` a view emits shall carry the request's nonce, a `src` script included.",
    detectors: [
      {
        kind: "rg",
        pattern: "<script(?![^>]*nonce)",
        paths: ["src/views/"],
        pcre: true,
        level: "warn",
        triage:
          "A `<script src=…>` with no inline body still needs the nonce under a strict policy, so it is a true positive; a `<script>` inside a string that is documentation, not markup, is not.",
      },
    ],
  },
  {
    id: "apps-code-review-substring-markup",
    statement: "A test shall not assert on rendered markup with a substring match.",
    detectors: [
      { kind: "lint", key: "forge/exact-markup-assertion" },
      {
        kind: "rg",
        pattern: String.raw`toContain\(|toMatch\(|\.includes\(`,
        paths: ["."],
        include: ["*.test.ts*"],
        level: "warn",
        triage:
          "Legitimate on non-markup strings — an error message, a log line — and on an array or a `Set`, where they test membership; a hit asserting on rendered markup is a defect (TESTING.md §3a).",
      },
    ],
  },
  {
    id: "apps-code-review-host-header-url",
    statement:
      "Code shall not build an absolute URL from the `Host` header or an `X-Forwarded-` one, because that lets the client choose the origin.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`headers\.get\(['"](?:host|forwarded|x-forwarded-[a-z]+)['"]\)`,
        paths: ["src/"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A hit that only logs the value, or compares it against configured values, is fine; one whose value reaches a redirect, an emailed link or a callback address trusts a header without a decision to (BOUNDARIES.md §3c).",
        examples: {
          hits: [
            ["src/app/log.ts", 'const host = request.headers.get("host");'],
            ["src/app/log.ts", 'const proxy = request.headers.get("Forwarded");'],
          ],
          passes: [["src/app/log.ts", 'const agent = request.headers.get("user-agent");']],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`^(?=.*(?:[Rr]edirect(?:Response)?\(|\bLocation['"]?\s*[,:])).*headers\.get\(['"](?:host|forwarded|x-forwarded-[a-z]+)['"]\)`,
        paths: ["src/"],
        pcre: true,
        ignoreCase: true,
        level: "fail",
        examples: {
          hits: [
            ["src/app/upgrade.ts", 'return redirect(`https://${c.request.headers.get("forwarded")}`);'],
            ["src/controllers/contact.ts", '? Response.redirect(`https://${c.request.headers.get("host")}/contact`, 301)'],
            ["src/app/upgrade.ts", 'headers.set("Location", `https://${request.headers.get("X-Forwarded-Host")}${url.pathname}`);'],
          ],
          passes: [
            ["src/app/log.ts", 'logger.info("request", { host: c.request.headers.get("host") });'],
            ["src/app/upgrade.ts", "return Response.redirect(`${config.origin}${url.pathname}`, 301);"],
          ],
        },
      },
    ],
  },
  {
    id: "apps-code-review-open-redirect",
    statement: "A redirect target read from the query shall reach a redirect only through the library's check, not a local one.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`searchParams\.get\(['"](?:next|return|return_?(?:to|url|path)|redirect|redirect_?(?:to|url|uri)|callback|callback_?(?:url|uri)|continue|dest|destination|goto|url)['"]\)`,
        paths: ["src/"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A hit that never reaches a redirect is fine; one passed to a redirect is an open redirect unless the library's check runs first (FORGE_CONSUMPTION.md §3d).",
        examples: {
          hits: [
            ["src/controllers/login.ts", 'const target = url.searchParams.get("return_to");'],
            ["src/controllers/login.ts", 'const target = url.searchParams.get("returnUrl");'],
            ["src/controllers/login.ts", 'const target = url.searchParams.get("callbackUrl");'],
          ],
          passes: [["src/controllers/search.ts", 'const query = url.searchParams.get("q");']],
        },
      },
      {
        kind: "rg",
        pattern: String.raw`^(?!.*sanitizeRedirectPath\()(?:(?=.*(?:[Rr]edirect(?:Response)?\(|\bLocation['"]?\s*[,:])).*searchParams\.get\(['"](?:next|return|return_?(?:[tT]o|[uU]rl|[pP]ath)|redirect|redirect_?(?:[tT]o|[uU]r[li])|callback|callback_?(?:[uU]r[li])|continue|dest|destination|goto|url)['"]\)|.*(?:[Rr]edirect(?:Response)?\(|\bLocation['"]?\s*[,:])\s*(?:new URL\([^()]*\)\.|[\w$.]+\.)?searchParams\.get\([^()]*\)(?!\s*[!=]==?))`,
        paths: ["src/"],
        pcre: true,
        level: "fail",
        examples: {
          hits: [
            [
              "src/controllers/contact.ts",
              'handle: async (_data, c) => Response.redirect(new URL(c.request.url).searchParams.get("next") ?? "/", 303),',
            ],
            [
              "src/controllers/login.ts",
              'return new Response(null, { status: 303, headers: { Location: url.searchParams.get("returnTo") ?? "/" } });',
            ],
            ["src/controllers/login.ts", 'return createRedirectResponse(url.searchParams.get("return_to") ?? "/", 303);'],
            ["src/controllers/login.ts", 'return createRedirectResponse(url.searchParams.get("callbackUrl") ?? "/", 303);'],
            ["src/controllers/login.ts", 'return Response.redirect(url.searchParams.get("after") ?? "/", 303);'],
          ],
          passes: [
            ["src/controllers/login.ts", 'return createRedirectResponse(sanitizeRedirectPath(url.searchParams.get("next"), "/dashboard"), 303);'],
            ["src/controllers/login.ts", 'const next = sanitizeRedirectPath(url.searchParams.get("next"), "/dashboard");'],
            [
              "src/controllers/search.ts",
              'return createRedirectResponse(`/search?q=${encodeURIComponent(url.searchParams.get("q") ?? "")}`, 303);',
            ],
            ["src/controllers/posts.ts", 'if (url.searchParams.get("draft") === "1") return createRedirectResponse("/drafts", 303);'],
          ],
        },
      },
    ],
  },
  {
    id: "apps-code-review-method-override",
    statement: "An application shall not route a request by a method-override field or header.",
    detectors: [
      {
        kind: "rg",
        pattern: "_method|x-http-method-override",
        paths: ["src/"],
        ignoreCase: true,
        level: "warn",
        triage:
          "A hit in a test asserting the override is refused is fine; one that reads the value to change how a request is routed is the defect (BOUNDARIES.md §2e).",
      },
    ],
  },
]);
