import type { SafeHtml } from "../html/html";

const DOCTYPE = "<!DOCTYPE html>";

function withDoctype(body: string): string {
  return /^\s*<!doctype html/i.test(body) ? body : DOCTYPE + body;
}

function withFixedContentType(
  operation: string,
  kind: string,
  contentType: string,
  headers: Record<string, string> | undefined,
): Record<string, string> {
  if (headers && Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
    throw new Error(`${operation}: content-type is fixed for ${kind} responses — remove it from headers`);
  }
  return { ...headers, "content-type": contentType };
}

/** Constructs a redirect `Response` for a location, with an optional status or `ResponseInit`. @public */
export function createRedirectResponse(location: string | URL, init?: ResponseInit | number): Response {
  let status = 302;
  if (typeof init === "number") {
    status = init;
    init = undefined;
  }
  const headers = new Headers(init?.headers);
  if (!headers.has("Location")) {
    headers.set("Location", typeof location === "string" ? location : location.toString());
  }
  return new Response(null, { status, ...init, headers });
}

/** Constructs a full-page HTML `Response` with a leading `<!DOCTYPE html>`; throws on a caller-supplied `content-type`. @public */
export function createHtmlResponse(body: string | SafeHtml, status = 200, headers?: Record<string, string>): Response {
  return new Response(withDoctype(String(body)), {
    status,
    headers: withFixedContentType("createHtmlResponse", "HTML", "text/html; charset=utf-8", headers),
  });
}

/** Constructs a JSON `Response`; throws on a caller-supplied `content-type`. @public */
export function createJsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withFixedContentType("createJsonResponse", "JSON", "application/json; charset=utf-8", headers),
  });
}

/** Constructs an RFC 9457 `application/problem+json` `Response` of `type` `about:blank` carrying only its title and status. @internal */
export function problemResponse(status: number, title: string): Response {
  return new Response(JSON.stringify({ type: "about:blank", title, status }), {
    status,
    headers: { "content-type": "application/problem+json; charset=utf-8" },
  });
}

/** Constructs a PDF `Response` from rendered bytes; throws on a caller-supplied `content-type`. @public */
export function createPdfResponse(body: BufferSource, status = 200, headers?: Record<string, string>): Response {
  return new Response(body, { status, headers: withFixedContentType("createPdfResponse", "PDF", "application/pdf", headers) });
}

/** Constructs an HTML fragment `Response` with no DOCTYPE; throws on a caller-supplied `content-type`. @public */
export function createFragmentResponse(body: string | SafeHtml, status = 200, headers?: Record<string, string>): Response {
  return new Response(String(body), {
    status,
    headers: withFixedContentType("createFragmentResponse", "HTML", "text/html; charset=utf-8", headers),
  });
}
