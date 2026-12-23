/** The prefix of the token the stand-in Turnstile accepts, followed by the `{action}@{hostname}` it was solved for and `#` with its nonce. */
export const TURNSTILE_STAND_IN_PREFIX = "stand-in:";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const STAND_IN_TOKEN = new RegExp(`^${TURNSTILE_STAND_IN_PREFIX}([A-Za-z0-9_-]{1,32})@([^#]+)#.+$`);

/** A stand-in token solved once for `action` on `hostname`, which siteverify accepts one time. */
export function solveStandIn(action: string, hostname: string): string {
  return `${TURNSTILE_STAND_IN_PREFIX}${action}@${hostname}#${crypto.randomUUID()}`;
}

/** `realFetch`, except that siteverify answers as Cloudflare does for the widget `secret` belongs to, taking each stand-in token once, so no test reaches it. */
export function answerSiteverify(realFetch: typeof fetch, secret: string): typeof fetch {
  const spent = new Set<string>();
  const refuse = (code: string) => Response.json({ success: false, "error-codes": [code] });
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== SITEVERIFY_URL) return realFetch(input, init);
    const body = JSON.parse(String(init?.body)) as { secret?: unknown; response?: unknown };
    if (body.secret !== secret) return refuse("invalid-input-secret");
    const token = typeof body.response === "string" ? body.response : "";
    const solved = STAND_IN_TOKEN.exec(token);
    if (solved === null) return refuse("invalid-input-response");
    if (spent.has(token)) return refuse("timeout-or-duplicate");
    spent.add(token);
    return Response.json({ success: true, action: solved[1], hostname: solved[2] });
  };
}
