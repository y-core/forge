import { sanitizeRedirectPath } from "../../http/redirect-path";
import { announce } from "../../ui/client/announce";
import { readOwnerWindow } from "../../ui/client/dom";
import {
  SIGNIN_POPUP,
  SIGNIN_POPUP_CHANNEL,
  SIGNIN_POPUP_OUTCOME_EVENT,
  SIGNIN_POPUP_PATH_ATTR,
  SIGNIN_POPUP_SIGNED_IN,
} from "../signin-popup-contract";
import type { SigninPopupOutcome, SigninPopupOutcomeDetail } from "../types";
import type { SigninPopupContract, SigninPopupRealm } from "./types";

type OwnerWindow = Window & typeof globalThis;

const ANNOUNCE_CHANNEL = "auth-signin-popup";

const POPUP_WIDTH = 480;

const POPUP_HEIGHT = 720;

const ref = (root: HTMLElement, name: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-ref='${name}']`);

function refuse(what: string): null {
  console.warn(`[auth-signin-popup] ${what}; the popup will not mount`);
  return null;
}

/** Reads the trigger, dialog, optional retry and popup path a scope root declares, or warns which is missing. @internal */
export function readSigninPopupContract(root: HTMLElement): SigninPopupContract | null {
  const path = root.getAttribute(SIGNIN_POPUP_PATH_ATTR) ?? "";
  if (path === "" || sanitizeRedirectPath(path, "") !== path) return refuse(`${SIGNIN_POPUP_PATH_ATTR} must be a same-origin path`);
  const trigger = ref(root, SIGNIN_POPUP.trigger);
  if (trigger?.tagName !== "A" || !trigger.getAttribute("href"))
    return refuse(`no <a href> [data-ref="${SIGNIN_POPUP.trigger}"] under the scope root`);
  const dialog = ref(root, SIGNIN_POPUP.dialog);
  if (dialog?.tagName !== "DIALOG") return refuse(`no <dialog> [data-ref="${SIGNIN_POPUP.dialog}"] under the scope root`);
  return { trigger: trigger as HTMLAnchorElement, dialog: dialog as HTMLDialogElement, retry: ref(root, SIGNIN_POPUP.retry), path };
}

function isSignedIn(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { kind?: unknown }).kind === SIGNIN_POPUP_SIGNED_IN;
}

/** Opens the popup centered on the window `root` lives in, and hears the callback page's signal on its `BroadcastChannel`. @internal */
export function createSigninPopupRealm(root: HTMLElement): SigninPopupRealm {
  const win = readOwnerWindow(root) as OwnerWindow;
  return {
    open: (url) => {
      const left = Math.round(win.screenX + (win.outerWidth - POPUP_WIDTH) / 2);
      const top = Math.round(win.screenY + (win.outerHeight - POPUP_HEIGHT) / 2);
      return win.open(url, "_blank", `popup,width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top}`);
    },
    subscribe: (onSignedIn) => {
      const channel = new win.BroadcastChannel(SIGNIN_POPUP_CHANNEL);
      channel.addEventListener("message", (event) => {
        if (isSignedIn(event.data)) onSignedIn();
      });
      return () => channel.close();
    },
    navigate: (url) => win.location.assign(url),
    reload: () => win.location.reload(),
  };
}

function dispatchOutcome(root: HTMLElement, outcome: SigninPopupOutcome): boolean {
  const Custom = (readOwnerWindow(root) as OwnerWindow).CustomEvent;
  const detail: SigninPopupOutcomeDetail = { outcome };
  const event = new Custom(SIGNIN_POPUP_OUTCOME_EVENT, { detail, bubbles: true, cancelable: outcome === "signed-in" });
  root.dispatchEvent(event);
  return !event.defaultPrevented;
}

function isPlainPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !event.defaultPrevented;
}

/** Runs the sign-in a scope root declares in a popup while its dialog dims the page, falling back to the trigger's full-page sign-in when the popup is blocked. @internal */
export function mountSigninPopup(root: HTMLElement, signal: AbortSignal, realm: SigninPopupRealm = createSigninPopupRealm(root)): void {
  const contract = readSigninPopupContract(root);
  if (contract === null) return;
  const { trigger, dialog, retry, path } = contract;
  let pending = false;
  let unsubscribe: (() => void) | null = null;

  const settle = () => {
    pending = false;
    unsubscribe?.();
    unsubscribe = null;
  };

  const fallBack = () => {
    settle();
    if (dialog.open) dialog.close();
    dispatchOutcome(root, "blocked");
    realm.navigate(trigger.getAttribute("href") ?? "");
  };

  const openPopup = (): boolean => {
    const popup = realm.open(path);
    if (popup === null || popup.closed) return false;
    popup.focus();
    return true;
  };

  const onSignedIn = () => {
    if (!pending) return;
    settle();
    dialog.close();
    trigger.focus();
    if (dispatchOutcome(root, "signed-in")) realm.reload();
    else announce("Signed in.", { channel: ANNOUNCE_CHANNEL, within: root });
  };

  trigger.addEventListener(
    "click",
    (event) => {
      if (!isPlainPrimaryClick(event)) return;
      event.preventDefault();
      if (pending) return;
      unsubscribe = realm.subscribe(onSignedIn);
      pending = true;
      if (!openPopup()) return fallBack();
      dialog.showModal();
    },
    { signal },
  );

  retry?.addEventListener(
    "click",
    () => {
      if (pending && !openPopup()) fallBack();
    },
    { signal },
  );

  // A close the controller makes itself settles first, so only the visitor's close reaches here while pending.
  dialog.addEventListener(
    "close",
    () => {
      if (!pending) return;
      settle();
      dispatchOutcome(root, "canceled");
      trigger.focus();
      announce("Sign-in canceled.", { channel: ANNOUNCE_CHANNEL, within: root });
    },
    { signal },
  );

  signal.addEventListener(
    "abort",
    () => {
      settle();
      if (dialog.open) dialog.close();
    },
    { once: true },
  );
}
