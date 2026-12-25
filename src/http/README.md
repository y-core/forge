---
title: HTTP Responses, Headers and Paths
description: "Response builders that fix their own content type, typed header-value builders, a capped body reader, a redirect-target guard and a path joiner."
audience: consumer
---

# `@y-core/forge/http`

Build a handler's `Response` with the right content type and typed headers. Read a request body under a size cap, keep a redirect on your own
origin, and join URL paths.

```ts
import { createRedirectResponse, createFragmentResponse, createHtmlResponse, createJsonResponse } from "@y-core/forge/http";
```

## Getting started

Each body builder sets its own `content-type`, so pass none in `headers`:

```ts
import { createFragmentResponse, createHtmlResponse, createJsonResponse, createPdfResponse } from "@y-core/forge/http";

createHtmlResponse("<html>…</html>"); // a full page; a leading <!DOCTYPE html> is ensured
createFragmentResponse("<div>saved</div>", 200); // an htmx partial, with no DOCTYPE
createJsonResponse({ id: 7 }, 201);
createPdfResponse(new Uint8Array()); // rendered bytes, for example from render/pdf
```

If you render JSX, `renderPage` from [`@y-core/forge/render/jsx`][jsx-readme] calls `createHtmlResponse` for you, and `createFragmentResponse`
takes the `SafeHtml` that `renderToString` returns. Build a hand-written markup string with [`@y-core/forge/html`][html-readme].

## Redirecting after a side effect

`createRedirectResponse` takes a location and a status or a whole `ResponseInit`, and keeps a `Location` header you supply:

```ts
import { createRedirectResponse } from "@y-core/forge/http";

createRedirectResponse("/dashboard", 303); // after a successful form POST
createRedirectResponse(new URL("https://example.com/next")); // 302 by default
createRedirectResponse("/dashboard", { status: 303, headers: { "cache-control": "no-store" } });
```

## Returning a visitor to their previous page

`sanitizeRedirectPath` reduces an attacker-controlled `?next=` value to a same-origin path, or returns your fallback:

```ts
import { createRedirectResponse, sanitizeRedirectPath } from "@y-core/forge/http";

function returnTo(url: URL) {
  return createRedirectResponse(sanitizeRedirectPath(url.searchParams.get("next"), "/dashboard"), 303);
}
```

Write the fallback as a literal, because it is returned unchecked.

## Setting a header other than `content-type`

A header class builds a header value from a typed object, and its static `from(value)` parses one back:

```ts
import { CacheControl, ContentDisposition, createPdfResponse } from "@y-core/forge/http";

function download(bytes: Uint8Array<ArrayBuffer>) {
  return createPdfResponse(bytes, 200, {
    "cache-control": new CacheControl({ maxAge: 3600, public: true }).toString(),
    "content-disposition": new ContentDisposition({ type: "attachment", filename: "declaration.pdf" }).toString(),
  });
}
```

To set `content-type` yourself, build a raw `Response`.

## Storing a non-sensitive cookie

`createUnsignedCookie` stores a value a client may rewrite, such as a theme. For a value the server trusts, use `createSignedCookie` from
[`@y-core/forge/session`][session-readme].

```ts
import { createUnsignedCookie } from "@y-core/forge/http";

const themeCookie = createUnsignedCookie("theme", { maxAge: 60 * 60 * 24 * 365 });

const theme = await themeCookie.parse(request.headers.get("cookie")); // string | null, never a throw
const header = await themeCookie.serialize("dark");
```

## Reading a JSON body under a size cap

`readRequestBody` answers the body's bytes, or why it has none:

```ts
import { createJsonResponse, readRequestBody } from "@y-core/forge/http";

async function importTasks(request: Request) {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return createJsonResponse({ error: "Send application/json." }, 415);
  const body = await readRequestBody(request, { maxBytes: 128 * 1024 });
  if (!body.ok) return new Response(null, { status: body.error.status }); // 413 over the cap, 499 when the client left
  try {
    return createJsonResponse({ received: JSON.parse(new TextDecoder().decode(body.data)) });
  } catch {
    return createJsonResponse({ error: "Send valid JSON." }, 400);
  }
}
```

Keep the content-type check: a form on another site can post JSON-shaped `text/plain` without a preflight.

## Composing a URL path

`joinPath` joins a base and segments:

```ts
import { joinPath } from "@y-core/forge/http";

joinPath("/showcase/", "ui", "preview"); // "/showcase/ui/preview"
```

## Refusing a non-upgrade socket request

`isWebSocketUpgrade` tells a socket route whether the request asks to switch protocols:

```ts
import { isWebSocketUpgrade } from "@y-core/forge/http";

function connect(request: Request, room: DurableObjectNamespace) {
  if (!isWebSocketUpgrade(request)) return new Response("Upgrade Required", { status: 426, headers: { upgrade: "websocket" } });
  return room.get(room.idFromName("lobby")).fetch(request);
}
```

Whether a foreign page may open the socket is the origin guard's in [`@y-core/forge/security`][security-readme].

## Gotchas

- A body is readable once, and a CSRF policy reads it as a form when the request has no `X-CSRF-Token` header. Send the token in that header, and
  use the policy's `exclude` only for a path that proves itself another way.
- If a candidate path contains a space, `sanitizeRedirectPath` strips it. Percent-encode the path first.
- If you pass `sanitizeRedirectPath` an absolute URL, it returns the fallback, even for your own host. Pass the path.
- If an unsigned cookie's name starts with `__Host-`, it takes no `domain` and only the `/` path.

## See also

- [`src/render/htmx/README.md`][htmx-readme] — the status banners and `HX-*` directives a fragment response carries
- [`src/session/README.md`][session-readme] — signed cookies

[html-readme]: ../html/README.md
[htmx-readme]: ../render/htmx/README.md
[jsx-readme]: ../render/jsx/README.md
[security-readme]: ../security/README.md
[session-readme]: ../session/README.md
