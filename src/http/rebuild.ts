// workerd's `Response` carries the accepted socket of a 101; the ambient lib types do not declare it.
type UpgradeResponse = Response & { readonly webSocket?: unknown };

// workerd takes `encodeBody` in the init and never shows it on the `Response`. A middleware's own `new Response(res.body)` keeps the body stream, and `clone()` keeps the response but replaces its stream, so both are marked.
// warden-allow code-rules-module-state — keyed weakly by the response and body it marks, which never outlive their request
const encodedBodies = new WeakSet<Response | ReadableStream>();

/** Marks `response` as holding bytes already in its `Content-Encoding`, so a rebuild does not have workerd encode them again. @internal */
export function markEncodedBody(response: Response): Response {
  encodedBodies.add(response);
  if (response.body !== null) encodedBodies.add(response.body);
  return response;
}

/** Copies `response` under new `headers`, keeping a 101's `webSocket` and a body marked as already encoded. @internal */
export function rebuildResponse(response: Response, headers: Headers): Response {
  const encoded = encodedBodies.has(response) || encodedBodies.has(response.body as ReadableStream);
  const init: ResponseInit & { webSocket: unknown; encodeBody?: "manual" } = {
    status: response.status,
    statusText: response.statusText,
    headers,
    webSocket: (response as UpgradeResponse).webSocket ?? null,
    ...(encoded ? { encodeBody: "manual" } : {}),
  };
  const rebuilt = new Response(response.body, init);
  return encoded ? markEncodedBody(rebuilt) : rebuilt;
}
