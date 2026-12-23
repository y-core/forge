import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Mock } from "bun:test";

import { ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import {
  TURNSTILE,
  TURNSTILE_ABANDONED_EVENT,
  TURNSTILE_ATTRS,
  TURNSTILE_CHALLENGE_ON_SUBMIT,
  TURNSTILE_LOAD_ON_FOCUS,
  TURNSTILE_SCRIPT_URL,
  TURNSTILE_TRUSTED_TYPES_POLICY,
} from "../contracts/turnstile-contract";
import type { TurnstileAbandonedDetail } from "../contracts/types";
import { announce } from "./announce";
import { FakeDocument, FakeElement, FakeEvent, createFakeTree } from "./dom.fixture";
import { assignTurnstileScriptSrc, findWidget, hasTurnstileApi, hasHtmxSubmission, mountTurnstile, restoreFocus } from "./turnstile";

const win = (turnstile?: unknown) => ({ turnstile }) as unknown as Window;

describe("hasTurnstileApi", () => {
  it("is true only for an object that can actually render", () => {
    expect(hasTurnstileApi(win({ render: () => "widget-1" }))).toBe(true);
  });

  it("is false when nothing has been assigned", () => {
    expect(hasTurnstileApi(win())).toBe(false);
  });

  it("is false for an element the DOM exposed under the name", () => {
    const { el } = createFakeTree();
    expect(hasTurnstileApi(win(el("DIV", { id: "turnstile" })))).toBe(false);
  });

  it("is false when render is present but is not callable", () => {
    expect(hasTurnstileApi(win({ render: "yes" }))).toBe(false);
  });
});

describe("findWidget", () => {
  it("reports the root when the root is itself the widget", () => {
    const { el } = createFakeTree();
    const root = el("DIV", { "data-ref": TURNSTILE.widget });
    expect(findWidget(root as unknown as HTMLElement)).toBe(root as unknown as HTMLElement);
  });

  it("reports a widget below the root", () => {
    const { el } = createFakeTree();
    const root = el();
    const widget = el("DIV", { "data-ref": TURNSTILE.widget });
    root.append(el(), widget);
    expect(findWidget(root as unknown as HTMLElement)).toBe(widget as unknown as HTMLElement);
  });

  it("reports null when the tree holds no widget", () => {
    const { el } = createFakeTree();
    const root = el();
    root.append(el("DIV", { "data-ref": TURNSTILE.fallback }));
    expect(findWidget(root as unknown as HTMLElement)).toBe(null);
  });
});

describe("hasHtmxSubmission", () => {
  const form = (attrs: Record<string, string>, child?: Record<string, string>) => {
    const { el } = createFakeTree();
    const node = el("FORM", attrs);
    if (child) node.append(el("BUTTON", child));
    return node as unknown as Element;
  };

  it("is true for a form that posts through htmx", () => {
    expect(hasHtmxSubmission(form({ "hx-post": "/contact" }))).toBe(true);
  });

  it("is true for every other htmx verb, and for the `data-` spelling", () => {
    expect(hasHtmxSubmission(form({ "hx-put": "/contact" }))).toBe(true);
    expect(hasHtmxSubmission(form({ "hx-patch": "/contact" }))).toBe(true);
    expect(hasHtmxSubmission(form({ "hx-delete": "/contact" }))).toBe(true);
    expect(hasHtmxSubmission(form({ "data-hx-post": "/contact" }))).toBe(true);
  });

  it("is true for a form submitting through a descendant", () => {
    expect(hasHtmxSubmission(form({}, { "hx-post": "/contact" }))).toBe(true);
  });

  it("is true for htmx 4's hx-action, in both spellings and on a descendant", () => {
    expect([
      hasHtmxSubmission(form({ "hx-action": "/contact" })),
      hasHtmxSubmission(form({ "data-hx-action": "/contact" })),
      hasHtmxSubmission(form({}, { "hx-action": "/contact" })),
    ]).toEqual([true, true, true]);
  });

  it("is true for htmx 4's hx-get and hx-query, in both spellings and on a descendant", () => {
    expect([
      hasHtmxSubmission(form({ "hx-query": "/contact" })),
      hasHtmxSubmission(form({ "data-hx-query": "/contact" })),
      hasHtmxSubmission(form({ "hx-get": "/contact" })),
      hasHtmxSubmission(form({ "data-hx-get": "/contact" })),
      hasHtmxSubmission(form({}, { "hx-query": "/contact" })),
    ]).toEqual([true, true, true, true, true]);
  });

  it("is false for a native form, which has no request for the challenge to defer", () => {
    expect(hasHtmxSubmission(form({ action: "/contact", method: "post" }))).toBe(false);
  });

  it("is false for a native form whose only htmx request is a field's or a non-submit button's own", () => {
    const { el } = createFakeTree();
    const native = el("FORM", { action: "/contact", method: "post" });
    native.append(el("INPUT", { name: "email", "hx-post": "/validate" }), el("BUTTON", { type: "button", "hx-post": "/preview" }));

    expect(hasHtmxSubmission(native as unknown as Element)).toBe(false);
  });
});

describe("restoreFocus", () => {
  const scene = () => {
    const { doc, el } = createFakeTree();
    const field = el("INPUT");
    const container = el();
    const frame = el("IFRAME");
    container.append(frame);
    doc.body.append(field, container);
    field.focus();
    return { doc, el, field, container, frame };
  };

  const restore = (container: FakeElement, previous: FakeElement | null) =>
    restoreFocus(container as unknown as HTMLElement, previous as unknown as Element | null);

  it("puts focus back on the field the widget took it from", () => {
    const { doc, field, container, frame } = scene();
    frame.focus();

    expect(restore(container, field)).toBe(true);
    expect(doc.activeElement).toBe(field);
  });

  it("puts focus back when the widget dropped focus onto the body", () => {
    const { doc, field, container } = scene();
    doc.body.focus();

    expect(restore(container, field)).toBe(true);
    expect(doc.activeElement).toBe(field);
  });

  it("puts focus back when the document reports no focused element at all", () => {
    const { doc, field, container } = scene();
    doc.activeElement = null;

    expect(restore(container, field)).toBe(true);
    expect(doc.activeElement).toBe(field);
  });

  it("reports no action when focus is on the body and nothing held it before", () => {
    const { doc, container } = scene();
    doc.body.focus();

    expect(restore(container, null)).toBe(false);
    expect(doc.activeElement).toBe(doc.body);
  });

  it("leaves focus alone when the user moved it to a real element outside the widget", () => {
    const { doc, el, field, container } = scene();
    const elsewhere = el("INPUT");
    doc.body.append(elsewhere);
    elsewhere.focus();

    expect(restore(container, field)).toBe(false);
    expect(doc.activeElement).toBe(elsewhere);
  });

  it("reports no action when focus never moved off the field", () => {
    const { doc, field, container } = scene();

    expect(restore(container, field)).toBe(false);
    expect(doc.activeElement).toBe(field);
  });

  it("leaves focus alone when the field it came from is no longer connected", () => {
    const { doc, container, frame } = scene();
    const gone = new FakeElement("INPUT");
    frame.focus();

    expect(restore(container, gone)).toBe(false);
    expect(doc.activeElement).toBe(frame);
    expect(gone.focused).toBe(false);
  });

  it("leaves the widget focused when nothing held focus before it rendered", () => {
    const { doc, container, frame } = scene();
    doc.activeElement = null;
    frame.focus();

    expect(restore(container, null)).toBe(false);
    expect(doc.activeElement).toBe(frame);
  });
});

class FakeForm extends FakeElement {
  reset(): void {
    for (const node of this.descendants()) node.value = "";
  }
}

class FakeSubmitEvent extends FakeEvent {
  declare readonly submitter?: FakeElement | null;
}

class FakeTokenInput extends FakeElement {
  override matches(selector: string): boolean {
    return selector === "input[name]" || super.matches(selector);
  }
}

interface Scene {
  form: FakeForm;
  field: FakeElement;
  widget: FakeElement;
  frame: FakeElement;
  calls: { executes: number; resets: number; params: Record<string, unknown> | null; targets: unknown[] };
  replayed: string[];
  dispose: () => void;
  win: FakeDocument["defaultView"];
}

function mountedScene(
  formAttrs: Record<string, string>,
  widgetAttrs: Record<string, string> = {},
  fieldAttrs: Record<string, string> = { name: "email", "hx-post": "/validate" },
  framed = true,
): Scene {
  const doc = Object.assign(new FakeDocument(), { documentElement: { classList: { contains: () => false } } });
  const calls: Scene["calls"] = { executes: 0, resets: 0, params: null, targets: [] };
  Object.assign(doc.defaultView, {
    turnstile: {
      render: (target: unknown, params: Record<string, unknown>) => {
        calls.targets.push(target);
        calls.params = params;
        return "widget-1";
      },
      execute: (target: unknown) => {
        calls.targets.push(target);
        calls.executes += 1;
      },
      reset: () => {
        calls.resets += 1;
      },
      remove: () => {},
    },
    SubmitEvent: FakeSubmitEvent,
    clearInterval: () => {},
  });

  const form = new FakeForm("FORM", formAttrs);
  form.ownerDocument = doc;
  const field = new FakeElement("INPUT", fieldAttrs);
  const widget = new FakeElement("DIV", { "data-ref": TURNSTILE.widget, [TURNSTILE_ATTRS.sitekey]: "site-key", ...widgetAttrs });
  const frame = new FakeElement("DIV", { "data-ref": TURNSTILE.frame });
  if (framed) widget.append(frame);
  form.append(field, widget);
  doc.body.append(form);

  const replayed: string[] = [];
  form.addEventListener("submit", (event) => replayed.push((event as FakeSubmitEvent).submitter?.id || "form"));

  const dispose = mountTurnstile(form as unknown as HTMLElement);
  return { form, field, widget, frame, calls, replayed, dispose, win: doc.defaultView };
}

const finallyRequest = (scene: Scene, from: FakeElement, status?: number): { resets: number; value: string } => {
  const response = status === undefined ? undefined : { status };
  from.dispatchEvent(new FakeEvent("htmx:finally:request", { detail: { ctx: { sourceElement: from, response } } }));
  return { resets: scene.calls.resets, value: scene.field.value };
};

const configRequest = (scene: Scene, elt: FakeElement, submitter?: FakeElement): { prevented: boolean; executes: number } => {
  const event = new FakeEvent("htmx:config:request", { detail: { ctx: { sourceElement: elt, request: { submitter } } } });
  elt.dispatchEvent(event);
  return { prevented: event.defaultPrevented, executes: scene.calls.executes };
};

const completeChallenge = (scene: Scene): void => {
  const callback = scene.calls.params?.callback as (() => void) | undefined;
  callback?.();
};

describe("mountTurnstile — the reset is scoped to the element that issued the request", () => {
  const verbs = [
    "hx-action",
    "hx-get",
    "hx-post",
    "hx-put",
    "hx-patch",
    "hx-delete",
    "hx-query",
    "data-hx-action",
    "data-hx-get",
    "data-hx-post",
    "data-hx-query",
  ];

  for (const verb of verbs) {
    it(`resets the widget and clears the form for a 200 answer to a request the form issued through ${verb}`, () => {
      const scene = mountedScene({ [verb]: "/contact" });
      scene.field.value = "typed@example.com";

      expect(finallyRequest(scene, scene.form, 200)).toEqual({ resets: 1, value: "" });
    });
  }

  it("leaves the token and the fields alone for a descendant field's own request", () => {
    const scene = mountedScene({ "hx-post": "/contact" });
    scene.field.value = "typed@example.com";

    expect(finallyRequest(scene, scene.field, 200)).toEqual({ resets: 0, value: "typed@example.com" });
  });

  it("resets the token on a 422 answer but keeps what the reader typed", () => {
    const scene = mountedScene({ "hx-post": "/contact" });
    scene.field.value = "typed@example.com";

    expect(finallyRequest(scene, scene.form, 422)).toEqual({ resets: 1, value: "typed@example.com" });
  });

  it("resets the token on a request that never got a response but keeps what the reader typed", () => {
    const scene = mountedScene({ "hx-post": "/contact" });
    scene.field.value = "typed@example.com";

    expect(finallyRequest(scene, scene.form)).toEqual({ resets: 1, value: "typed@example.com" });
  });
});

describe("mountTurnstile — challenge='submit' holds the form's own press only", () => {
  const submitScene = () => mountedScene({ "hx-post": "/contact" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });

  const button = (scene: Scene, id: string) => {
    const control = new FakeElement("BUTTON", { id, type: "submit" });
    scene.form.append(control);
    return control;
  };

  it("holds the press and replays the form's submission once the challenge answers", () => {
    const scene = submitScene();

    expect(configRequest(scene, scene.form)).toEqual({ prevented: true, executes: 1 });
    expect(scene.replayed).toEqual([]);

    completeChallenge(scene);
    expect(scene.replayed).toEqual([]);
    scene.win.advance(0);

    expect(scene.replayed).toEqual(["form"]);
  });

  it("drops the replay when the controller is disposed between the token and the replay's task", () => {
    const scene = submitScene();
    configRequest(scene, scene.form);

    completeChallenge(scene);
    scene.dispose();
    scene.win.advance(0);

    expect(scene.replayed).toEqual([]);
  });

  it("clears the replay's timer on dispose, leaving no task queued behind the controller", () => {
    const scene = submitScene();
    configRequest(scene, scene.form);

    completeChallenge(scene);
    scene.dispose();

    expect(scene.win.timers.size).toBe(0);
  });

  it("lets a press through unheld once the token input is filled, spending no challenge on it", () => {
    const scene = submitScene();
    const token = new FakeTokenInput("INPUT", { type: "hidden", name: "cf-turnstile-response" });
    token.value = "token-1";
    scene.widget.append(token);

    expect(configRequest(scene, scene.form)).toEqual({ prevented: false, executes: 0 });
  });

  it("still holds a press while the token input is present but empty", () => {
    const scene = submitScene();
    scene.widget.append(new FakeTokenInput("INPUT", { type: "hidden", name: "cf-turnstile-response" }));

    expect(configRequest(scene, scene.form)).toEqual({ prevented: true, executes: 1 });
  });

  it("lets a descendant field's own request through unheld, spending no challenge on it", () => {
    const scene = submitScene();

    expect(configRequest(scene, scene.field)).toEqual({ prevented: false, executes: 0 });
    expect(scene.replayed).toEqual([]);
  });

  it("replays the press that displaced the first, carrying its submitter and no other", () => {
    const scene = submitScene();
    const first = button(scene, "submit");
    const second = button(scene, "preview");

    configRequest(scene, scene.form, first);
    expect(configRequest(scene, scene.form, second)).toEqual({ prevented: true, executes: 1 });
    expect({ first: first.getAttribute("aria-disabled"), second: second.getAttribute("aria-disabled") }).toEqual({ first: null, second: "true" });

    completeChallenge(scene);
    scene.win.advance(0);

    expect(scene.replayed).toEqual(["preview"]);
    expect(second.getAttribute("aria-disabled")).toBe(null);
  });

  it("marks the held submitter unavailable without native disabled, which would drop the reader's focus to the page", () => {
    const scene = submitScene();
    const pressed = button(scene, "submit");

    configRequest(scene, scene.form, pressed);

    expect({ disabled: pressed.disabled, aria: pressed.getAttribute("aria-disabled"), busy: pressed.getAttribute("aria-busy") }).toEqual({
      disabled: false,
      aria: "true",
      busy: "true",
    });
  });

  it("holds the press of a form submitting through hx-action, with no false fallback warning", () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const scene = mountedScene({ "hx-action": "/contact" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT }, { name: "email" });

      expect(configRequest(scene, scene.form)).toEqual({ prevented: true, executes: 1 });
      expect(warnings.mock.calls.filter(([text]) => String(text).startsWith('[turnstile] challenge="submit"'))).toEqual([]);
    } finally {
      warnings.mockRestore();
    }
  });

  it("holds the press of a form submitting through hx-query, with no false fallback warning", () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const scene = mountedScene({ "hx-query": "/contact" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT }, { name: "email" });

      expect(configRequest(scene, scene.form)).toEqual({ prevented: true, executes: 1 });
      expect(warnings.mock.calls.filter(([text]) => String(text).startsWith('[turnstile] challenge="submit"'))).toEqual([]);
    } finally {
      warnings.mockRestore();
    }
  });

  it("falls back to challenge='render' for a native form whose only htmx request is a field's own", () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const scene = mountedScene({ action: "/contact", method: "post" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });

      expect(scene.calls.params).not.toBeNull();
      expect(scene.calls.params?.execution).toBeUndefined();
      expect(warnings.mock.calls.map(([text]) => String(text))).toContain(
        '[turnstile] challenge="submit" needs an htmx submission on the form; falling back to challenge="render"',
      );
    } finally {
      warnings.mockRestore();
    }
  });

  it("reports a dropped press to the form rather than losing it", () => {
    const scene = submitScene();
    const pressed = button(scene, "submit");
    const reported: TurnstileAbandonedDetail[] = [];
    scene.form.addEventListener(TURNSTILE_ABANDONED_EVENT, (event) => {
      reported.push((event as unknown as CustomEvent<TurnstileAbandonedDetail>).detail);
    });

    configRequest(scene, scene.form, pressed);
    const errored = scene.calls.params?.["error-callback"] as (code?: unknown) => void;
    errored(300010);

    expect(reported).toEqual([{ reason: "error", submitter: pressed as unknown as HTMLElement }]);
    expect(scene.replayed).toEqual([]);
    expect({ disabled: pressed.getAttribute("aria-disabled"), busy: pressed.getAttribute("aria-busy") }).toEqual({ disabled: null, busy: null });
  });
});

describe("mountTurnstile — the press after a widget error", () => {
  const erroredScene = (callback: string) => {
    const scene = mountedScene({ "hx-post": "/contact" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });
    const callbacks = scene.calls.params as Record<string, (code?: unknown) => void>;
    callbacks[callback]?.(300010);
    return scene;
  };

  it("lets the first press through and holds the next, once the request has reset the widget", () => {
    const scene = erroredScene("error-callback");

    const first = configRequest(scene, scene.form);
    finallyRequest(scene, scene.form, 422);

    expect({ first, second: configRequest(scene, scene.form) }).toEqual({
      first: { prevented: false, executes: 0 },
      second: { prevented: true, executes: 1 },
    });
    scene.dispose();
  });

  it("holds no press at all in a browser Turnstile cannot run in, reset or not", () => {
    const scene = erroredScene("unsupported-callback");
    configRequest(scene, scene.form);
    finallyRequest(scene, scene.form, 422);

    expect(configRequest(scene, scene.form)).toEqual({ prevented: false, executes: 0 });
  });
});

describe("mountTurnstile — a submit button with its own verb inside a form that has one", () => {
  const draftScene = (challenge: Record<string, string> = {}) => {
    const scene = mountedScene({ "hx-post": "/contact" }, challenge);
    const draft = new FakeElement("BUTTON", { id: "draft", type: "submit", "hx-post": "/draft" });
    const preview = new FakeElement("BUTTON", { id: "preview", type: "button", "hx-post": "/preview" });
    scene.form.append(draft, preview);
    return { scene, draft, preview };
  };

  it("holds the button's request and replays it as the button's own click", () => {
    const { scene, draft } = draftScene({ [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });
    const clicks: string[] = [];
    Object.assign(draft, { click: () => clicks.push(draft.id) });

    const held = configRequest(scene, draft, draft);
    completeChallenge(scene);
    scene.win.advance(0);

    expect({ held, clicks, replayed: scene.replayed }).toEqual({ held: { prevented: true, executes: 1 }, clicks: ["draft"], replayed: [] });
  });

  it("resets the token after a 200 answer to the button, keeping what the reader typed", () => {
    const { scene, draft } = draftScene();
    scene.field.value = "typed@example.com";

    expect(finallyRequest(scene, draft, 200)).toEqual({ resets: 1, value: "typed@example.com" });
  });

  it("leaves a non-submit button's own request alone", () => {
    const { scene, preview } = draftScene({ [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });

    expect([configRequest(scene, preview, preview).prevented, finallyRequest(scene, preview, 200).resets]).toEqual([false, 0]);
  });
});

describe("mountTurnstile — after dispose", () => {
  it("neither resets the widget nor clears the form when the form's request finishes", () => {
    const scene = mountedScene({ "hx-post": "/contact" });
    scene.field.value = "typed@example.com";
    scene.dispose();

    expect(finallyRequest(scene, scene.form, 200)).toEqual({ resets: 0, value: "typed@example.com" });
  });
});

describe("mountTurnstile — the submitter is live when an abandonment is reported", () => {
  it("un-busies the submitter before the abandonment reaches the form's listener", () => {
    const scene = mountedScene({ "hx-post": "/contact" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });
    const pressed = new FakeElement("BUTTON", { id: "submit", type: "submit" });
    scene.form.append(pressed);
    const atDispatch: Array<{ disabled: string | null; busy: string | null }> = [];
    scene.form.addEventListener(TURNSTILE_ABANDONED_EVENT, () => {
      atDispatch.push({ disabled: pressed.getAttribute("aria-disabled"), busy: pressed.getAttribute("aria-busy") });
    });

    configRequest(scene, scene.form, pressed);
    const whileHeld = { disabled: pressed.getAttribute("aria-disabled"), busy: pressed.getAttribute("aria-busy") };
    const errored = scene.calls.params?.["error-callback"] as (code?: unknown) => void;
    errored(300010);

    expect({ whileHeld, atDispatch }).toEqual({ whileHeld: { disabled: "true", busy: "true" }, atDispatch: [{ disabled: null, busy: null }] });
    scene.dispose();
  });
});

describe("mountTurnstile — explicit rendering", () => {
  function injectedScene(widgetAttrs: Record<string, string> = {}) {
    const head = new FakeElement("HEAD");
    const doc = Object.assign(new FakeDocument(), { head, documentElement: { classList: { contains: () => false } } });
    head.ownerDocument = doc;
    Object.assign(doc.defaultView, { turnstile: undefined, clearInterval: () => {} });
    const form = new FakeForm("FORM", { "hx-post": "/contact" });
    doc.body.append(form);
    const widget = new FakeElement("DIV", { "data-ref": TURNSTILE.widget, [TURNSTILE_ATTRS.sitekey]: "site-key", ...widgetAttrs });
    widget.append(new FakeElement("DIV", { "data-ref": TURNSTILE.frame }));
    form.append(widget);
    return { doc, head, form };
  }

  const scriptListeners = (script: FakeElement | undefined) => ({
    load: script?.listeners.get("load")?.length ?? 0,
    error: script?.listeners.get("error")?.length ?? 0,
  });

  it("leaves only the listener that removes a failed script tag once disposed, and a late load renders nothing", () => {
    const { doc, head, form } = injectedScene();
    const renders: unknown[] = [];

    const dispose = mountTurnstile(form as unknown as HTMLElement);
    const script = head.children[0];
    const mounted = scriptListeners(script);
    dispose();
    Object.assign(doc.defaultView, {
      turnstile: { render: (el: unknown) => renders.push(el), execute: () => {}, reset: () => {}, remove: () => {} },
    });
    script?.dispatchEvent(new FakeEvent("load"));

    expect({ mounted, disposed: scriptListeners(script), renders }).toEqual({
      mounted: { load: 1, error: 2 },
      disposed: { load: 0, error: 1 },
      renders: [],
    });
  });

  it("injects no script on a focus-in after dispose when the widget loads on focus", () => {
    const { head, form } = injectedScene({ [TURNSTILE_ATTRS.load]: TURNSTILE_LOAD_ON_FOCUS });

    mountTurnstile(form as unknown as HTMLElement)();
    form.dispatchEvent(new FakeEvent("focusin"));

    expect(head.children).toEqual([]);
  });

  it("loads Cloudflare's script with render=explicit as its only query parameter", () => {
    const { head, form } = injectedScene();

    const dispose = mountTurnstile(form as unknown as HTMLElement);
    const src = String((head.children[0] as unknown as { src?: unknown } | undefined)?.src);
    dispose();

    expect([...new URL(src).searchParams]).toEqual([["render", "explicit"]]);
  });

  it("hands render a function for every callback and writes no global callback name onto the window", () => {
    const { doc, head, form } = injectedScene();
    let params: Record<string, unknown> = {};
    const globalsBefore = Object.keys(doc.defaultView).sort();

    const dispose = mountTurnstile(form as unknown as HTMLElement);
    Object.assign(doc.defaultView, {
      turnstile: {
        render: (_el: unknown, given: Record<string, unknown>) => {
          params = given;
          return "widget-1";
        },
        execute: () => {},
        reset: () => {},
        remove: () => {},
      },
    });
    head.children[0]?.dispatchEvent(new FakeEvent("load"));
    const globalsAfter = Object.keys(doc.defaultView).sort();
    dispose();

    const callbacks = Object.fromEntries(
      Object.entries(params)
        .filter(([key]) => key === "callback" || key.endsWith("-callback"))
        .map(([key, value]) => [key, typeof value]),
    );
    expect({ callbacks, globalsAdded: globalsAfter.filter((key) => !globalsBefore.includes(key)) }).toEqual({
      callbacks: {
        callback: "function",
        "error-callback": "function",
        "unsupported-callback": "function",
        "before-interactive-callback": "function",
        "after-interactive-callback": "function",
      },
      globalsAdded: [],
    });
  });
});

describe("mountTurnstile — a revealed failure is announced on its own channel", () => {
  const FALLBACK = "The security check could not load.";

  const announcedScene = () => {
    const scene = mountedScene({ "hx-post": "/contact" });
    const doc = scene.form.ownerDocument as FakeDocument;
    const assertive = new FakeElement("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.assertive });
    doc.root.append(assertive);
    const fallback = new FakeElement("P", { "data-ref": TURNSTILE.fallback });
    fallback.hidden = true;
    fallback.textContent = FALLBACK;
    scene.widget.append(fallback);
    const errored = () => (scene.calls.params?.["error-callback"] as ((code?: unknown) => void) | undefined)?.(300010);
    const spoken = () => assertive.children.map((node) => node.textContent);
    return { scene, doc, errored, spoken };
  };

  let warnings: Mock<typeof console.warn>;

  beforeEach(() => {
    warnings = spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnings.mockRestore();
  });

  it("interrupts with the fallback, and an app message on the default channel does not cancel it", () => {
    const { doc, errored, spoken } = announcedScene();

    errored();
    announce("Payment declined", { politeness: "assertive", within: doc as unknown as Node });
    doc.defaultView.flush();

    expect(spoken()).toEqual([FALLBACK, "Payment declined"]);
  });

  it("re-announces the fallback when it is revealed again after a recovery", () => {
    const { scene, doc, errored, spoken } = announcedScene();

    errored();
    doc.defaultView.flush();
    const first = spoken();
    completeChallenge(scene);
    errored();
    doc.defaultView.flush();

    expect([first, spoken()]).toEqual([[FALLBACK], [FALLBACK]]);
  });

  it("announces once when a retried error-callback finds the fallback already up", () => {
    const { doc, errored, spoken } = announcedScene();

    errored();
    errored();
    doc.defaultView.flush();

    expect(spoken()).toEqual([FALLBACK]);
  });
});

describe("mountTurnstile — the widget renders into its frame", () => {
  it("renders and executes Cloudflare's widget in the frame, never on the root that holds the messages", () => {
    const scene = mountedScene({ "hx-post": "/contact" }, { [TURNSTILE_ATTRS.challenge]: TURNSTILE_CHALLENGE_ON_SUBMIT });

    configRequest(scene, scene.form);

    expect(scene.calls.targets).toEqual([scene.frame, scene.frame]);
  });

  it("no-ops, reporting the missing frame, when the widget carries none", () => {
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const scene = mountedScene({ "hx-post": "/contact" }, {}, undefined, false);
      scene.dispose();

      expect({ targets: scene.calls.targets, namesFrame: warnings.mock.calls.map(([text]) => String(text).includes('"turnstile-frame"')) }).toEqual(
        { targets: [], namesFrame: [true] },
      );
    } finally {
      warnings.mockRestore();
    }
  });
});

describe("assignTurnstileScriptSrc", () => {
  type Rules = { createScriptURL(input: string): string };
  const trustedUrl = { trusted: TURNSTILE_SCRIPT_URL };
  const scriptSink = () => ({ src: "" as unknown }) as unknown as HTMLScriptElement;
  const ttWindow = (createPolicy: (name: string, rules: Rules) => { createScriptURL(input: string): object }) =>
    ({ trustedTypes: { createPolicy } }) as unknown as Window;
  let errors: Mock<typeof console.error>;

  beforeEach(() => {
    errors = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errors.mockRestore();
  });

  it("writes the plain URL where the window has no Trusted Types API", () => {
    const script = scriptSink();
    expect(assignTurnstileScriptSrc(script, {} as Window)).toBe(true);
    expect(script.src).toBe(TURNSTILE_SCRIPT_URL);
  });

  it("writes the policy's TrustedScriptURL, creating the named policy once per window", () => {
    const names: string[] = [];
    const policyWindow = ttWindow((name) => {
      names.push(name);
      return { createScriptURL: () => trustedUrl };
    });
    const first = scriptSink();
    const second = scriptSink();
    expect(assignTurnstileScriptSrc(first, policyWindow)).toBe(true);
    expect(assignTurnstileScriptSrc(second, policyWindow)).toBe(true);
    expect(first.src as unknown).toBe(trustedUrl);
    expect(second.src as unknown).toBe(trustedUrl);
    expect(names).toEqual([TURNSTILE_TRUSTED_TYPES_POLICY]);
  });

  it("gives the policy a rule that admits Cloudflare's URL and refuses any other", () => {
    let rules: Rules | undefined;
    assignTurnstileScriptSrc(
      scriptSink(),
      ttWindow((_, given) => {
        rules = given;
        return { createScriptURL: () => trustedUrl };
      }),
    );
    expect(rules?.createScriptURL(TURNSTILE_SCRIPT_URL)).toBe(TURNSTILE_SCRIPT_URL);
    expect(() => rules?.createScriptURL("https://evil.example/api.js")).toThrow(TypeError);
  });

  it("reports false, once, naming the policy, when the browser refuses to create it", () => {
    let attempts = 0;
    const policyWindow = ttWindow(() => {
      attempts += 1;
      throw new TypeError("Refused to create a TrustedTypePolicy");
    });
    expect(assignTurnstileScriptSrc(scriptSink(), policyWindow)).toBe(false);
    expect(assignTurnstileScriptSrc(scriptSink(), policyWindow)).toBe(false);
    expect(attempts).toBe(1);
    expect(errors.mock.calls.map(([message]) => message)).toEqual([
      `[turnstile] could not create the "${TURNSTILE_TRUSTED_TYPES_POLICY}" Trusted Types policy — list "${TURNSTILE_TRUSTED_TYPES_POLICY}" in the CSP's trusted-types directive; the widget will not load`,
    ]);
  });

  it("reports false, naming the policy, when the sink write itself throws", () => {
    const script = {
      set src(_: unknown) {
        throw new TypeError("This document requires 'TrustedScriptURL' assignment");
      },
    } as unknown as HTMLScriptElement;
    expect(
      assignTurnstileScriptSrc(
        script,
        ttWindow(() => ({ createScriptURL: () => trustedUrl })),
      ),
    ).toBe(false);
    expect(errors.mock.calls.map(([message]) => message)).toEqual([
      `[turnstile] the browser refused the script URL through "${TURNSTILE_TRUSTED_TYPES_POLICY}" — list "${TURNSTILE_TRUSTED_TYPES_POLICY}" in the CSP's trusted-types directive; the widget will not load`,
    ]);
  });
});
