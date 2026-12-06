/** `data-scope` a passkey ceremony stamps, so the controller resumes only on a page that rendered one. @public */
export const PASSKEY_SCOPE = "passkey";

/** `data-ref` values the controller queries on the SSR-rendered markup. @public */
export const PASSKEY = {
  /** Control the visitor presses to start the ceremony. */
  trigger: "passkey-trigger",
  /** Visible line the controller writes a refusal into; the page's `<Announcer />` speaks it. */
  status: "passkey-status",
  /** Inline message revealed when the browser has no `PublicKeyCredential` at all. */
  unsupported: "passkey-unsupported",
  /** Field carrying the nickname a newly registered credential is stored under. */
  nickname: "passkey-nickname",
} as const;

/** Which ceremony the scope root runs. @public */
export const PASSKEY_MODE_ATTR = "data-passkey-mode";

/** Endpoint the controller asks for the ceremony options, supplied by `createAuthPaths`. @public */
export const PASSKEY_OPTIONS_PATH_ATTR = "data-passkey-options-path";

/** Endpoint the controller posts the finished ceremony to, supplied by `createAuthPaths`. @public */
export const PASSKEY_VERIFY_PATH_ATTR = "data-passkey-verify-path";

/** CSRF token minted for `PASSKEY_OPTIONS_PATH_ATTR`, and valid at no other path. @public */
export const PASSKEY_OPTIONS_TOKEN_ATTR = "data-passkey-options-token";

/** CSRF token minted for `PASSKEY_VERIFY_PATH_ATTR`, and valid at no other path. @public */
export const PASSKEY_VERIFY_TOKEN_ATTR = "data-passkey-verify-token";

/** Header both tokens are sent on, when the app's CSRF policy does not use the default. @public */
export const PASSKEY_CSRF_HEADER_ATTR = "data-passkey-csrf-header";

// A copy of `form`'s `CSRF_HEADER_DEFAULT`, not an import: the browser bundle reads this contract, which NAMESPACES.md §5h keeps pure data with no imports.
/** The CSRF policy's own default header name, used when the attribute is absent. @public */
export const PASSKEY_CSRF_HEADER_DEFAULT = "X-CSRF-Token";

/** Where the controller navigates once verification succeeds. @public */
export const PASSKEY_REDIRECT_ATTR = "data-passkey-redirect";

/** Where a redirect target that is not a same-origin path is sent instead. @public */
export const PASSKEY_REDIRECT_FALLBACK = "/";

/** Event dispatched on the scope root when a ceremony ends, whichever way it ended. @public */
export const PASSKEY_OUTCOME_EVENT = "passkey:outcome";
