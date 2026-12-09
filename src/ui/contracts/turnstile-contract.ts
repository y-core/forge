/** `data-ref` values the controller queries on the SSR-rendered markup. @public */
export const TURNSTILE = {
  /** Root the controller mounts on, holding the frame and both messages. */
  widget: "turnstile",
  /** Box the controller renders Cloudflare's widget into, sized to its published dimensions under `appearance="always"`. */
  frame: "turnstile-frame",
  /** Inline message revealed when the challenge cannot load. */
  fallback: "turnstile-fallback",
  /** Inline message revealed when Turnstile does not support the visitor's browser at all. */
  unsupported: "turnstile-unsupported",
} as const;

/** The `data-*` attribute each `Turnstile` setting is written to and `mountTurnstile()` reads it from, `sitekey` spelled as Cloudflare spells it. @public */
export const TURNSTILE_ATTRS = {
  sitekey: "data-sitekey",
  size: "data-size",
  load: "data-load",
  challenge: "data-challenge",
  appearance: "data-appearance",
  action: "data-action",
  cData: "data-cdata",
  responseFieldName: "data-response-field-name",
  language: "data-language",
  tabindex: "data-tabindex",
} as const;

/** The `load` value that defers fetching the script until the form is first focused; any other value loads it at mount. @public */
export const TURNSTILE_LOAD_ON_FOCUS = "focus";

/** The `challenge` value that defers the challenge to the submit press; any other value challenges at render. @public */
export const TURNSTILE_CHALLENGE_ON_SUBMIT = "submit";

/** `data-scope` the widget stamps. @public */
export const TURNSTILE_SCOPE = "turnstile";

/** Cloudflare Turnstile script URL, which the controller matches as a prefix. @public */
export const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js";

/** The URL the controller injects; `render=explicit` suppresses the document scan Cloudflare would otherwise run. @public */
export const TURNSTILE_SCRIPT_URL = `${TURNSTILE_SCRIPT_SRC}?render=explicit`;

/** The Trusted Types policy the controller creates to inject `TURNSTILE_SCRIPT_URL`; list it in the CSP's `trusted-types`. @public */
export const TURNSTILE_TRUSTED_TYPES_POLICY = "forge-turnstile";

/** If the script has not loaded within this budget, the controller reveals the fallback message. @public */
export const TURNSTILE_SCRIPT_TIMEOUT_MS = 10_000;

/** How long a submit held open for a deferred challenge waits before it is released as a failure. @public */
export const TURNSTILE_EXECUTE_TIMEOUT_MS = 15_000;

/** How long an interactive challenge the visitor never answered holds the press. @public */
export const TURNSTILE_INTERACTIVE_TIMEOUT_MS = 60_000;

/** Form event dispatched when a held submit press is dropped without a request. @public */
export const TURNSTILE_ABANDONED_EVENT = "turnstile:abandoned";

/** Cloudflare's charset for `action`; the controller reports a violation and forwards it anyway. @public */
export const TURNSTILE_ACTION_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;

/** Cloudflare's charset for `cData`; the controller reports a violation and forwards it anyway. @public */
export const TURNSTILE_CDATA_PATTERN = /^[a-zA-Z0-9_-]{1,255}$/;
