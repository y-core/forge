// Baseline hardening: a response built where the consumer's security middleware cannot reach it —
// an out-of-chain throw, or a no-match — carries these and nothing else.
/** @internal */
export const BASELINE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'",
  "referrer-policy": "no-referrer",
} as const;

/** A plain-text answer carrying {@link BASELINE_HEADERS}, with `extra` set last. @internal */
export function hardenedText(body: string, status: number, extra?: Record<string, string>): Response {
  return new Response(body, { status, headers: { ...BASELINE_HEADERS, "content-type": "text/plain; charset=utf-8", ...extra } });
}

/** `res` with each {@link BASELINE_HEADERS} name it lacks filled in, leaving every header it already carries as it was. @internal */
export function withBaselineHeaders(res: Response): Response {
  const missing = Object.entries(BASELINE_HEADERS).filter(([name]) => !res.headers.has(name));
  if (missing.length === 0) return res;
  const headers = new Headers(res.headers);
  for (const [name, value] of missing) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
