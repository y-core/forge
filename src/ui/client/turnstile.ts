import { ANNOUNCE_TURNSTILE_CHANNEL } from "../contracts/announcer-contract";
import {
  TURNSTILE,
  TURNSTILE_ABANDONED_EVENT,
  TURNSTILE_ACTION_PATTERN,
  TURNSTILE_ATTRS,
  TURNSTILE_CDATA_PATTERN,
  TURNSTILE_CHALLENGE_ON_SUBMIT,
  TURNSTILE_EXECUTE_TIMEOUT_MS,
  TURNSTILE_INTERACTIVE_TIMEOUT_MS,
  TURNSTILE_LOAD_ON_FOCUS,
  TURNSTILE_SCRIPT_SRC,
  TURNSTILE_SCRIPT_TIMEOUT_MS,
  TURNSTILE_SCRIPT_URL,
  TURNSTILE_TRUSTED_TYPES_POLICY,
} from "../contracts/turnstile-contract";
import type { TurnstileAbandonReason, TurnstileAbandonedDetail } from "../contracts/types";
import { announce } from "./announce";
import { readActiveElement, convertToElement, hasDescendant, readEventTarget, readOwnerDocument, readOwnerWindow } from "./dom";
import type { FollowElement } from "./types";

interface TurnstileAPI {
  render(el: HTMLElement, params: Record<string, unknown>): string;
  execute(el: HTMLElement | string, params?: Record<string, unknown>): void;
  reset(widgetId?: string): void;
  remove(widgetId: string): void;
}

type HtmxRequestDetail = {
  ctx?: { sourceElement?: EventTarget | null; request?: { submitter?: EventTarget | null }; response?: { status?: number } };
};

type Hold = { release: () => void; submitter: HTMLElement | null };

const HTMX_SUBMISSION =
  "[hx-action],[hx-get],[hx-post],[hx-put],[hx-patch],[hx-delete],[hx-query],[data-hx-action],[data-hx-get],[data-hx-post],[data-hx-put],[data-hx-patch],[data-hx-delete],[data-hx-query]";

declare global {
  interface Window {
    turnstile?: TurnstileAPI;
  }
}

type TurnstileScriptUrlPolicy = { createScriptURL(input: string): object };

type TurnstileTrustedTypesWindow = Window & {
  trustedTypes?: { createPolicy(name: string, rules: { createScriptURL(input: string): string }): TurnstileScriptUrlPolicy };
};

const mounted = new WeakMap<HTMLElement, () => void>();

// Per window, because `createPolicy` refuses a name already created there; a refusal is kept too.
const scriptUrlPolicies = new WeakMap<Window, TurnstileScriptUrlPolicy | null>();

const TRUSTED_TYPES_FIX = `list "${TURNSTILE_TRUSTED_TYPES_POLICY}" in the CSP's trusted-types directive`;

function admitTurnstileScriptUrl(input: string): string {
  if (input !== TURNSTILE_SCRIPT_URL)
    throw new TypeError(`[turnstile] the "${TURNSTILE_TRUSTED_TYPES_POLICY}" policy admits only Cloudflare's script URL`);
  return input;
}

function turnstileScriptUrlPolicy(win: TurnstileTrustedTypesWindow): TurnstileScriptUrlPolicy | null {
  const cached = scriptUrlPolicies.get(win);
  if (cached !== undefined) return cached;
  let policy: TurnstileScriptUrlPolicy | null = null;
  try {
    policy = win.trustedTypes?.createPolicy(TURNSTILE_TRUSTED_TYPES_POLICY, { createScriptURL: admitTurnstileScriptUrl }) ?? null;
  } catch (error) {
    console.error(
      `[turnstile] could not create the "${TURNSTILE_TRUSTED_TYPES_POLICY}" Trusted Types policy — ${TRUSTED_TYPES_FIX}; the widget will not load`,
      error,
    );
  }
  scriptUrlPolicies.set(win, policy);
  return policy;
}

/** Sets `script.src` to Cloudflare's URL, through the Trusted Types policy where the window has the API, reporting whether the write held. @internal */
export function assignTurnstileScriptSrc(script: HTMLScriptElement, win: Window): boolean {
  const trusted = win as TurnstileTrustedTypesWindow;
  if (!trusted.trustedTypes) {
    script.src = TURNSTILE_SCRIPT_URL;
    return true;
  }
  const policy = turnstileScriptUrlPolicy(trusted);
  if (policy === null) return false;
  try {
    script.src = policy.createScriptURL(TURNSTILE_SCRIPT_URL) as unknown as string;
    return true;
  } catch (error) {
    console.error(
      `[turnstile] the browser refused the script URL through "${TURNSTILE_TRUSTED_TYPES_POLICY}" — ${TRUSTED_TYPES_FIX}; the widget will not load`,
      error,
    );
    return false;
  }
}

const ref = (name: string, scope: Element | Document | DocumentFragment) => scope.querySelector<HTMLElement>(`[data-ref='${name}']`);

/** The widget at or below `root`, testing the root itself as well as its descendants. @internal */
export function findWidget(root: HTMLElement): HTMLElement | null {
  if (root.getAttribute("data-ref") === TURNSTILE.widget) return root;
  return ref(TURNSTILE.widget, root);
}

/** Whether Cloudflare's Turnstile API is present on `win`. @internal */
// Asked as a capability, not as truthiness: the DOM exposes any element with `id="turnstile"` as
// `window.turnstile`, which would answer truthy.
export const hasTurnstileApi = (win: Window): win is Window & { turnstile: TurnstileAPI } => typeof win.turnstile?.render === "function";

const isSubmitControl = (el: Element): boolean => {
  const type = el.getAttribute("type")?.toLowerCase();
  if (el.tagName === "BUTTON") return type === undefined || type === "submit";
  return el.tagName === "INPUT" && (type === "submit" || type === "image");
};

/** Whether the form submits through htmx: the form itself, or one of its submit controls, carries the request. @internal */
export const hasHtmxSubmission = (form: Element): boolean =>
  form.matches(HTMX_SUBMISSION) || Array.from(form.querySelectorAll(HTMX_SUBMISSION)).some(isSubmitControl);

/** How long after the render a stolen focus is still put back. @internal */
export const TURNSTILE_FOCUS_GUARD_MS = 5_000;

/** Puts focus back on `previous` when the widget took or dropped it, reporting whether it acted. @internal */
export function restoreFocus(container: HTMLElement, previous: Element | null): boolean {
  const current = readActiveElement(container);
  if (current === previous) return false;
  const widgetHasFocus = hasDescendant(container, current) || current === null || current === readOwnerDocument(container).body;
  if (!widgetHasFocus) return false;
  const target = previous as HTMLElement | null;
  if (!target?.isConnected || typeof target.focus !== "function") return false;
  // Mounting the widget has already shifted the layout, and scrolling the field back into view would compound it.
  target.focus({ preventScroll: true });
  return true;
}

function replaySubmission(elt: HTMLElement, pressed: HTMLElement): void {
  if (elt.tagName !== "FORM") {
    elt.click();
    return;
  }
  // A synthetic `submit` never submits natively, and htmx cancels the native submission a `click` would start.
  const { SubmitEvent } = readOwnerWindow(elt) as Window & typeof globalThis;
  elt.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: pressed === elt ? null : pressed }));
}

/** Mounts a resilient Cloudflare Turnstile controller for a `<Turnstile>` widget and returns a cleanup function. */
export function mountTurnstile(root: HTMLElement, follow?: FollowElement): () => void {
  const doc = readOwnerDocument(root);
  const container = findWidget(root);
  follow?.(container);
  if (!container) {
    console.warn(`[turnstile] no [data-ref="${TURNSTILE.widget}"] under the mount root; the widget will not mount`);
    return () => {};
  }
  const form = container.closest("form");
  follow?.(form);
  if (!form) {
    console.warn("[turnstile] the widget is not inside a <form>; the token would have nowhere to submit");
    return () => {};
  }
  const frame = ref(TURNSTILE.frame, container);
  follow?.(frame);
  if (!frame) {
    console.warn(`[turnstile] no [data-ref="${TURNSTILE.frame}"] in the widget; the widget will not mount`);
    return () => {};
  }

  const existing = mounted.get(container);
  if (existing) return existing;

  const win = readOwnerWindow(container);
  const sitekey = container.getAttribute(TURNSTILE_ATTRS.sitekey) ?? "";
  const size = container.getAttribute(TURNSTILE_ATTRS.size) ?? "normal";
  const action = container.getAttribute(TURNSTILE_ATTRS.action);
  const cdata = container.getAttribute(TURNSTILE_ATTRS.cData);
  const responseFieldName = container.getAttribute(TURNSTILE_ATTRS.responseFieldName);
  const appearance = container.getAttribute(TURNSTILE_ATTRS.appearance);
  const language = container.getAttribute(TURNSTILE_ATTRS.language);
  const tabindex = container.getAttribute(TURNSTILE_ATTRS.tabindex);
  const eager = container.getAttribute(TURNSTILE_ATTRS.load) !== TURNSTILE_LOAD_ON_FOCUS;
  let submitMode = container.getAttribute(TURNSTILE_ATTRS.challenge) === TURNSTILE_CHALLENGE_ON_SUBMIT;
  if (submitMode && !hasHtmxSubmission(form)) {
    console.warn('[turnstile] challenge="submit" needs an htmx submission on the form; falling back to challenge="render"');
    submitMode = false;
  }
  if (action !== null && !TURNSTILE_ACTION_PATTERN.test(action)) {
    console.warn(
      `[turnstile] action "${action}" is outside Cloudflare's ${TURNSTILE_ACTION_PATTERN.source}; it is forwarded anyway and may be refused`,
    );
  }
  if (cdata !== null && !TURNSTILE_CDATA_PATTERN.test(cdata)) {
    console.warn(
      `[turnstile] cData "${cdata}" is outside Cloudflare's ${TURNSTILE_CDATA_PATTERN.source}; it is forwarded anyway and may be refused`,
    );
  }
  let widgetId: string | undefined;
  let state: "unmounted" | "ready" | "errored" | "dead" = "unmounted";
  let loadStarted = false;
  const lifetime = new AbortController();
  let pollId = 0;
  let pollTimeoutId = 0;
  let scriptTimeoutId = 0;
  let guardWindowId = 0;
  let guardSettleId = 0;
  let executeTimeoutId = 0;
  let replayId = 0;
  let held: Hold | null = null;
  let interactive = false;
  let tokenIssued = false;
  let renderedTheme: "dark" | "light" | undefined;
  let themeObserver: MutationObserver | undefined;

  const clearTimers = () => {
    win.clearInterval(pollId);
    win.clearTimeout(pollTimeoutId);
    win.clearTimeout(scriptTimeoutId);
    pollId = pollTimeoutId = scriptTimeoutId = 0;
  };

  const reveal = (name: string, shown: boolean) => {
    if (lifetime.signal.aborted) return;
    const message = ref(name, container);
    if (!message) return;
    const revealed = shown && message.hidden;
    message.hidden = !shown;
    if (revealed)
      announce(message.textContent ?? "", { channel: ANNOUNCE_TURNSTILE_CHANNEL, politeness: "assertive", repeat: true, within: container });
  };

  const showFallback = () => reveal(TURNSTILE.fallback, true);
  const hideFallback = () => reveal(TURNSTILE.fallback, false);

  const resetWidget = () => {
    if (widgetId === undefined) return;
    win.turnstile?.reset(widgetId);
    // A reset starts the widget over, so an earlier error no longer says that it cannot answer.
    if (state === "errored") state = "ready";
  };

  const removeWidget = () => {
    if (widgetId === undefined) return;
    try {
      win.turnstile?.remove(widgetId);
    } catch (error) {
      console.warn("[turnstile] turnstile.remove() threw", error);
    }
    widgetId = undefined;
    state = "unmounted";
  };

  const currentTheme = () => (doc.documentElement.classList.contains("dark") ? "dark" : "light");

  // htmx applies `hx-disable` and its indicators only once the request is issued, so while the press
  // is held the button would otherwise look dead.
  const setBusy = (el: HTMLElement | null, busy: boolean) => {
    if (!el) return;
    for (const attr of ["aria-disabled", "aria-busy"]) {
      if (busy) el.setAttribute(attr, "true");
      else el.removeAttribute(attr);
    }
  };

  const clearExecuteTimeout = () => {
    win.clearTimeout(executeTimeoutId);
    executeTimeoutId = 0;
  };

  const releaseHeld = () => {
    clearExecuteTimeout();
    setBusy(held?.submitter ?? null, false);
    held = null;
  };

  const abandonHeld = (reason: TurnstileAbandonReason) => {
    const lost = held;
    releaseHeld();
    if (lifetime.signal.aborted || lost === null) return;
    const detail: TurnstileAbandonedDetail = { reason, submitter: lost.submitter };
    form.dispatchEvent(new CustomEvent(TURNSTILE_ABANDONED_EVENT, { bubbles: true, detail }));
  };

  const onExecuteFailure = (reason: TurnstileAbandonReason) => {
    interactive = false;
    abandonHeld(reason);
    showFallback();
    resetWidget();
  };

  const armHold = () => {
    setBusy(held?.submitter ?? null, !interactive);
    clearExecuteTimeout();
    // warden-allow forge-client-timer-cleared — cleanup clears it through `releaseHeld`
    executeTimeoutId = win.setTimeout(
      () => onExecuteFailure(interactive ? "interactive-timeout" : "timeout"),
      interactive ? TURNSTILE_INTERACTIVE_TIMEOUT_MS : TURNSTILE_EXECUTE_TIMEOUT_MS,
    );
  };

  const takeHold = (next: Hold) => {
    const running = held !== null;
    if (held) abandonHeld("superseded");
    held = next;
    armHold();
    if (running) return;
    try {
      win.turnstile?.execute(frame);
    } catch {
      onExecuteFailure("error");
    }
  };

  const onToken = () => {
    state = "ready";
    tokenIssued = true;
    // Cloudflare retries on its own, so an error the widget then recovered from must take its
    // message back down rather than leave every visitor reading it.
    hideFallback();
    const hold = held;
    interactive = false;
    releaseHeld();
    hold?.release();
  };

  const onErrorCallback = (code?: unknown) => {
    console.warn(`[turnstile] challenge error ${String(code ?? "unknown")}`);
    state = "errored";
    abandonHeld("error");
    showFallback();
    // Non-falsy, or Cloudflare logs a warning of its own on top of this one — and under the default
    // `retry: auto` it would log it once per retry for a single underlying fault.
    return true;
  };

  const onUnsupported = () => {
    state = "dead";
    abandonHeld("unsupported");
    reveal(TURNSTILE.unsupported, true);
  };

  const onBeforeInteractive = () => {
    interactive = true;
    if (held) armHold();
  };

  const onAfterInteractive = () => {
    interactive = false;
    if (held) armHold();
  };

  const onGuardFocusout = (event: Event) => {
    const from = convertToElement(readEventTarget(event));
    if (!from || hasDescendant(container, from)) return;
    // One settle tick, because the element focus actually moved to is only readable after the event.
    // warden-allow forge-client-timer-cleared — cleanup clears it through `disarmGuard`
    guardSettleId = win.setTimeout(() => {
      guardSettleId = 0;
      if (lifetime.signal.aborted || guardWindowId === 0) return;
      if (restoreFocus(container, from)) disarmGuard();
    }, 0);
  };

  const armGuard = () => {
    win.clearTimeout(guardWindowId);
    // warden-allow forge-client-timer-cleared — cleanup clears it through `disarmGuard`
    guardWindowId = win.setTimeout(disarmGuard, TURNSTILE_FOCUS_GUARD_MS);
    form.addEventListener("focusout", onGuardFocusout, { signal: lifetime.signal });
  };

  const disarmGuard = () => {
    win.clearTimeout(guardWindowId);
    win.clearTimeout(guardSettleId);
    guardWindowId = guardSettleId = 0;
    form.removeEventListener("focusout", onGuardFocusout);
  };

  const observeTheme = () => {
    const Observer = (win as { MutationObserver?: typeof MutationObserver }).MutationObserver;
    if (themeObserver || typeof Observer !== "function") return;
    const observer = new Observer(() => {
      if (lifetime.signal.aborted || tokenIssued || held !== null || state !== "ready" || renderedTheme === currentTheme()) return;
      removeWidget();
      renderWidget();
    });
    observer.observe(doc.documentElement, { attributeFilter: ["class"] });
    themeObserver = observer;
  };

  const renderWidget = () => {
    if (lifetime.signal.aborted) return;
    if (!hasTurnstileApi(win)) {
      showFallback();
      return;
    }
    const theme = currentTheme();
    const previous = readActiveElement(container);
    const heldFocus = previous !== null && previous !== doc.body ? previous : null;
    const params: Record<string, unknown> = {
      sitekey,
      size,
      theme,
      callback: onToken,
      "error-callback": onErrorCallback,
      "unsupported-callback": onUnsupported,
      "before-interactive-callback": onBeforeInteractive,
      "after-interactive-callback": onAfterInteractive,
    };
    if (submitMode) {
      params.execution = "execute";
    }
    if (appearance !== null) params.appearance = appearance;
    if (language !== null) params.language = language;
    if (tabindex !== null) params.tabindex = Number(tabindex);
    // Minting the token against the form's own action is what lets the server's `verifyTurnstile`
    // refuse one minted at another endpoint on the same host.
    if (action !== null) params.action = action;
    // Cloudflare's own spellings: `cData` is camelCase and `response-field-name` is hyphenated.
    if (cdata !== null) params.cData = cdata;
    if (responseFieldName !== null) params["response-field-name"] = responseFieldName;
    try {
      widgetId = win.turnstile.render(frame, params);
      state = "ready";
      renderedTheme = theme;
      observeTheme();
    } catch (error) {
      state = "dead";
      console.warn("[turnstile] turnstile.render() threw; the widget will not mount", error);
      showFallback();
      return;
    }
    if (heldFocus) restoreFocus(container, heldFocus);
    armGuard();
  };

  const loadScript = () => {
    if (loadStarted) return;
    loadStarted = true;

    if (hasTurnstileApi(win)) {
      renderWidget();
      return;
    }

    // Prefix, not equality: another widget's injection carries `?render=explicit` and an app's own
    // may carry parameters of its own, and a second copy of the script is what double-loads it.
    if (doc.querySelector(`script[src^="${TURNSTILE_SCRIPT_SRC}"]`)) {
      // warden-allow forge-client-timer-cleared — cleanup clears it through `clearTimers`, and the poll on success
      pollId = win.setInterval(() => {
        if (hasTurnstileApi(win)) {
          clearTimers();
          renderWidget();
        }
      }, 100);
      // warden-allow forge-client-timer-cleared — cleanup clears it through `clearTimers`
      pollTimeoutId = win.setTimeout(() => {
        win.clearInterval(pollId);
        showFallback();
      }, TURNSTILE_SCRIPT_TIMEOUT_MS);
      return;
    }

    const script = doc.createElement("script");
    if (!assignTurnstileScriptSrc(script, win)) {
      showFallback();
      return;
    }
    script.async = true;
    const nonce = doc.querySelector<HTMLScriptElement>("script[nonce]")?.nonce ?? "";
    if (nonce) script.setAttribute("nonce", nonce);
    // warden-allow forge-client-timer-cleared — cleanup clears it through `clearTimers`
    scriptTimeoutId = win.setTimeout(showFallback, TURNSTILE_SCRIPT_TIMEOUT_MS);
    script.addEventListener(
      "load",
      () => {
        win.clearTimeout(scriptTimeoutId);
        // The async script's load event means the API is initialized, so this renders directly rather
        // than through `turnstile.ready()`, which throws for a script loaded async or defer.
        renderWidget();
      },
      { signal: lifetime.signal },
    );
    script.addEventListener(
      "error",
      () => {
        win.clearTimeout(scriptTimeoutId);
        showFallback();
      },
      { signal: lifetime.signal },
    );
    // Outside the lifetime: a tag that failed after a dispose would also make every later mount wait for it.
    script.addEventListener("error", () => script.remove(), { once: true });
    doc.head.appendChild(script);
  };

  form.addEventListener("focusin", loadScript, { once: true, signal: lifetime.signal });
  if (eager) loadScript();

  const formDeclaresSubmission = form.matches(HTMX_SUBMISSION);
  const isOwnSubmission = (elt: Element | null): boolean => {
    if (elt === null) return false;
    if (elt === form) return formDeclaresSubmission;
    return form.contains(elt) && elt.matches(HTMX_SUBMISSION) && isSubmitControl(elt);
  };

  const onFinallyRequest = (event: Event) => {
    const ctx = (event as CustomEvent<HtmxRequestDetail>).detail?.ctx;
    const elt = convertToElement(ctx?.sourceElement);
    if (!isOwnSubmission(elt)) return;
    resetWidget();
    // Beside a form that submits itself, a button's own request is a side action such as "Save draft", so the fields stay.
    if (formDeclaresSubmission && elt !== form) return;
    const status = ctx?.response?.status ?? 0;
    if (status >= 200 && status < 300) form.reset();
  };
  form.addEventListener("htmx:finally:request", onFinallyRequest, { signal: lifetime.signal });

  // Whatever `responseFieldName` renames it to, the response input Cloudflare writes is the only named one in the container.
  const hasToken = (): boolean => (container.querySelector<HTMLInputElement>("input[name]")?.value ?? "") !== "";

  const onConfigRequest = (event: Event) => {
    const ctx = (event as CustomEvent<HtmxRequestDetail>).detail?.ctx;
    const elt = convertToElement(ctx?.sourceElement);
    if (elt === null || !isOwnSubmission(elt)) return;
    if (hasToken()) return;
    if (!hasTurnstileApi(win) || state !== "ready") return;
    event.preventDefault();
    const pressed = convertToElement(ctx?.request?.submitter) ?? elt;
    // On a task of its own: a token answered inside `execute()` would otherwise replay inside the
    // dispatch it is replaying, and Firefox sends nothing for a submission dispatched there.
    const release = () => {
      // warden-allow forge-client-timer-cleared — cleanup clears `replayId`
      replayId = win.setTimeout(() => replaySubmission(elt, pressed), 0);
    };
    takeHold({ release, submitter: pressed });
  };
  if (submitMode) form.addEventListener("htmx:config:request", onConfigRequest, { signal: lifetime.signal });

  const cleanup = () => {
    lifetime.abort();
    clearTimers();
    win.clearTimeout(replayId);
    interactive = false;
    releaseHeld();
    disarmGuard();
    themeObserver?.disconnect();
    themeObserver = undefined;
    removeWidget();
    mounted.delete(container);
  };
  mounted.set(container, cleanup);
  return cleanup;
}
