---
title: HTTP Responses, Headers and Paths
description: "Response builders that fix their own content type, typed header-value builders, a redirect-target guard and a path joiner."
audience: consumer
---

# `@y-core/forge/http`

Every handler in a server-rendered app ends the same way: a `Response` with the right content type and the right headers. This namespace builds
them: body builders that fix the content type so you cannot get it wrong, typed header values, and the guard that keeps a redirect on your own
origin.

```ts
import { createRedirectResponse, createFragmentResponse, createHtmlResponse, createJsonResponse } from "@y-core/forge/http";
```

---

## Getting started

The body builders cover almost every handler. Each fixes its own `content-type` and **throws** if you pass one in `headers`, in any casing.

```ts
import { createFragmentResponse, createHtmlResponse, createJsonResponse, createPdfResponse } from "@y-core/forge/http";

const bytes = new Uint8Array(); // a rendered document

createHtmlResponse("<html>…</html>"); // full page; a leading <!DOCTYPE html> is ensured
createFragmentResponse("<div>saved</div>", 200); // HTMX partial; no DOCTYPE, because it is swapped into a live document
createJsonResponse({ id: 7 }, 201); // JSON.stringify + application/json; charset=utf-8
createPdfResponse(bytes); // rendered bytes + application/pdf
```

The second argument is the status (`200` by default). The third argument is extra headers.

**`createPdfResponse` takes bytes and nothing more.** The bytes can come from [`@y-core/forge/render/pdf`][pdf-readme] or from a byte array you
built yourself. This namespace sees them only as a `BufferSource` ([`NAMESPACES.md`][n-5j] §5j). A download filename is a header, not an option
of its own: build it with `ContentDisposition` ([Setting a header][header-section]) and pass it through `headers`.

```ts
import { ContentDisposition, createPdfResponse } from "@y-core/forge/http";

function download(bytes: Uint8Array<ArrayBuffer>) {
  return createPdfResponse(bytes, 200, { "content-disposition": new ContentDisposition({ type: "attachment", filename: "declaration.pdf" }).toString() });
}
```

**If you render JSX, use `renderPage` from [`@y-core/forge/render/jsx`][jsx-readme] instead.** It calls `createHtmlResponse` for you. Use
`createHtmlResponse` when you already hold a markup string. Build that string with [`@y-core/forge/html`][html-readme] so that every value in it is
escaped. For a fragment, `renderToString` returns `SafeHtml`, and `createFragmentResponse` takes it directly.

```tsx
import { createFragmentResponse } from "@y-core/forge/http";
import { renderToString } from "@y-core/forge/render/jsx";

const response = createFragmentResponse(await renderToString(<p>Saved</p>));
```

---

## Redirecting after a side effect

`createRedirectResponse` takes a location and either a status number or a whole `ResponseInit`:

```ts
import { createRedirectResponse } from "@y-core/forge/http";

createRedirectResponse("/dashboard", 303); // after a successful form POST
createRedirectResponse(new URL("https://example.com/next")); // a URL is stringified; 302 by default
createRedirectResponse("/dashboard", { status: 303, headers: { "cache-control": "no-store" } });
```

If you need headers, use the `ResponseInit` form. There is no third argument, and the number form is a shorthand for the status alone. The body is
always `null`. A `Location` header that you supply yourself is kept, not overwritten.

---

## Returning a visitor to their previous page

A `?next=` value, a hidden form field or a stored return target is attacker-controlled. If you redirect to it unchecked, your own redirect becomes
an open redirect. `sanitizeRedirectPath` reduces the value to a same-origin path, or returns your fallback.

```ts
import { createRedirectResponse, sanitizeRedirectPath } from "@y-core/forge/http";

function returnTo(url: URL) {
  const next = sanitizeRedirectPath(url.searchParams.get("next"), "/dashboard");
  return createRedirectResponse(next, 303);
}
```

| Candidate | Result |
| --- | --- |
| `/dashboard?tab=1#top` | `/dashboard?tab=1#top` |
| `/foo/../bar` | `/bar` — resolved and normalized |
| `//evil.example`, `/\evil.example` | the fallback — a browser reads both as a host |
| `/..//evil.example/x` | the fallback — normalization can open an authority the raw string did not have |
| `https://evil.example/x`, `javascript:alert(1)` | the fallback |
| `#top`, `?`, `""`, `null` | the fallback |

The fallback is returned verbatim and never checked. Make it a literal in your source, not a second untrusted value.

---

## Setting a header other than `content-type`

The header classes build a header **value** from a typed object instead of a hand-written string. `CacheControl`, `ContentDisposition` and
`Vary` are three of them; the barrel exports the rest. Construct one with `new`, then stringify it:

```ts
import { CacheControl, createFragmentResponse } from "@y-core/forge/http";

function cached(body: string) {
  return createFragmentResponse(body, 200, { "cache-control": new CacheControl({ maxAge: 3600, public: true }).toString() });
}
```

A header class produces a value, not a `Headers` object. The result goes wherever a header string goes: a builder's `headers` argument, a
`ResponseInit` or `headers.set(…)`. Each class also has a static `from(value)` that parses an existing header value back into an instance. Use it
to read a header off an inbound request and change a single field.

**The body builders each pin their own `content-type`.** If you need to set `content-type` explicitly, use a raw `Response`. For application
cookies, prefer `createUnsignedCookie` ([below][cookie-section]) or `createSignedCookie` from [`@y-core/forge/session`][session-readme]. They
handle encoding, signing and parsing. `SetCookie` is the low-level builder underneath them.

---

## Storing a non-sensitive cookie

`createUnsignedCookie` gives a cookie a `parse`/`serialize` pair, base64 on the wire and no authentication. Use it for a theme or a locale.
A client can rewrite its value at will. `createSignedCookie` in [`@y-core/forge/session`][session-readme] authenticates a value that the server
trusts.

```ts
import { createUnsignedCookie } from "@y-core/forge/http";

const themeCookie = createUnsignedCookie("theme", { maxAge: 60 * 60 * 24 * 365 });

async function readTheme(request: Request) {
  return themeCookie.parse(request.headers.get("cookie")); // string | null
}

const header = await themeCookie.serialize("dark");
```

`parse` never throws on malformed input: a missing header, an absent name, malformed base64 and malformed UTF-8 all answer `null`. `serialize`
throws on a lone surrogate, because UTF-8 cannot represent it and it would not survive a round trip. `serialize` also throws when the `Set-Cookie`
header is larger than a browser stores, because the browser would discard it.

**`COOKIE_ATTRIBUTES_DEFAULT` is the shape every framework-set cookie takes**, and the constant holds its attributes. The signed
cookie, the flash cookie and the `createD1Sessions` bookmark cookie all use it. An unsigned cookie takes its `Path` and `SameSite` and leaves
`HttpOnly` and `Secure` off, so a theme stays readable from script. A `__Host-` or `__Secure-` name is `Secure` regardless. A `__Host-` name with a
`domain`, or with a `path` other than `/`, throws ([`SECURITY_HARDENING.md`][sh-9a] §9a).

---

## Composing a URL path

`joinPath` joins a base and any number of segments into one path. It collapses the duplicate slashes that come from concatenating configured values
and trims a trailing slash. A leading slash survives if the base had one.

```ts
import { joinPath } from "@y-core/forge/http";

joinPath("/showcase/"); // "/showcase"
joinPath("/showcase/ui/api", "preview"); // "/showcase/ui/api/preview"
joinPath("showcase", "ui", "preview"); // "showcase/ui/preview"
```

---

## Refusing a non-upgrade socket request

A socket route serves only a request that asks to switch protocols. `isWebSocketUpgrade` looks for the `websocket` token in the `Upgrade`
header, in any casing and anywhere in a list. The route can then answer `426` to a plain `GET` before it hands anything to a Durable Object:

```ts
import { isWebSocketUpgrade } from "@y-core/forge/http";

function connect(request: Request, room: DurableObjectNamespace) {
  if (!isWebSocketUpgrade(request)) {
    return new Response("Upgrade Required", { status: 426, headers: { upgrade: "websocket" } });
  }
  return room.get(room.idFromName("lobby")).fetch(request); // the 101 and its socket pass back through forge's middleware intact
}
```

The check reads the request's shape and nothing else. The origin guard in [`@y-core/forge/security`][security-readme] decides whether a foreign
page may open the socket. That guard already holds an upgrade to the same rule as a mutation.

---

## Gotchas

**`sanitizeRedirectPath` strips spaces and control characters anywhere in the candidate, not only at the ends.** `/a b` comes back as `/ab`. If a
path contains a space, percent-encode it before you pass it in.

**`sanitizeRedirectPath` knows no origin.** It refuses an absolute URL even when the URL names your own host. Pass it the path, not the URL.

---

## See also

- [`docs/FORGE_ERRORS.md`][fe] — where a fragment's status goes, and the `createHtmlResponse` render path
- [`docs/NAMESPACES.md`][n-5d] §5d — why every HTTP output concern lands here rather than in `@remix-run/headers`, and escaping does not
- [`src/html/README.md`][html-readme] — the escaping primitives and the `SafeHtml` type the body builders take
- [`src/render/htmx/README.md`][htmx-readme] — the status banners and `HX-*` directives a fragment response carries
- [`src/render/jsx/README.md`][jsx-readme] — `renderPage` and `renderToString`, the usual producers of the bodies these builders send
- [`src/session/README.md`][session-readme] — signed cookies, preferred over the raw `SetCookie` builder for a value that the server trusts

[cookie-section]: #storing-a-non-sensitive-cookie
[fe]: ../../docs/FORGE_ERRORS.md
[header-section]: #setting-a-header-other-than-content-type
[html-readme]: ../html/README.md
[htmx-readme]: ../render/htmx/README.md
[jsx-readme]: ../render/jsx/README.md
[n-5d]: ../../docs/NAMESPACES.md#5d-http--responses-headers-and-paths
[n-5j]: ../../docs/NAMESPACES.md#5j-render--one-namespace-per-renderer
[pdf-readme]: ../render/pdf/README.md
[security-readme]: ../security/README.md
[session-readme]: ../session/README.md
[sh-9a]: ../../docs/SECURITY_HARDENING.md#9a-the-session-cookies-attributes-are-fixed
