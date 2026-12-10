/** `data-scope` of the root an app hand-renders to run its sign-in in a popup. @public */
export const SIGNIN_POPUP_SCOPE = "auth-signin-popup";

/** `data-ref` values the controller queries under the scope root. @public */
export const SIGNIN_POPUP = {
  /** Link to the full-page sign-in, followed as-is when the popup cannot run. */
  trigger: "auth-signin-popup-trigger",
  /** The `<dialog>` held open while the popup runs; any close of it cancels. */
  dialog: "auth-signin-popup-dialog",
  /** Optional control inside the dialog that opens a fresh popup. */
  retry: "auth-signin-popup-retry",
} as const;

/** Same-origin path of the popup sign-in route, its return-to included. @public */
export const SIGNIN_POPUP_PATH_ATTR = "data-auth-signin-popup-path";

/** `BroadcastChannel` name the popup's callback page signals the opener on. @public */
export const SIGNIN_POPUP_CHANNEL = "forge:auth-signin-popup";

/** The one `kind` a message on `SIGNIN_POPUP_CHANNEL` carries. @public */
export const SIGNIN_POPUP_SIGNED_IN = "signed-in";

/** Event dispatched on the scope root when a popup sign-in ends, whichever way it ended. @public */
export const SIGNIN_POPUP_OUTCOME_EVENT = "auth-signin-popup:outcome";
