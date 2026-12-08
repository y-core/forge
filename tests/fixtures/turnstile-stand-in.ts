/** The prefix of the token the stand-in Turnstile accepts, followed by `{action}@{hostname}` it was solved for. */
export const TURNSTILE_STAND_IN_PREFIX = "stand-in:";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const STAND_IN_TOKEN = new RegExp(`^${TURNSTILE_STAND_IN_PREFIX}([A-Za-z0-9_-]{1,32})@(.+)$`);

/** `realFetch`, except that siteverify answers a stand-in token solved for the action and hostname it names, so no test reaches Cloudflare. */
export function answerSiteverify(realFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== SITEVERIFY_URL) return realFetch(input, init);
    const { response } = JSON.parse(String(init?.body)) as { response?: unknown };
    const solved = STAND_IN_TOKEN.exec(typeof response === "string" ? response : "");
    return Response.json(solved === null ? { success: false } : { success: true, action: solved[1], hostname: solved[2] });
  };
}
