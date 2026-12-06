/** Cloudflare's published Turnstile testing secrets, by the outcome each forces; public, so a production bundle holding them costs nothing. @internal */
export const TURNSTILE_TESTING_SECRETS = Object.freeze({
  pass: "1x0000000000000000000000000000000AA",
  fail: "2x0000000000000000000000000000000AA",
  spent: "3x0000000000000000000000000000000AA",
} as const);

/** Whether `secretKey` is one of Cloudflare's published Turnstile testing secrets. @internal */
export function isTurnstileTestingSecret(secretKey: string): boolean {
  return Object.values<string>(TURNSTILE_TESTING_SECRETS).includes(secretKey);
}
