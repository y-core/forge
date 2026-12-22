import { v } from "../validation/mod";

/** The body size `parseFormData` refuses above when its options set no `maxBytes`. */
export const FORM_MAX_BYTES_DEFAULT = 100 * 1024;

/** How long a CSRF token verifies when the policy sets no `maxAgeMs`. @public */
export const CSRF_MAX_AGE_MS_DEFAULT = 86_400_000;

/** The Turnstile key pair: `secretKey` verifies a response server-side, `siteKey` renders the widget. @public */
export const TurnstileConfigSchema = v.object({ secretKey: v.string(), siteKey: v.string() });
