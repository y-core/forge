import { v } from "../validation/mod";

/** Default form body cap, in bytes. */
export const FORM_MAX_BYTES_DEFAULT = 100 * 1024;

/** How long a CSRF token verifies by default, in milliseconds: 24 hours. @public */
export const CSRF_MAX_AGE_MS_DEFAULT = 86_400_000;

/** Valibot schema validating Turnstile config: `secretKey` and `siteKey` strings. @public */
export const TurnstileConfigSchema = v.object({ secretKey: v.string(), siteKey: v.string() });
