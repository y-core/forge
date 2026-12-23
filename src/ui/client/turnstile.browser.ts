import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { jsx } from "../../render/jsx/jsx-runtime";
import { render } from "../../testing/render";
import { ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import { HTMX_TRUSTED_TYPES_POLICY } from "../contracts/htmx-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import {
  TURNSTILE_ABANDONED_EVENT,
  TURNSTILE_ACTION_PATTERN,
  TURNSTILE_CDATA_PATTERN,
  TURNSTILE_EXECUTE_TIMEOUT_MS,
  TURNSTILE_INTERACTIVE_TIMEOUT_MS,
  TURNSTILE_SCRIPT_SRC,
  TURNSTILE_SCRIPT_TIMEOUT_MS,
  TURNSTILE_SCRIPT_URL,
  TURNSTILE_TRUSTED_TYPES_POLICY,
} from "../contracts/turnstile-contract";
import { Announcer } from "../core/announcer";
import { Turnstile } from "../core/turnstile";
import { bundleModules, mount, withCompiledCss } from "./browser.fixture";
import { TURNSTILE_FOCUS_GUARD_MS } from "./turnstile";

declare global {
  interface Window {
    forgeTurnstile: typeof import("./turnstile");
    forgeResume: typeof import("./resume");
    /** Recorder installed by the fake Cloudflare script. */
    turnstileCalls: {
      renders: Array<{ sitekey: unknown; size: unknown; theme: unknown }>;
      resets: number;
      removes: number;
      executes: number;
      params: Record<string, unknown> | null;
    };
    /** The control each replayed press named: a replayed `submit`'s submitter, or a replayed `click`'s target. */
    turnstileReplayed: string[];
    /** Every `turnstile:abandoned` the form dispatched, by reason and by the control pressed. */
    turnstileAbandoned: Array<{ reason: string; submitter: string | null }>;
    /** Cleanup returned by the controller, parked so a later evaluate can call it. */
    turnstileCleanup?: () => void;
    /** Delays of every `setTimeout` the page scheduled, and of every one that actually fired. */
    forgeTimers: { scheduled: number[]; fired: number[] };
    /** Reads of `window.turnstile` since the counter was last zeroed. */
    forgeTurnstileReads: { count: number };
    /** What each focus-meddling fake did when its moment came, in the order it happened. */
    turnstileFocusActs: string[];
    /** Fires the on-cue fake's focus grab, so the steal can be placed after a deliberate focus. */
    turnstileSteal?: () => void;
    /** What the mount put on the form and gave back. */
    turnstileTeardown: { listeners: Record<string, number>; disconnects: number; timers: Array<{ id: number; delay: number }>; cleared: number[] };
    /** Every `securitypolicyviolation` the page raised, by directive and sample. */
    turnstileViolations: string[];
  }
}

const FAKE_SCRIPT = `
  window.turnstileCalls = { renders: [], resets: 0, removes: 0, executes: 0, params: null };
  window.turnstile = {
    render: function (el, params) {
      window.turnstileCalls.params = params;
      window.turnstileCalls.renders.push({ sitekey: params.sitekey, size: params.size, theme: params.theme });
      var frame = document.createElement("div");
      frame.setAttribute("data-fake-frame", "");
      frame.style.width = "300px";
      frame.style.height = "65px";
      el.appendChild(frame);
      return "widget-1";
    },
    execute: function () { window.turnstileCalls.executes += 1; },
    reset: function () {
      window.turnstileCalls.resets += 1;
      var input = document.querySelector("[name='cf-turnstile-response']");
      if (input) input.value = "";
    },
    remove: function () { window.turnstileCalls.removes += 1; },
  };
`;

function formMarkup(load: "eager" | "focus" = "focus"): Promise<string> {
  return render(
    jsx("div", {
      children: [
        jsx("form", {
          id: "form",
          children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", size: "normal", load })],
        }),
        Announcer({}),
      ],
    }),
  );
}

function twoFieldFormMarkup(): Promise<string> {
  return render(
    jsx("form", {
      id: "form",
      children: [
        jsx("input", { id: "field", name: "email" }),
        jsx("input", { id: "field-b", name: "name" }),
        Turnstile({ siteKey: "site-key", size: "normal", load: "focus" }),
      ],
    }),
  );
}

function htmxFormMarkup(): Promise<string> {
  return render(
    jsx("form", {
      id: "form",
      "hx-post": "/contact",
      children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", size: "normal", load: "focus" })],
    }),
  );
}

function controlSubmissionMarkup(): Promise<string> {
  return render(
    jsx("form", {
      id: "form",
      children: [
        jsx("input", { id: "field", name: "email" }),
        jsx("select", { id: "reshape", name: "topic", "hx-post": "/reshape" }),
        Turnstile({ siteKey: "site-key", size: "normal", load: "focus" }),
        jsx("button", { id: "submit", type: "submit", "hx-post": "/contact", children: "Send" }),
      ],
    }),
  );
}

function submitModeMarkup(
  options: {
    appearance?: "execute" | "interaction-only";
    required?: boolean;
    htmx?: boolean;
    novalidate?: boolean;
    onButton?: boolean;
    validateAttr?: boolean;
    formNoValidate?: boolean;
    second?: boolean;
    hxAction?: boolean;
  } = {},
): Promise<string> {
  const { appearance, required = false, htmx = true, novalidate = false, onButton = false } = options;
  const { validateAttr = false, formNoValidate = false, second = false, hxAction = false } = options;
  const htmxVerb = hxAction ? { "hx-action": "/contact", "hx-method": "post", "hx-swap": "none" } : { "hx-post": "/contact", "hx-swap": "none" };
  const verb = htmx ? htmxVerb : { action: "/contact", method: "post" };
  return render(
    jsx("form", {
      id: "form",
      ...(onButton ? {} : verb),
      ...(novalidate ? { novalidate: true } : {}),
      children: [
        jsx("input", { id: "field", name: "email", required }),
        Turnstile({ siteKey: "site-key", size: "normal", challenge: "submit", ...(appearance ? { appearance } : {}) }),
        ...(second ? [jsx("button", { id: "preview", type: "submit", formaction: "/preview", children: "Preview" })] : []),
        jsx("button", {
          id: "submit",
          type: "submit",
          name: "intent",
          value: "send",
          ...(onButton ? { "hx-post": "/contact", "hx-swap": "none" } : {}),
          ...(validateAttr ? { "hx-validate": "true" } : {}),
          ...(formNoValidate ? { formnovalidate: true } : {}),
          children: "Send",
        }),
      ],
    }),
  );
}

const pressSubmit = (page: Page, options: { elt?: string; submitter?: string } = {}) =>
  page.evaluate((opts) => {
    if (window.turnstileReplayed === undefined) {
      window.turnstileReplayed = [];
      // Untrusted only, so a replayed `click`'s native follow-on `submit` is not counted twice; no htmx is
      // loaded here to cancel that submission, so every one is canceled before it navigates.
      document.addEventListener("submit", (event) => {
        event.preventDefault();
        if (event.isTrusted) return;
        window.turnstileReplayed.push((event as SubmitEvent).submitter?.id ?? (event.target as Element).id);
      });
      document.addEventListener("click", (event) => {
        if (!event.isTrusted) window.turnstileReplayed.push((event.target as Element).id);
      });
    }
    const sourceElement = document.querySelector(opts.elt ?? "#form");
    const submitter = document.querySelector(opts.submitter ?? "#submit");
    const event = new CustomEvent("htmx:config:request", {
      bubbles: true,
      cancelable: true,
      detail: { ctx: { sourceElement, request: { submitter } } },
    });
    sourceElement?.dispatchEvent(event);
    return { prevented: event.defaultPrevented, executes: window.turnstileCalls.executes };
  }, options);

const completeChallenge = (page: Page) =>
  page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "cf-turnstile-response";
    input.value = "token-1";
    document.querySelector("[data-ref='turnstile']")?.appendChild(input);
    ((window.turnstileCalls.params ?? {}).callback as (token: string) => void)("token-1");
  });

const submitState = (page: Page) =>
  page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>("#submit");
    return {
      replayed: window.turnstileReplayed ?? [],
      executes: window.turnstileCalls.executes,
      disabled: button ? button.getAttribute("aria-disabled") === "true" : null,
      busy: button?.getAttribute("aria-busy"),
      token: document.querySelector<HTMLInputElement>("[name='cf-turnstile-response']")?.value ?? null,
    };
  });

const callbackKeys = (page: Page) =>
  page.evaluate(() =>
    Object.keys(window.turnstileCalls.params ?? {})
      .filter((key) => key.endsWith("-callback"))
      .sort(),
  );

const fireCallback = (page: Page, name: string, code?: number) =>
  page.evaluate(({ key, arg }) => ((window.turnstileCalls.params ?? {})[key] as (value?: number) => unknown)(arg), { key: name, arg: code });

function morphedFormMarkup(
  challenge: "render" | "submit",
  swap: "innerMorph" | "outerMorph",
  refusal?: string,
  options: { alert?: boolean } = {},
): Promise<string> {
  const form = jsx("form", {
    id: "form",
    "hx-post": "/contact",
    "hx-target": "#panel",
    "hx-swap": swap,
    children: [
      jsx("input", { id: "field", name: "email" }),
      jsx("p", { id: "refusal", children: refusal ?? "" }),
      ...(options.alert ? [jsx("div", { class: "alert", children: "Not sent" })] : []),
      Turnstile({ siteKey: "site-key", size: "normal", challenge }),
      jsx("button", { id: "submit", type: "submit", children: "Send" }),
    ],
  });
  return render(refusal !== undefined && swap === "innerMorph" ? form : jsx("div", { id: "panel", children: form }));
}

function twoFormsMarkup(): Promise<string> {
  const form = (id: string, field: string, siteKey: string, size: "compact" | "normal") =>
    jsx("form", { id, "hx-post": "/contact", children: [jsx("input", { id: field, name: "email" }), Turnstile({ siteKey, size, load: "focus" })] });
  return render(jsx("div", { children: [form("form", "field", "key-a", "normal"), form("form-b", "field-b", "key-b", "compact")] }));
}

const FAKE_SCRIPT_STEALING_FOCUS = `${FAKE_SCRIPT}
  var render = window.turnstile.render;
  window.turnstile.render = function (el, params) {
    var id = render(el, params);
    var inner = document.createElement('input');
    inner.id = 'widget-inner';
    el.appendChild(inner);
    inner.focus();
    return id;
  };
`;

const stealsFocusAfter = (delay: number) => `${FAKE_SCRIPT}
  window.turnstileFocusActs = [];
  var renderThenSteal = window.turnstile.render;
  window.turnstile.render = function (el, params) {
    var id = renderThenSteal(el, params);
    var inner = document.createElement('input');
    inner.id = 'widget-inner';
    el.appendChild(inner);
    setTimeout(function () {
      inner.focus();
      window.turnstileFocusActs.push(document.activeElement === inner ? 'stole' : 'missed');
    }, ${delay});
    return id;
  };
`;

const fakeScriptStealingFocusAsync = stealsFocusAfter(50);

const fakeScriptStealingFocusLate = stealsFocusAfter(TURNSTILE_FOCUS_GUARD_MS + 1000);

const FAKE_SCRIPT_BLURRING_FOCUS_ASYNC = `${FAKE_SCRIPT}
  window.turnstileFocusActs = [];
  var renderThenBlur = window.turnstile.render;
  window.turnstile.render = function (el, params) {
    var id = renderThenBlur(el, params);
    setTimeout(function () {
      var held = document.activeElement;
      if (held && held.blur) held.blur();
      window.turnstileFocusActs.push(document.activeElement === document.body ? 'blurred' : 'missed');
    }, 50);
    return id;
  };
`;

const FAKE_SCRIPT_STEALING_FOCUS_ON_CUE = `${FAKE_SCRIPT}
  window.turnstileFocusActs = [];
  var renderThenWait = window.turnstile.render;
  window.turnstile.render = function (el, params) {
    var id = renderThenWait(el, params);
    var inner = document.createElement('input');
    inner.id = 'widget-inner';
    el.appendChild(inner);
    window.turnstileSteal = function () {
      inner.focus();
      window.turnstileFocusActs.push(document.activeElement === inner ? 'stole' : 'missed');
    };
    return id;
  };
`;

const FAKE_SCRIPT_THROWING_ON_RENDER = `${FAKE_SCRIPT}
  window.turnstile.render = function () { throw new Error('render failed'); };
`;

const FAKE_SCRIPT_THROWING_ON_REMOVE = `${FAKE_SCRIPT}
  window.turnstile.remove = function () { throw new Error('remove failed'); };
`;

// Keeps its token field in the frame, as Cloudflare does: a reset empties it, and each challenge run fills it with a fresh token.
const FAKE_SCRIPT_ISSUING_TOKENS = `${FAKE_SCRIPT}
  var issued = 0;
  var widgets = [];
  var issue = function (widget) { issued += 1; widget.field.value = "token-" + issued; };
  var renderFrame = window.turnstile.render;
  window.turnstile.render = function (el, params) {
    renderFrame(el, params);
    var field = document.createElement("input");
    field.type = "hidden";
    field.name = "cf-turnstile-response";
    el.appendChild(field);
    var widget = { id: "widget-" + (widgets.length + 1), el: el, field: field, params: params };
    widgets.push(widget);
    if (params.execution !== "execute") issue(widget);
    return widget.id;
  };
  window.turnstile.execute = function (el) {
    window.turnstileCalls.executes += 1;
    var widget = widgets.find(function (one) { return one.el === el; });
    issue(widget);
    widget.params.callback(widget.field.value);
  };
  window.turnstile.reset = function (id) {
    window.turnstileCalls.resets += 1;
    var widget = widgets.find(function (one) { return one.id === id; });
    widget.field.value = "";
    if (widget.params.execution !== "execute") issue(widget);
  };
`;

type ScriptOutcome =
  | "ok"
  | "abort"
  | "hang"
  | "throws-on-render"
  | "throws-on-remove"
  | "steals-focus"
  | "steals-focus-async"
  | "steals-focus-late"
  | "steals-focus-on-cue"
  | "blurs-focus-async"
  | "issues-tokens";

const FAKE_SCRIPT_BODIES: Record<Exclude<ScriptOutcome, "abort" | "hang">, string> = {
  ok: FAKE_SCRIPT,
  "throws-on-render": FAKE_SCRIPT_THROWING_ON_RENDER,
  "throws-on-remove": FAKE_SCRIPT_THROWING_ON_REMOVE,
  "steals-focus": FAKE_SCRIPT_STEALING_FOCUS,
  "steals-focus-async": fakeScriptStealingFocusAsync,
  "steals-focus-on-cue": FAKE_SCRIPT_STEALING_FOCUS_ON_CUE,
  "steals-focus-late": fakeScriptStealingFocusLate,
  "blurs-focus-async": FAKE_SCRIPT_BLURRING_FOCUS_ASYNC,
  "issues-tokens": FAKE_SCRIPT_ISSUING_TOKENS,
};

async function serveScript(page: Page, outcome: ScriptOutcome = "ok"): Promise<void> {
  // A URL predicate, not the exact URL: the controller injects `?render=explicit`, and some cases
  // plant a bare-URL script of their own to stand in for one an app already loaded.
  await page.route(
    (url) => url.href.startsWith(TURNSTILE_SCRIPT_SRC),
    async (route) => {
      if (outcome === "abort") return route.abort();
      // "hang": never answer, so neither `load` nor `error` fires and only the timeout can resolve it.
      if (outcome === "hang") return;
      return route.fulfill({ contentType: "application/javascript", body: FAKE_SCRIPT_BODIES[outcome] });
    },
  );
}

async function seedRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.turnstileCalls = { renders: [], resets: 0, removes: 0, executes: 0, params: null };
  });
}

async function mountController(page: Page, selector = "#form"): Promise<void> {
  await page.evaluate(
    ({ root, event }) => {
      window.turnstileAbandoned = [];
      document.addEventListener(event, (fired) => {
        const detail = (fired as CustomEvent<{ reason: string; submitter: HTMLElement | null }>).detail;
        window.turnstileAbandoned.push({ reason: detail.reason, submitter: detail.submitter?.id ?? null });
      });
      window.turnstileCleanup = window.forgeTurnstile.mountTurnstile(document.querySelector(root) as HTMLElement);
    },
    { root: selector, event: TURNSTILE_ABANDONED_EVENT },
  );
}

const abandonments = (page: Page) => page.evaluate(() => window.turnstileAbandoned ?? []);

const buttonState = (page: Page, selector: string) =>
  page.evaluate((one) => {
    const button = document.querySelector<HTMLButtonElement>(one);
    return { disabled: button ? button.getAttribute("aria-disabled") === "true" : null, busy: button?.getAttribute("aria-busy") };
  }, selector);

function addRootClass(page: Page, name: string): Promise<void> {
  return page.evaluate(
    (className) =>
      new Promise<void>((resolve) => {
        const root = document.documentElement;
        // Mutation observers are notified in creation order, so this one runs after any re-render the controller's makes.
        const observer = new MutationObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(root, { attributeFilter: ["class"] });
        root.classList.add(className);
      }),
    name,
  );
}

async function engage(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelector("#field")?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
}

async function recordTeardown(page: Page, selector = "#form"): Promise<void> {
  await page.evaluate((root) => {
    window.turnstileTeardown = { listeners: {}, disconnects: 0, timers: [], cleared: [] };
    const record = window.turnstileTeardown;

    const form = document.querySelector(root) as HTMLElement;
    const add = form.addEventListener.bind(form);
    const remove = form.removeEventListener.bind(form);
    type Entry = { type: string; listener: EventListenerOrEventListenerObject; capture: boolean };
    const live = new Set<Entry>();
    const capture = (options?: boolean | EventListenerOptions) => (typeof options === "boolean" ? options : options?.capture === true);
    const drop = (entry: Entry | undefined) => {
      if (!entry || !live.delete(entry)) return;
      record.listeners[entry.type] = (record.listeners[entry.type] ?? 0) - 1;
    };
    form.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      const signal = typeof options === "object" ? options.signal : undefined;
      if (!signal?.aborted) {
        const entry = { type, listener, capture: capture(options) };
        live.add(entry);
        record.listeners[type] = (record.listeners[type] ?? 0) + 1;
        signal?.addEventListener("abort", () => drop(entry), { once: true });
      }
      add(type, listener, options);
    };
    form.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      drop([...live].find((e) => e.type === type && e.listener === listener && e.capture === capture(options)));
      remove(type, listener, options);
    };

    const disconnect = MutationObserver.prototype.disconnect;
    MutationObserver.prototype.disconnect = function patched(this: MutationObserver) {
      record.disconnects += 1;
      disconnect.call(this);
    };

    const setTimer = window.setTimeout.bind(window);
    const clearTimer = window.clearTimeout.bind(window);
    window.setTimeout = ((fn: TimerHandler, delay?: number, ...rest: unknown[]) => {
      const id = setTimer(fn, delay, ...rest);
      record.timers.push({ id: id as unknown as number, delay: delay ?? 0 });
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined) record.cleared.push(id);
      clearTimer(id);
    }) as typeof window.clearTimeout;
  }, selector);
}

const EXPOSE = { expose: { forgeTurnstile: "./ui/client/turnstile" } };

const EXPOSE_SCOPE = { expose: { forgeCoreClient: "./ui/core/client", forgeResume: "./ui/client/resume" } };

function scriptCount(page: Page): Promise<number> {
  return page.evaluate((src) => document.querySelectorAll(`script[src^="${src}"]`).length, TURNSTILE_SCRIPT_SRC);
}

async function countTimerFirings(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.forgeTimers = { scheduled: [], fired: [] };
    const schedule = window.setTimeout;
    const wrapped = (handler: TimerHandler, delay?: number, ...args: unknown[]): number => {
      const wait = delay ?? 0;
      const run = typeof handler === "function" ? (handler as unknown as (...rest: unknown[]) => void) : () => {};
      const fire = () => {
        window.forgeTimers.fired.push(wait);
        run(...args);
      };
      window.forgeTimers.scheduled.push(wait);
      return schedule.call(window, fire, wait);
    };
    window.setTimeout = wrapped as typeof window.setTimeout;
  });
}

function timersAt(page: Page, ms: number): Promise<{ scheduled: number; fired: number }> {
  return page.evaluate((delay) => {
    const at = (delays: number[]) => delays.filter((each) => each === delay).length;
    return { scheduled: at(window.forgeTimers.scheduled), fired: at(window.forgeTimers.fired) };
  }, ms);
}

async function countTurnstileReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.forgeTurnstileReads = { count: 0 };
    let held: Window["turnstile"];
    Object.defineProperty(window, "turnstile", {
      configurable: true,
      get: () => {
        window.forgeTurnstileReads.count += 1;
        return held;
      },
      set: (next: Window["turnstile"]) => {
        held = next;
      },
    });
  });
}

async function zeroTurnstileReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.forgeTurnstileReads.count = 0;
  });
}

test.describe("mountTurnstile — the eager default", () => {
  test("loads the script and renders the widget with no focus event at all", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup("eager"), EXPOSE);
    await mountController(page);

    await expect
      .poll(() => page.evaluate(() => window.turnstileCalls?.renders ?? []))
      .toEqual([{ sitekey: "site-key", size: "normal", theme: "light" }]);
    expect(await scriptCount(page)).toBe(1);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");
  });

  test("carries the page's CSP nonce onto the script it injects, read off the property the browser leaves", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup("eager"), EXPOSE);
    // What a nonced page actually looks like to script: the attribute emptied, the property intact.
    await page.evaluate(() => {
      const nonced = document.createElement("script");
      nonced.setAttribute("nonce", "");
      nonced.nonce = "n0nce-from-the-app";
      document.head.appendChild(nonced);
    });
    await mountController(page);

    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);
    expect(await page.evaluate((src) => document.querySelector<HTMLScriptElement>(`script[src^="${src}"]`)?.nonce, TURNSTILE_SCRIPT_SRC)).toBe(
      "n0nce-from-the-app",
    );
  });

  test("injects a bare script on a page with no nonce to copy", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup("eager"), EXPOSE);
    await mountController(page);

    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);
    expect(await page.evaluate((src) => document.querySelector(`script[src^="${src}"]`)?.hasAttribute("nonce"), TURNSTILE_SCRIPT_SRC)).toBe(false);
  });

  test("injects the explicit-render URL, so Cloudflare's own document scan has nothing to find", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup("eager"), EXPOSE);
    await mountController(page);

    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);
    expect(await page.evaluate((src) => document.querySelector<HTMLScriptElement>(`script[src^="${src}"]`)?.src, TURNSTILE_SCRIPT_SRC)).toBe(
      TURNSTILE_SCRIPT_URL,
    );
  });

  test("leaves the widget's own focus grab alone, having taken no focus from the user, and still arms the guard", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "steals-focus");
    await mount(page, await formMarkup("eager"), EXPOSE);
    await countTimerFirings(page);
    await mountController(page);
    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);

    expect(await page.evaluate(() => document.activeElement?.id)).toBe("widget-inner");
    expect(await timersAt(page, TURNSTILE_FOCUS_GUARD_MS)).toEqual({ scheduled: 1, fired: 0 });
  });

  test("still protects a focus the user already holds when the widget mounts — an htmx swap's resume", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "steals-focus");
    await mount(page, await formMarkup("eager"), EXPOSE);
    await countTimerFirings(page);
    await page.locator("#field").focus();
    await mountController(page);
    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);

    expect(await page.evaluate(() => document.activeElement?.id)).toBe("field");
    expect(await timersAt(page, TURNSTILE_FOCUS_GUARD_MS)).toEqual({ scheduled: 1, fired: 0 });
  });
});

test.describe("mountTurnstile — engagement-gated load under load='focus'", () => {
  test("injects no script until the form is engaged", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);

    expect(await scriptCount(page)).toBe(0);
  });

  test("loads the script exactly once, however many times the form is engaged", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);

    await engage(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await scriptCount(page)).toBe(1);
    expect(await page.evaluate(() => document.querySelector<HTMLScriptElement>(`script[src*="turnstile"]`)?.async)).toBe(true);
  });

  test("still loads the script on a page holding an element whose id is `turnstile`", async ({ page }) => {
    await serveScript(page);
    // The DOM exposes every element with an `id` as a window property of that name, so this section
    // *is* `window.turnstile` until Cloudflare's script overwrites it.
    await mount(page, `<section id="turnstile"></section>${await formMarkup()}`, EXPOSE);
    await mountController(page);
    await engage(page);

    await expect
      .poll(() =>
        page.evaluate(() => ({
          renders: window.turnstileCalls?.renders.length ?? 0,
          fallbackHidden: document.querySelector<HTMLElement>("[data-ref='turnstile-fallback']")?.hidden ?? null,
        })),
      )
      .toEqual({ renders: 1, fallbackHidden: true });
  });
});

test.describe("mountTurnstile — rendering", () => {
  test("renders with the sitekey, size and the light theme", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.renders[0])).toEqual({ sitekey: "site-key", size: "normal", theme: "light" });
  });

  test("renders with the action the token is minted against", async ({ page }) => {
    await serveScript(page);
    const withAction = await render(
      jsx("form", {
        id: "form",
        children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", load: "focus", action: "contact-form" })],
      }),
    );
    await mount(page, withAction, EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.params?.action)).toBe("contact-form");
  });

  test("reports an action outside Cloudflare's charset and forwards it regardless", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await serveScript(page);
    const badAction = await render(
      jsx("form", {
        id: "form",
        children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", load: "focus", action: "contact form!" })],
      }),
    );
    await mount(page, badAction, EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.params?.action)).toBe("contact form!");
    expect(warnings).toEqual([
      `[turnstile] action "contact form!" is outside Cloudflare's ${TURNSTILE_ACTION_PATTERN.source}; it is forwarded anyway and may be refused`,
    ]);
  });

  test("passes no action at all when the widget names none, leaving the token unscoped", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => "action" in (window.turnstileCalls.params ?? {}))).toBe(false);
  });

  test("renders with the customer data the token is minted with, under Cloudflare's camelCase spelling", async ({ page }) => {
    await serveScript(page);
    const withCData = await render(
      jsx("form", {
        id: "form",
        children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", load: "focus", cData: "order-4821" })],
      }),
    );
    await mount(page, withCData, EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.params?.cData)).toBe("order-4821");
  });

  test("reports a cData outside Cloudflare's charset and forwards it regardless", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await serveScript(page);
    const badCData = await render(
      jsx("form", {
        id: "form",
        children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", load: "focus", cData: "order 4821!" })],
      }),
    );
    await mount(page, badCData, EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.params?.cData)).toBe("order 4821!");
    expect(warnings).toEqual([
      `[turnstile] cData "order 4821!" is outside Cloudflare's ${TURNSTILE_CDATA_PATTERN.source}; it is forwarded anyway and may be refused`,
    ]);
  });

  test("passes no cData at all when the widget names none", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => "cData" in (window.turnstileCalls.params ?? {}))).toBe(false);
  });

  test("renders with the response field name under Cloudflare's hyphenated spelling", async ({ page }) => {
    await serveScript(page);
    const named = await render(
      jsx("form", {
        id: "form",
        children: [
          jsx("input", { id: "field", name: "email" }),
          Turnstile({ siteKey: "site-key", load: "focus", responseFieldName: "cf-turnstile-signup" }),
        ],
      }),
    );
    await mount(page, named, EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.params?.["response-field-name"])).toBe("cf-turnstile-signup");
  });

  test("passes no response field name at all when the widget names none, leaving Cloudflare's default", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => "response-field-name" in (window.turnstileCalls.params ?? {}))).toBe(false);
  });

  test("renders with the pinned language and the iframe tabindex the widget declared", async ({ page }) => {
    await serveScript(page);
    const localized = await render(
      jsx("form", {
        id: "form",
        children: [jsx("input", { id: "field", name: "email" }), Turnstile({ siteKey: "site-key", load: "focus", language: "en-US", tabindex: 3 })],
      }),
    );
    await mount(page, localized, EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    // A number, not the attribute's string: Cloudflare reads `tabindex` as the iframe's own.
    expect(
      await page.evaluate(() => ({ language: window.turnstileCalls.params?.language, tabindex: window.turnstileCalls.params?.tabindex })),
    ).toEqual({ language: "en-US", tabindex: 3 });
  });

  test("passes neither language nor tabindex when the widget declares neither", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => ["language", "tabindex"].filter((key) => key in (window.turnstileCalls.params ?? {})))).toEqual([]);
  });

  test("renders with the dark theme when <html> carries the dark class", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.renders[0]?.theme)).toBe("dark");
  });

  test("re-renders in the new theme when the class flips before any token exists", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    await page.evaluate(() => document.documentElement.classList.add("dark"));

    await expect.poll(() => page.evaluate(() => window.turnstileCalls.renders.map((each) => each.theme))).toEqual(["light", "dark"]);
    expect(await page.evaluate(() => window.turnstileCalls.removes)).toBe(1);
  });

  test("keeps a solved token rather than spending a second challenge on a color", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);
    await completeChallenge(page);

    await addRootClass(page, "dark");

    expect(await page.evaluate(() => ({ renders: window.turnstileCalls.renders.length, removes: window.turnstileCalls.removes }))).toEqual({
      renders: 1,
      removes: 0,
    });
  });

  test("ignores a class mutation that leaves the theme where it was", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    await addRootClass(page, "has-sidebar");

    expect(await page.evaluate(() => window.turnstileCalls.renders.length)).toBe(1);
  });

  test("stops watching the theme once the controller is disposed", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    await page.evaluate(() => window.turnstileCleanup?.());
    await addRootClass(page, "dark");

    expect(await page.evaluate(() => window.turnstileCalls.renders.length)).toBe(1);
  });
});

test.describe("mountTurnstile — the engaged field keeps focus", () => {
  test("restores focus to the field whose own focus triggered the load", async ({ page }) => {
    await serveScript(page, "steals-focus");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);

    // A real focus, not a synthetic `focusin`: the steal only reproduces when the browser is
    // actually holding focus on the field the user clicked into.
    await page.locator("#field").focus();
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => document.activeElement?.id)).toBe("field");
    await page.locator("#field").pressSequentially("typed@example.com");
    expect(await page.locator("#field").inputValue()).toBe("typed@example.com");
  });
});

test.describe("mountTurnstile — the post-render focus guard", () => {
  const focusState = (page: Page) => page.evaluate(() => ({ acts: window.turnstileFocusActs ?? [], focused: document.activeElement?.id ?? null }));

  const renderCount = (page: Page) => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0);

  test("restores focus when the widget grabs it a tick after render returned", async ({ page }) => {
    await serveScript(page, "steals-focus-async");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);

    await page.locator("#field").focus();

    await expect.poll(() => focusState(page)).toEqual({ acts: ["stole"], focused: "field" });
  });

  test("restores focus when the widget asynchronously drops it onto the body", async ({ page }) => {
    await serveScript(page, "blurs-focus-async");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);

    await page.locator("#field").focus();

    await expect.poll(() => focusState(page)).toEqual({ acts: ["blurred"], focused: "field" });
  });

  test("honors a deliberate move to another field and stays armed", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await twoFieldFormMarkup(), EXPOSE);
    await countTimerFirings(page);
    await mountController(page);
    await page.locator("#field").focus();
    await expect.poll(() => renderCount(page)).toBe(1);

    await page.locator("#field-b").focus();
    await page.clock.fastForward(10);

    expect(await timersAt(page, 0)).toEqual({ scheduled: 1, fired: 1 });
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("field-b");
    expect(await timersAt(page, TURNSTILE_FOCUS_GUARD_MS)).toEqual({ scheduled: 1, fired: 0 });
  });

  test("honors a deliberate move made after the guard window has closed", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await twoFieldFormMarkup(), EXPOSE);
    await countTimerFirings(page);
    await mountController(page);
    await page.locator("#field").focus();
    await expect.poll(() => renderCount(page)).toBe(1);

    await page.clock.fastForward(TURNSTILE_FOCUS_GUARD_MS + 1000);
    expect(await timersAt(page, TURNSTILE_FOCUS_GUARD_MS)).toEqual({ scheduled: 1, fired: 1 });

    await page.locator("#field-b").focus();
    await page.clock.fastForward(10);

    expect(await page.evaluate(() => document.activeElement?.id)).toBe("field-b");
  });

  test("restores to the field the user moved to, not the one that triggered the load", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "steals-focus-async");
    await mount(page, await twoFieldFormMarkup(), EXPOSE);
    await mountController(page);
    await page.locator("#field").focus();
    await expect.poll(() => renderCount(page)).toBe(1);

    await page.locator("#field-b").focus();
    await page.clock.fastForward(10);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("field-b");

    await page.clock.fastForward(100);
    await page.clock.fastForward(10);

    await expect.poll(() => focusState(page)).toEqual({ acts: ["stole"], focused: "field-b" });
  });

  test("leaves a grab arriving after the guard window with the widget", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "steals-focus-late");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await page.locator("#field").focus();
    await expect.poll(() => renderCount(page)).toBe(1);

    await page.clock.fastForward(TURNSTILE_FOCUS_GUARD_MS + 1100);
    await page.clock.fastForward(10);

    await expect.poll(() => focusState(page)).toEqual({ acts: ["stole"], focused: "widget-inner" });
  });

  test("cleanup disarms the guard before its window elapses", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await countTimerFirings(page);
    await mountController(page);
    await page.locator("#field").focus();
    await expect.poll(() => renderCount(page)).toBe(1);
    expect(await timersAt(page, TURNSTILE_FOCUS_GUARD_MS)).toEqual({ scheduled: 1, fired: 0 });

    await page.evaluate(() => window.turnstileCleanup?.());
    await page.clock.fastForward(TURNSTILE_FOCUS_GUARD_MS + 1000);

    expect(await timersAt(page, TURNSTILE_FOCUS_GUARD_MS)).toEqual({ scheduled: 1, fired: 0 });
  });

  test("guards an eager render that landed with the body focused", async ({ page }) => {
    await serveScript(page, "steals-focus-on-cue");
    await mount(page, await formMarkup("eager"), EXPOSE);
    await mountController(page);
    await expect.poll(() => renderCount(page)).toBe(1);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");

    await page.locator("#field").focus();
    await page.evaluate(() => window.turnstileSteal?.());

    await expect.poll(() => focusState(page)).toEqual({ acts: ["stole"], focused: "field" });
  });

  test("honors a click into the widget once the guard has spent its one restore", async ({ page }) => {
    await serveScript(page, "steals-focus-async");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await page.locator("#field").focus();
    await expect.poll(() => focusState(page)).toEqual({ acts: ["stole"], focused: "field" });

    await page.locator("#widget-inner").focus();

    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("widget-inner");
  });
});

test.describe("mountTurnstile — the reset is scoped to the form's own submission", () => {
  const finallyRequest = (page: Page, options: { status?: number; from?: string }) =>
    page.evaluate(({ status, from }) => {
      const field = document.querySelector<HTMLInputElement>("#field");
      if (field) field.value = "typed@example.com";
      const elt = document.querySelector(from ?? "#form");
      elt?.dispatchEvent(new CustomEvent("htmx:finally:request", { detail: { ctx: { sourceElement: elt, response: { status } } }, bubbles: true }));
      return { resets: window.turnstileCalls.resets, value: field?.value };
    }, options);

  test("resets and clears the form when the form itself issued the request", async ({ page }) => {
    await serveScript(page);
    await mount(page, await htmxFormMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await finallyRequest(page, { status: 200 })).toEqual({ resets: 1, value: "" });
  });

  test("leaves the token and the fields alone for a request the form merely triggered", async ({ page }) => {
    await serveScript(page);
    await mount(page, await htmxFormMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await finallyRequest(page, { status: 200, from: "#field" })).toEqual({ resets: 0, value: "typed@example.com" });
  });

  test("takes a submit control's request as the form's own when the form declares no verb", async ({ page }) => {
    await serveScript(page);
    await mount(page, await controlSubmissionMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await finallyRequest(page, { status: 200, from: "#submit" })).toEqual({ resets: 1, value: "" });
  });

  test("leaves a non-submit control's own request alone when the form declares no verb", async ({ page }) => {
    await serveScript(page);
    await mount(page, await controlSubmissionMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await finallyRequest(page, { status: 200, from: "#reshape" })).toEqual({ resets: 0, value: "typed@example.com" });
  });
});

test.describe("mountTurnstile — token lifecycle", () => {
  test("resets the token after every submission, clearing the form only on success", async ({ page }) => {
    await serveScript(page);
    await mount(page, await htmxFormMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const submissionCompleted = (status: number) =>
      page.evaluate((answered) => {
        const field = document.querySelector<HTMLInputElement>("#field");
        if (field) field.value = "typed@example.com";
        const elt = document.querySelector("#form");
        elt?.dispatchEvent(
          new CustomEvent("htmx:finally:request", { detail: { ctx: { sourceElement: elt, response: { status: answered } } }, bubbles: true }),
        );
        return { resets: window.turnstileCalls.resets, value: field?.value };
      }, status);

    expect(await submissionCompleted(200)).toEqual({ resets: 1, value: "" });
    expect(await submissionCompleted(422)).toEqual({ resets: 2, value: "typed@example.com" });
  });

  test("wires no expiry or timeout reset, leaving both refreshes to Cloudflare's own defaults", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await callbackKeys(page)).toEqual([
      "after-interactive-callback",
      "before-interactive-callback",
      "error-callback",
      "unsupported-callback",
    ]);
  });
});

test.describe("mountTurnstile — fails visible", () => {
  test("reveals the fallback when the script request fails", async ({ page }) => {
    await serveScript(page, "abort");
    await mount(page, await formMarkup(), EXPOSE);
    await seedRecorder(page);
    await mountController(page);
    await engage(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
  });

  test("requests the script again on the next mount after a failed load, whether the first controller saw the failure or not", async ({ page }) => {
    let requests = 0;
    await page.route(`${TURNSTILE_SCRIPT_SRC}**`, (route) => {
      requests += 1;
      return requests < 3 ? route.abort() : route.fulfill({ contentType: "text/javascript", body: FAKE_SCRIPT });
    });
    await mount(page, await formMarkup("eager"), EXPOSE);

    await mountController(page);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    await page.evaluate(() => {
      const { mountTurnstile } = window.forgeTurnstile;
      const form = document.querySelector<HTMLElement>("#form") as HTMLElement;
      window.turnstileCleanup?.();
      mountTurnstile(form)();
    });
    await expect.poll(() => scriptCount(page)).toBe(0);
    await mountController(page);

    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);
    expect(requests).toBe(3);
  });

  test("reveals the fallback when the script never answers within the timeout budget", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "hang");
    await mount(page, await formMarkup(), EXPOSE);
    await seedRecorder(page);
    await mountController(page);
    await engage(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    await page.clock.fastForward(TURNSTILE_SCRIPT_TIMEOUT_MS);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
  });

  test("reveals the fallback when a pre-existing script never defines the API", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "hang");
    await mount(page, await formMarkup(), EXPOSE);
    await seedRecorder(page);

    await page.evaluate((src) => {
      const script = document.createElement("script");
      script.src = src;
      document.head.appendChild(script);
    }, TURNSTILE_SCRIPT_SRC);

    await mountController(page);
    await engage(page);
    expect(await scriptCount(page)).toBe(1);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    await page.clock.fastForward(TURNSTILE_SCRIPT_TIMEOUT_MS);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
  });

  test("keeps the fallback hidden after a widget renders off the poll rather than the load event", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "hang");
    await mount(page, await formMarkup(), EXPOSE);
    await seedRecorder(page);

    await page.evaluate((src) => {
      const script = document.createElement("script");
      script.src = src;
      document.head.appendChild(script);
    }, TURNSTILE_SCRIPT_SRC);

    await mountController(page);
    await engage(page);
    expect(await scriptCount(page)).toBe(1);

    await page.clock.fastForward(300);
    await page.addScriptTag({ content: FAKE_SCRIPT });
    await page.clock.fastForward(100);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    await page.clock.fastForward(TURNSTILE_SCRIPT_TIMEOUT_MS);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    expect(await page.evaluate(() => window.turnstileCalls.renders.length)).toBe(1);
  });

  test("reveals the fallback when Turnstile's error-callback fires, reporting the code and claiming the error", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    // Non-falsy, which is what stops Cloudflare logging a second warning of its own.
    expect(await fireCallback(page, "error-callback", 300010)).toBe(true);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(warnings).toEqual(["[turnstile] challenge error 300010"]);
    await expect(page.locator(`[data-slot='${ANNOUNCER_REGION_SLOTS.assertive}']`)).toHaveText(LABEL_DEFAULTS.turnstileFallback);
  });

  test("takes the fallback back down when a retried challenge succeeds", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    // Twice, because `retry: auto` invokes the callback once per retry for one underlying fault.
    await fireCallback(page, "error-callback", 300010);
    await fireCallback(page, "error-callback", 300010);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(await page.locator("[data-ref='turnstile-fallback']").count()).toBe(1);

    await completeChallenge(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
  });

  test("names browser support, not blockers, when Turnstile cannot run at all", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    await fireCallback(page, "unsupported-callback");

    await expect(page.locator("[data-ref='turnstile-unsupported']")).toBeVisible();
    await expect(page.locator("[data-ref='turnstile-unsupported']")).toHaveText(
      "This browser cannot run the security challenge. Please try again in a current version of Chrome, Edge, Firefox or Safari.",
    );
    await expect(page.locator(`[data-slot='${ANNOUNCER_REGION_SLOTS.assertive}']`)).toHaveText(LABEL_DEFAULTS.turnstileUnsupported);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
  });

  test("reports a render that throws instead of swallowing it, and shows the fallback", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await serveScript(page, "throws-on-render");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(warnings.map((text) => text.split(";")[0])).toEqual(["[turnstile] turnstile.render() threw"]);
  });

  test("under the default challenge='render' the submit affordance is never gated on the challenge", async ({ page }) => {
    await serveScript(page, "abort");
    const html = await render(
      jsx("form", {
        id: "form",
        children: [
          jsx("input", { id: "field", name: "email" }),
          Turnstile({ siteKey: "site-key" }),
          jsx("button", { id: "submit", type: "submit", children: "Send" }),
        ],
      }),
    );
    await mount(page, html, EXPOSE);
    await seedRecorder(page);
    await mountController(page);
    await engage(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    await expect(page.locator("#submit")).toBeEnabled();
  });
});

test.describe("mountTurnstile — the challenge runs at submit under challenge='submit'", () => {
  const rendered = (page: Page) => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0);

  test("renders in execute mode and runs no challenge until the press", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup({ appearance: "interaction-only" }), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    expect(await page.evaluate(() => window.turnstileCalls.params?.execution)).toBe("execute");
    expect(await page.evaluate(() => window.turnstileCalls.params?.appearance)).toBe("interaction-only");
    expect(await page.evaluate(() => window.turnstileCalls.executes)).toBe(0);
    expect(await page.evaluate(() => document.querySelector("[name='cf-turnstile-response']"))).toBe(null);
  });

  test("holds the press, runs one challenge, and issues the request once the token exists", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    expect(await pressSubmit(page)).toEqual({ prevented: true, executes: 1 });
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: true, busy: "true", token: null });

    await completeChallenge(page);

    expect(await submitState(page)).toEqual({ replayed: ["submit"], executes: 1, disabled: false, busy: null, token: "token-1" });
  });

  test("leaves keyboard focus on the submitter it holds, which a native disabled would drop to the page", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await page.focus("#submit");

    await pressSubmit(page, { submitter: "#submit" });

    expect(
      await page.evaluate(() => ({ focused: document.activeElement?.id, native: document.querySelector<HTMLButtonElement>("#submit")?.disabled })),
    ).toEqual({ focused: "submit", native: false });
  });

  test("keeps a held challenge through a theme flip, and answers the press once the token exists", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    await pressSubmit(page);
    await addRootClass(page, "dark");

    expect(await page.evaluate(() => ({ renders: window.turnstileCalls.renders.length, removes: window.turnstileCalls.removes }))).toEqual({
      renders: 1,
      removes: 0,
    });
    await completeChallenge(page);
    expect(await submitState(page)).toEqual({ replayed: ["submit"], executes: 1, disabled: false, busy: null, token: "token-1" });
  });

  test("spends no second challenge on a re-press of the same button, reporting the press it displaced", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    await pressSubmit(page);
    expect(await pressSubmit(page)).toEqual({ prevented: true, executes: 1 });
    expect(await abandonments(page)).toEqual([{ reason: "superseded", submitter: "submit" }]);

    await completeChallenge(page);

    expect(await submitState(page)).toEqual({ replayed: ["submit"], executes: 1, disabled: false, busy: null, token: "token-1" });
  });

  test("answers the press that displaced the first, never the earlier control's request", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup({ second: true }), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    await pressSubmit(page);
    expect(await pressSubmit(page, { submitter: "#preview" })).toEqual({ prevented: true, executes: 1 });

    expect(await abandonments(page)).toEqual([{ reason: "superseded", submitter: "submit" }]);
    expect(await buttonState(page, "#submit")).toEqual({ disabled: false, busy: null });
    expect(await buttonState(page, "#preview")).toEqual({ disabled: true, busy: "true" });

    await completeChallenge(page);

    expect(await page.evaluate(() => window.turnstileReplayed)).toEqual(["preview"]);
  });

  test("a failed challenge reveals the fallback, issues nothing, and leaves the button pressable", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await fireCallback(page, "error-callback", 300010);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    // No reset of its own: `retry` defaults to `auto`, so Cloudflare is already retrying, and a
    // second `reset()` would spend a further challenge on top of the one it re-presented.
    expect(await page.evaluate(() => window.turnstileCalls.resets)).toBe(0);
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });
    expect(await abandonments(page)).toEqual([{ reason: "error", submitter: "submit" }]);
  });

  test("reports the press a browser Turnstile cannot run at all drops", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await fireCallback(page, "unsupported-callback");

    await expect(page.locator("[data-ref='turnstile-unsupported']")).toBeVisible();
    expect(await abandonments(page)).toEqual([{ reason: "unsupported", submitter: "submit" }]);
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });
  });

  test("lets a press through unheld once the widget has errored, rather than holding it for the full budget", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    await fireCallback(page, "error-callback", 300010);

    expect(await pressSubmit(page)).toEqual({ prevented: false, executes: 0 });
    expect(await submitState(page)).toEqual({ replayed: [], executes: 0, disabled: false, busy: null, token: null });
  });

  test("stands down the execute budget and the busy state while an interactive challenge is up", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await fireCallback(page, "before-interactive-callback");
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });

    await page.clock.fastForward(TURNSTILE_EXECUTE_TIMEOUT_MS * 2);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });

    await fireCallback(page, "after-interactive-callback");
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: true, busy: "true", token: null });

    await completeChallenge(page);
    expect(await submitState(page)).toEqual({ replayed: ["submit"], executes: 1, disabled: false, busy: null, token: "token-1" });
  });

  test("ends an interactive challenge the visitor abandoned, at the human-scale ceiling", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup({ appearance: "interaction-only" }), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await fireCallback(page, "before-interactive-callback");
    await page.clock.fastForward(TURNSTILE_EXECUTE_TIMEOUT_MS * 2);
    expect(await abandonments(page)).toEqual([]);
    await expect(page.locator("#submit")).toBeEnabled();

    await page.clock.fastForward(TURNSTILE_INTERACTIVE_TIMEOUT_MS);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(await abandonments(page)).toEqual([{ reason: "interactive-timeout", submitter: "submit" }]);
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });
  });

  test("keeps the human-scale ceiling for a press made while the interactive challenge is still up", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup({ appearance: "interaction-only" }), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await fireCallback(page, "before-interactive-callback");
    await pressSubmit(page);
    await page.clock.fastForward(TURNSTILE_EXECUTE_TIMEOUT_MS * 2);

    expect(await abandonments(page)).toEqual([{ reason: "superseded", submitter: "submit" }]);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();

    await fireCallback(page, "after-interactive-callback");
    await completeChallenge(page);

    expect(await submitState(page)).toEqual({ replayed: ["submit"], executes: 1, disabled: false, busy: null, token: "token-1" });
  });

  test("re-arms the budget after an interactive challenge, so an abandoned one still ends", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await fireCallback(page, "before-interactive-callback");
    await fireCallback(page, "after-interactive-callback");
    await page.clock.fastForward(TURNSTILE_EXECUTE_TIMEOUT_MS);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });
  });

  test("releases the press as a failure when the challenge never answers within the budget", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    await page.clock.fastForward(TURNSTILE_EXECUTE_TIMEOUT_MS);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });
    expect(await abandonments(page)).toEqual([{ reason: "timeout", submitter: "submit" }]);
  });

  test("lets a press through unheld when the script never loaded, leaving the refusal to the server", async ({ page }) => {
    await serveScript(page, "abort");
    await mount(page, await submitModeMarkup(), EXPOSE);
    await seedRecorder(page);
    await mountController(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(await pressSubmit(page)).toEqual({ prevented: false, executes: 0 });
    await expect(page.locator("#submit")).toBeEnabled();
  });

  test("resets after the form's own submission, so the next press executes a fresh challenge", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    await pressSubmit(page);
    await completeChallenge(page);
    await page.evaluate(() => {
      const elt = document.querySelector("#form");
      elt?.dispatchEvent(
        new CustomEvent("htmx:finally:request", { detail: { ctx: { sourceElement: elt, response: { status: 200 } } }, bubbles: true }),
      );
    });
    expect(await page.evaluate(() => window.turnstileCalls.resets)).toBe(1);

    expect(await pressSubmit(page)).toEqual({ prevented: true, executes: 2 });
  });

  test("cleanup while a press is held drops it rather than issuing from a detached form", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);
    await pressSubmit(page);

    await page.evaluate(() => window.turnstileCleanup?.());
    await page.clock.fastForward(TURNSTILE_EXECUTE_TIMEOUT_MS);

    expect(await submitState(page)).toEqual({ replayed: [], executes: 1, disabled: false, busy: null, token: null });
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    expect(await abandonments(page)).toEqual([]);
  });

  test("refuses the mode on a native form, reporting it and rendering the challenge instead", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await serveScript(page);
    await mount(page, await submitModeMarkup({ htmx: false }), EXPOSE);
    await mountController(page);
    await expect.poll(() => rendered(page)).toBe(1);

    expect(warnings.filter((warning) => /\[turnstile\]/.test(warning))).toEqual([
      '[turnstile] challenge="submit" needs an htmx submission on the form; falling back to challenge="render"',
    ]);
    expect(await page.evaluate(() => "execution" in (window.turnstileCalls.params ?? {}))).toBe(false);
    expect(await pressSubmit(page)).toEqual({ prevented: false, executes: 0 });
  });

  test("under the default challenge='render' a press is neither held nor executed", async ({ page }) => {
    await serveScript(page);
    await mount(page, await htmxFormMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await pressSubmit(page)).toEqual({ prevented: false, executes: 0 });
    expect(await page.evaluate(() => "execution" in (window.turnstileCalls.params ?? {}))).toBe(false);
  });
});

test.describe("mountTurnstile — challenge='submit' against real htmx", { tag: "@cross-engine" }, () => {
  const EXPOSE_HTMX = { expose: { forgeTurnstile: "./ui/client/turnstile", forgeHtmx: "./ui/client/htmx" } };

  async function mountUnderHtmx(page: Page, markup: string): Promise<string[]> {
    const posts: string[] = [];
    await serveScript(page);
    await mount(page, markup, EXPOSE_HTMX);
    await page.route("http://forge.test/contact", (route) => {
      posts.push(route.request().postData() ?? "");
      return route.fulfill({ status: 200, contentType: "text/html", body: "" });
    });
    await mountController(page);
    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);
    return posts;
  }

  const executes = (page: Page) => page.evaluate(() => window.turnstileCalls.executes);

  test("spends no challenge and sends nothing for an invalid required form", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup({ required: true }));

    await page.locator("#submit").click();
    await page.waitForTimeout(50);

    expect({ executes: await executes(page), posts }).toEqual({ executes: 0, posts: [] });
  });

  test("holds a valid press with no request, then sends exactly one POST carrying the token and the pressed button", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup());
    await page.locator("#field").fill("typed@example.com");

    await page.locator("#submit").click();
    await expect.poll(() => executes(page)).toBe(1);
    expect(await buttonState(page, "#submit")).toEqual({ disabled: true, busy: "true" });
    expect(posts).toEqual([]);

    await completeChallenge(page);
    await expect.poll(() => page.evaluate(() => window.turnstileCalls.resets)).toBe(1);

    expect(posts).toHaveLength(1);
    const body = new URLSearchParams(posts[0]);
    expect({ token: body.get("cf-turnstile-response"), intent: body.get("intent"), email: body.get("email") }).toEqual({
      token: "token-1",
      intent: "send",
      email: "typed@example.com",
    });
  });

  test("replays a press Turnstile answers inside execute() itself, sending one POST with the token", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup());
    await page.evaluate(() => {
      const api = window.turnstile;
      if (!api) throw new Error("the Turnstile stub is not installed");
      api.execute = () => {
        window.turnstileCalls.executes += 1;
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = "cf-turnstile-response";
        input.value = "token-1";
        document.querySelector("[data-ref='turnstile']")?.appendChild(input);
        ((window.turnstileCalls.params ?? {}).callback as (token: string) => void)("token-1");
      };
    });
    await page.locator("#field").fill("typed@example.com");
    await page.locator("#submit").click();
    await expect.poll(() => posts.length).toBe(1);
    expect(new URLSearchParams(posts[0]).get("cf-turnstile-response")).toBe("token-1");
    expect(await executes(page)).toBe(1);
  });

  test("resets the form once the replayed submission is answered 200", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup());
    await page.locator("#field").fill("typed@example.com");

    await page.locator("#submit").click();
    await expect.poll(() => executes(page)).toBe(1);
    await completeChallenge(page);

    await expect.poll(() => posts.length).toBe(1);
    await expect(page.locator("#field")).toHaveValue("");
  });

  test("holds an invalid press on a novalidate form, where htmx sends the request either way", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup({ required: true, novalidate: true }));

    await page.locator("#submit").click();
    await expect.poll(() => executes(page)).toBe(1);
    expect(posts).toEqual([]);

    await completeChallenge(page);

    await expect.poll(() => posts.length).toBe(1);
    expect(new URLSearchParams(posts[0]).get("cf-turnstile-response")).toBe("token-1");
  });

  test("holds an invalid press issued by the button, which htmx does not validate, and replays it as a click", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup({ required: true, onButton: true }));

    await page.locator("#submit").click();
    await expect.poll(() => executes(page)).toBe(1);
    expect(posts).toEqual([]);

    await completeChallenge(page);

    await expect.poll(() => posts.length).toBe(1);
    expect(new URLSearchParams(posts[0]).get("cf-turnstile-response")).toBe("token-1");
  });

  test("holds an invalid press the control waived validation for with formnovalidate", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup({ required: true, formNoValidate: true }));

    await page.locator("#submit").click();

    await expect.poll(() => executes(page)).toBe(1);
    expect(posts).toEqual([]);
  });

  test("recognizes an hx-action form: no false warning, the press is held, one POST carries the token, and the widget resets", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.text().startsWith("[turnstile]")) warnings.push(message.text());
    });
    const posts = await mountUnderHtmx(page, await submitModeMarkup({ hxAction: true }));
    await page.locator("#field").fill("typed@example.com");

    await page.locator("#submit").click();
    await expect.poll(() => executes(page)).toBe(1);
    expect(posts).toEqual([]);

    await completeChallenge(page);
    await expect.poll(() => page.evaluate(() => window.turnstileCalls.resets)).toBe(1);

    expect(posts).toHaveLength(1);
    expect(new URLSearchParams(posts[0]).get("cf-turnstile-response")).toBe("token-1");
    await expect(page.locator("#field")).toHaveValue("");
    expect(warnings).toEqual([]);
  });

  test("spends no challenge on a button-issued press that asks htmx to validate", async ({ page }) => {
    const posts = await mountUnderHtmx(page, await submitModeMarkup({ required: true, onButton: true, validateAttr: true }));

    await page.locator("#submit").click();
    await page.waitForTimeout(50);
    expect({ executes: await executes(page), posts }).toEqual({ executes: 0, posts: [] });

    await page.locator("#field").fill("typed@example.com");
    await page.locator("#submit").click();

    await expect.poll(() => executes(page)).toBe(1);
    expect(posts).toEqual([]);
  });
});

test.describe("mountTurnstile — a refused submission morphed over the form by real htmx", { tag: "@cross-engine" }, () => {
  for (const challenge of ["render", "submit"] as const) {
    for (const swap of ["innerMorph", "outerMorph"] as const) {
      test(`keeps the widget and its token field under challenge='${challenge}' and ${swap}`, async ({ page }) => {
        const posts: string[] = [];
        const refused = await morphedFormMarkup(challenge, swap, "Enter another address");
        await serveScript(page, "issues-tokens");
        await mount(page, await morphedFormMarkup(challenge, swap), {
          expose: { forgeTurnstile: "./ui/client/turnstile", forgeHtmx: "./ui/client/htmx" },
        });
        await page.route("http://forge.test/contact", (route) => {
          posts.push(route.request().postData() ?? "");
          return route.fulfill({ status: 422, contentType: "text/html", body: refused });
        });
        await mountController(page);
        const calls = () =>
          page.evaluate(() => ({ renders: window.turnstileCalls?.renders.length ?? 0, resets: window.turnstileCalls?.resets ?? 0 }));
        await expect.poll(calls).toEqual({ renders: 1, resets: 0 });

        await page.locator("#submit").click();
        await expect(page.locator("#refusal")).toHaveText("Enter another address");
        await expect.poll(calls).toEqual({ renders: 1, resets: 1 });

        await page.locator("#submit").click();
        await expect.poll(() => posts.length).toBe(2);

        expect(posts.map((post) => new URLSearchParams(post).get("cf-turnstile-response"))).toEqual(["token-1", "token-2"]);
      });
    }

    test(`disposes the controller whose root became an inserted <div> under challenge='${challenge}'`, async ({ page }) => {
      const posts: string[] = [];
      const refused = await morphedFormMarkup(challenge, "innerMorph", "Enter another address", { alert: true });
      await serveScript(page, "issues-tokens");
      await mount(page, await morphedFormMarkup(challenge, "innerMorph"), {
        expose: { forgeCoreClient: "./ui/core/client", forgeResume: "./ui/client/resume", forgeHtmx: "./ui/client/htmx" },
      });
      await page.route("http://forge.test/contact", (route) => {
        posts.push(route.request().postData() ?? "");
        return route.fulfill({ status: 422, contentType: "text/html", body: refused });
      });
      await page.evaluate(() => window.forgeResume.resume());
      const calls = () =>
        page.evaluate(() => {
          const { renders, removes, resets } = window.turnstileCalls ?? { renders: [], removes: 0, resets: 0 };
          return { renders: renders.length, removes, resets };
        });
      await expect.poll(calls).toEqual({ renders: 1, removes: 0, resets: 0 });

      await page.locator("#submit").click();
      await expect(page.locator(".alert")).toHaveText("Not sent");
      await expect.poll(calls).toEqual({ renders: 2, removes: 1, resets: 1 });

      await page.locator("#submit").click();
      await expect.poll(calls).toEqual({ renders: 2, removes: 1, resets: 2 });

      const tokensIssuedBySecondPost = challenge === "render" ? 3 : 2;
      expect(posts.map((post) => new URLSearchParams(post).get("cf-turnstile-response"))).toEqual(["token-1", `token-${tokensIssuedBySecondPost}`]);
    });
  }
});

function reservedBoxMarkup(): Promise<string> {
  return render(
    jsx("form", {
      id: "form",
      children: [
        jsx("input", { id: "field", name: "email" }),
        Turnstile({ siteKey: "site-key", size: "normal", load: "focus" }),
        jsx("button", { id: "submit", type: "submit", children: "Send" }),
      ],
    }),
  ).then(withCompiledCss);
}

test.describe("mountTurnstile — the reserved box", { tag: "@cross-engine" }, () => {
  const submitTop = (page: Page) => page.evaluate(() => document.querySelector("#submit")?.getBoundingClientRect().top ?? Number.NaN);
  const bottomOf = (page: Page, selector: string) =>
    page.evaluate((one) => document.querySelector(one)?.getBoundingClientRect().bottom ?? Number.NaN, selector);

  async function mountRendered(page: Page): Promise<number> {
    await serveScript(page);
    await mount(page, await reservedBoxMarkup(), EXPOSE);
    await mountController(page);
    const before = await submitTop(page);
    await engage(page);
    await expect.poll(() => page.evaluate(() => window.turnstileCalls?.renders.length ?? 0)).toBe(1);
    return before;
  }

  test("the reserved frame holds the widget's height, so the render moves nothing below it", async ({ page }) => {
    const restingTop = await mountRendered(page);

    expect(Math.abs((await submitTop(page)) - restingTop)).toBeLessThanOrEqual(0.5);
  });

  test("a fallback revealed beside a mounted widget pushes the next control down instead of sliding under it", async ({ page }) => {
    await mountRendered(page);

    await fireCallback(page, "error-callback", 300010);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();

    const top = await submitTop(page);
    expect({
      widget: (await bottomOf(page, "[data-fake-frame]")) <= top + 0.5,
      fallback: (await bottomOf(page, "[data-ref='turnstile-fallback']")) <= top + 0.5,
    }).toEqual({ widget: true, fallback: true });
  });
});

test.describe("the turnstile scope — the capability arrives with the component", () => {
  const resumeOnly = (page: Page) => page.evaluate(() => window.forgeResume.resume());

  test("mounts with no mount call at all, from the widget's own data-scope", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE_SCOPE);

    await resumeOnly(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.renders[0])).toEqual({ sitekey: "site-key", size: "normal", theme: "light" });
  });

  test("a page that renders no widget resumes nothing, loads nothing and reports nothing", async ({ page }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await serveScript(page);
    await mount(page, await render(jsx("form", { id: "form", children: jsx("input", { id: "field" }) })), EXPOSE_SCOPE);

    await resumeOnly(page);
    await engage(page);

    expect(warnings.filter((warning) => /\[turnstile\]/.test(warning))).toEqual([]);
    expect(await scriptCount(page)).toBe(0);
  });

  test("resume teardown disposes the widget the scope mounted", async ({ page }) => {
    await serveScript(page);
    await mount(page, await htmxFormMarkup(), EXPOSE_SCOPE);

    await page.evaluate(() => {
      window.turnstileCleanup = window.forgeResume.resume();
    });
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const after = await page.evaluate(() => {
      window.turnstileCleanup?.();
      const elt = document.querySelector("#form");
      elt?.dispatchEvent(
        new CustomEvent("htmx:finally:request", { detail: { ctx: { sourceElement: elt, response: { status: 200 } } }, bubbles: true }),
      );
      return { removes: window.turnstileCalls.removes, resets: window.turnstileCalls.resets };
    });

    expect(after).toEqual({ removes: 1, resets: 0 });
  });
});

test.describe("mountTurnstile — scoped to the node it is given", () => {
  const engageField = (page: Page, id: string) =>
    page.evaluate((field) => document.querySelector(`#${field}`)?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })), id);

  test("mounts only the widget inside the form it was passed", async ({ page }) => {
    await serveScript(page);
    await mount(page, await twoFormsMarkup(), EXPOSE);
    await page.evaluate(() => {
      window.turnstileCleanup = window.forgeTurnstile.mountTurnstile(document.querySelector("#form") as HTMLElement);
    });

    await engageField(page, "field");
    await engageField(page, "field-b");
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    expect(await page.evaluate(() => window.turnstileCalls.renders)).toEqual([{ sitekey: "key-a", size: "normal", theme: "light" }]);
  });

  test("disposing one form's controller leaves the other form's widget mounted", async ({ page }) => {
    await serveScript(page);
    await mount(page, await twoFormsMarkup(), EXPOSE);
    await page.evaluate(() => {
      window.turnstileCleanup = window.forgeTurnstile.mountTurnstile(document.querySelector("#form") as HTMLElement);
      window.forgeTurnstile.mountTurnstile(document.querySelector("#form-b") as HTMLElement);
    });

    await engageField(page, "field");
    await engageField(page, "field-b");
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 2);
    expect(await page.evaluate(() => window.turnstileCalls.renders.map((entry) => entry.sitekey))).toEqual(["key-a", "key-b"]);

    const after = await page.evaluate(() => {
      window.turnstileCleanup?.();
      for (const selector of ["#form", "#form-b"]) {
        const elt = document.querySelector(selector);
        elt?.dispatchEvent(
          new CustomEvent("htmx:finally:request", { detail: { ctx: { sourceElement: elt, response: { status: 200 } } }, bubbles: true }),
        );
      }
      return { removes: window.turnstileCalls.removes, resets: window.turnstileCalls.resets };
    });

    expect(after).toEqual({ removes: 1, resets: 1 });
  });
});

test.describe("mountTurnstile — lifecycle", () => {
  test("is idempotent for the same widget", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);

    const same = await page.evaluate(() => {
      const form = document.querySelector("#form") as HTMLElement;
      const first = window.forgeTurnstile.mountTurnstile(form);
      const second = window.forgeTurnstile.mountTurnstile(form);
      window.turnstileCleanup = first;
      return first === second;
    });

    expect(same).toBe(true);
  });

  test("cleanup detaches the form listeners and removes the rendered widget", async ({ page }) => {
    await serveScript(page);
    await mount(page, await htmxFormMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const after = await page.evaluate(() => {
      window.turnstileCleanup?.();
      const elt = document.querySelector("#form");
      elt?.dispatchEvent(
        new CustomEvent("htmx:finally:request", { detail: { ctx: { sourceElement: elt, response: { status: 200 } } }, bubbles: true }),
      );
      return { removes: window.turnstileCalls.removes, resets: window.turnstileCalls.resets };
    });

    expect(after).toEqual({ removes: 1, resets: 0 });
  });

  test("a remove that throws still finishes the teardown, leaving the widget remountable", async ({ page }) => {
    await serveScript(page, "throws-on-remove");
    await mount(page, await formMarkup(), EXPOSE);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const remounted = await page.evaluate(() => {
      const form = document.querySelector("#form") as HTMLElement;
      const first = window.turnstileCleanup;
      first?.();
      const second = window.forgeTurnstile.mountTurnstile(form);
      window.turnstileCleanup = second;
      return second !== first;
    });

    expect(remounted).toBe(true);
  });

  test("cleanup while the script is in flight cancels the fallback timeout", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "hang");
    await mount(page, await formMarkup(), EXPOSE);
    await seedRecorder(page);
    await countTimerFirings(page);
    await mountController(page);
    await engage(page);

    await page.evaluate(() => window.turnstileCleanup?.());
    await page.clock.fastForward(TURNSTILE_SCRIPT_TIMEOUT_MS);

    expect(await timersAt(page, TURNSTILE_SCRIPT_TIMEOUT_MS)).toEqual({ scheduled: 1, fired: 0 });

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
  });

  test("cleanup while polling an already-present script stops the poll", async ({ page }) => {
    await page.clock.install();
    await serveScript(page, "hang");
    await mount(page, await formMarkup(), EXPOSE);
    await seedRecorder(page);
    await countTurnstileReads(page);

    await page.evaluate((src) => {
      const script = document.createElement("script");
      script.src = src;
      document.head.appendChild(script);
    }, TURNSTILE_SCRIPT_SRC);

    await mountController(page);
    await engage(page);
    expect(await scriptCount(page)).toBe(1);

    await zeroTurnstileReads(page);
    await page.clock.fastForward(300);
    const polled = await page.evaluate(() => window.forgeTurnstileReads.count);
    expect(polled, "the poll never read `window.turnstile`, so the assertion below is vacuous").toBeGreaterThan(0);

    await page.evaluate(() => window.turnstileCleanup?.());
    await zeroTurnstileReads(page);

    await page.evaluate(() => {
      window.turnstile = {
        render: () => {
          window.turnstileCalls.renders.push({ sitekey: null, size: null, theme: null });
          return "widget-late";
        },
        execute: () => {},
        reset: () => {},
        remove: () => {},
      };
    });
    await page.clock.fastForward(TURNSTILE_SCRIPT_TIMEOUT_MS);

    expect(await page.evaluate(() => window.forgeTurnstileReads.count)).toBe(0);
    expect(await page.evaluate(() => window.turnstileCalls.renders.length)).toBe(0);
  });

  test("returns a no-op cleanup and loads nothing when no widget is present", async ({ page }) => {
    await serveScript(page);
    await mount(page, await render(jsx("form", { id: "form", children: jsx("input", { id: "field" }) })), EXPOSE);

    const threw = await page.evaluate(() => {
      try {
        window.forgeTurnstile.mountTurnstile(document.querySelector("#form") as HTMLElement)();
        return false;
      } catch {
        return true;
      }
    });

    expect(threw).toBe(false);
    expect(await scriptCount(page)).toBe(0);
  });

  test("returns a no-op cleanup when the widget has no enclosing form", async ({ page }) => {
    await serveScript(page);
    await mount(page, await render(Turnstile({ siteKey: "site-key" })), EXPOSE);

    const threw = await page.evaluate(() => {
      try {
        window.forgeTurnstile.mountTurnstile(document.querySelector("[data-ref='turnstile']") as HTMLElement)();
        return false;
      } catch {
        return true;
      }
    });

    expect(threw).toBe(false);
    expect(await scriptCount(page)).toBe(0);
  });
});

test.describe("mountTurnstile — the teardown surface", () => {
  test("gives back every listener it put on the form", async ({ page }) => {
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await recordTeardown(page);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const added = await page.evaluate(() => ({ ...window.turnstileTeardown.listeners }));
    await page.evaluate(() => window.turnstileCleanup?.());
    const left = await page.evaluate(() => ({ ...window.turnstileTeardown.listeners }));

    expect(Object.keys(added).sort()).toEqual(["focusin", "focusout", "htmx:config:request", "htmx:finally:request"]);
    expect(left).toEqual({ focusin: 0, focusout: 0, "htmx:config:request": 0, "htmx:finally:request": 0 });
  });

  test("disconnects the theme observer on dispose", async ({ page }) => {
    await serveScript(page);
    await mount(page, await formMarkup(), EXPOSE);
    await recordTeardown(page);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const before = await page.evaluate(() => window.turnstileTeardown.disconnects);
    await page.evaluate(() => window.turnstileCleanup?.());

    expect({ before, after: await page.evaluate(() => window.turnstileTeardown.disconnects) }).toEqual({ before: 0, after: 1 });
  });

  test("clears the execute budget of a held press on dispose", async ({ page }) => {
    await page.clock.install();
    await serveScript(page);
    await mount(page, await submitModeMarkup(), EXPOSE);
    await recordTeardown(page);
    await mountController(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);
    await pressSubmit(page);

    const budget = await page.evaluate(
      (delay) => window.turnstileTeardown.timers.find((timer) => timer.delay === delay)?.id ?? null,
      TURNSTILE_EXECUTE_TIMEOUT_MS,
    );
    expect(budget).not.toBeNull();

    await page.evaluate(() => window.turnstileCleanup?.());

    expect(await page.evaluate(() => window.turnstileTeardown.cleared)).toContain(budget);
  });

  test("clears the focus-guard settle tick that is still pending at dispose", async ({ page }) => {
    await serveScript(page);
    await mount(page, await twoFieldFormMarkup(), EXPOSE);
    await recordTeardown(page);
    await mountController(page);
    await engage(page);
    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);

    const settle = await page.evaluate(() => {
      const before = window.turnstileTeardown.timers.length;
      document.querySelector("#field-b")?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      const armed = window.turnstileTeardown.timers.slice(before).find((timer) => timer.delay === 0)?.id ?? null;
      window.turnstileCleanup?.();
      return { armed, cleared: window.turnstileTeardown.cleared };
    });

    expect(settle.armed).not.toBeNull();
    expect(settle.cleared).toContain(settle.armed);
  });
});

const TT_ORIGIN = "http://forge.test";

async function openTrustedTypesPage(page: Page, csp: string): Promise<string[]> {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.addInitScript(() => {
    window.turnstileViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.turnstileViolations.push(`${event.violatedDirective} ${event.sample}`);
    });
  });
  const bundle = await bundleModules(EXPOSE.expose);
  const body = `<!doctype html><html><head><script src="/bundle.js"></script></head><body>${await formMarkup("eager")}</body></html>`;
  await serveScript(page);
  await page.route(`${TT_ORIGIN}/**`, (route) => {
    if (new URL(route.request().url()).pathname === "/bundle.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
    return route.fulfill({ contentType: "text/html", headers: { "Content-Security-Policy": csp }, body });
  });
  await page.goto(`${TT_ORIGIN}/`);
  await page.waitForFunction(() => "forgeTurnstile" in window);
  return consoleErrors;
}

test.describe("mountTurnstile — under an enforcing Trusted Types CSP", () => {
  test("loads the script through its named policy and renders, with no violation", async ({ page }) => {
    await openTrustedTypesPage(
      page,
      `require-trusted-types-for 'script'; trusted-types ${HTMX_TRUSTED_TYPES_POLICY} ${TURNSTILE_TRUSTED_TYPES_POLICY}`,
    );
    await mountController(page);

    await page.waitForFunction(() => window.turnstileCalls?.renders.length === 1);
    expect(await scriptCount(page)).toBe(1);
    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeHidden();
    expect(await page.evaluate(() => window.turnstileViolations)).toEqual([]);
  });

  test("reveals the fallback and names the policy when the CSP leaves it out", async ({ page }) => {
    const consoleErrors = await openTrustedTypesPage(page, `require-trusted-types-for 'script'; trusted-types ${HTMX_TRUSTED_TYPES_POLICY}`);
    await mountController(page);

    await expect(page.locator("[data-ref='turnstile-fallback']")).toBeVisible();
    expect(await scriptCount(page)).toBe(0);
    expect(consoleErrors.some((text) => text.includes(TURNSTILE_TRUSTED_TYPES_POLICY) && text.includes("trusted-types"))).toBe(true);
  });
});
