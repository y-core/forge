import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { FakeEvent, createFakeTree } from "../../ui/client/dom.fixture";
import type { FakeElement, FakeWindow } from "../../ui/client/dom.fixture";
import { ANNOUNCER_REGION_SLOTS } from "../../ui/contracts/announcer-contract";
import { SIGNIN_POPUP, SIGNIN_POPUP_OUTCOME_EVENT, SIGNIN_POPUP_PATH_ATTR, SIGNIN_POPUP_SCOPE } from "../signin-popup-contract";
import { createSigninPopupRealm, mountSigninPopup, readSigninPopupContract } from "./signin-popup";
import type { SigninPopupRealm, SigninPopupWindow } from "./types";

const POPUP_PATH = "/auth/signin/popup?next=%2Fdash";
const SIGNIN_HREF = "/auth/signin?next=%2Fdash";

type FakeDialog = FakeElement & { open: boolean; showModal(): void; close(): void; modalCalls: number };

function createFakeDialog(el: (tag?: string, attrs?: Record<string, string>) => FakeElement): FakeDialog {
  const dialog = el("DIALOG", { "data-ref": SIGNIN_POPUP.dialog }) as FakeDialog;
  dialog.open = false;
  dialog.modalCalls = 0;
  dialog.showModal = () => {
    dialog.open = true;
    dialog.modalCalls += 1;
  };
  dialog.close = () => {
    if (!dialog.open) return;
    dialog.open = false;
    dialog.dispatchEvent(new FakeEvent("close"));
  };
  return dialog;
}

function createFakeRealm(opened: () => SigninPopupWindow | null = () => ({ closed: false, focus: () => undefined })) {
  const calls = { opened: [] as string[], focused: 0, subscribed: 0, unsubscribed: 0, navigated: [] as string[], reloaded: 0 };
  let listener: (() => void) | null = null;
  const realm: SigninPopupRealm = {
    open: (url) => {
      calls.opened.push(url);
      const popup = opened();
      return popup === null ? null : { closed: popup.closed, focus: () => (calls.focused += 1) };
    },
    subscribe: (onSignedIn) => {
      calls.subscribed += 1;
      listener = onSignedIn;
      return () => {
        calls.unsubscribed += 1;
        listener = null;
      };
    },
    navigate: (url) => calls.navigated.push(url),
    reload: () => (calls.reloaded += 1),
  };
  return { realm, calls, signal: () => listener?.() };
}

function fixture(overrides: { path?: string | null; trigger?: boolean; dialog?: boolean; retry?: boolean } = {}) {
  const { doc, el } = createFakeTree();
  const win = doc.defaultView as FakeWindow & { CustomEvent: typeof CustomEvent };
  win.CustomEvent = CustomEvent;
  const path = overrides.path === undefined ? POPUP_PATH : overrides.path;
  const root = el("DIV", { "data-scope": SIGNIN_POPUP_SCOPE, ...(path === null ? {} : { [SIGNIN_POPUP_PATH_ATTR]: path }) });
  const trigger = el("A", { "data-ref": SIGNIN_POPUP.trigger, href: SIGNIN_HREF });
  const dialog = createFakeDialog(el);
  const retry = el("BUTTON", { "data-ref": SIGNIN_POPUP.retry });
  if (overrides.retry !== false) dialog.append(retry);
  if (overrides.trigger !== false) root.append(trigger);
  if (overrides.dialog !== false) root.append(dialog);
  doc.body.append(root);
  const polite = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.polite });
  doc.root.append(polite, el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.assertive }));
  const outcomes: { outcome: string; cancelable: boolean }[] = [];
  root.addEventListener(SIGNIN_POPUP_OUTCOME_EVENT, (event) => {
    const custom = event as unknown as CustomEvent<{ outcome: string }>;
    outcomes.push({ outcome: custom.detail.outcome, cancelable: custom.cancelable });
  });
  return { doc, win, root, trigger, dialog, retry, polite, outcomes, asElement: root as unknown as HTMLElement };
}

function click(target: FakeElement, init: Record<string, unknown> = {}): FakeEvent {
  const event = new FakeEvent("click", { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...init });
  target.dispatchEvent(event);
  return event;
}

const spoken = (region: FakeElement): string[] => region.children.map((node) => node.textContent);

afterEach(() => {
  spyOn(console, "warn").mockRestore();
});

describe("readSigninPopupContract", () => {
  it("reads the trigger, dialog, retry and path", () => {
    const { asElement, trigger, dialog, retry } = fixture();
    const contract = readSigninPopupContract(asElement);
    expect([contract?.trigger, contract?.dialog, contract?.retry, contract?.path]).toEqual([
      trigger as never,
      dialog as never,
      retry as never,
      POPUP_PATH,
    ]);
  });

  it("reads a root with no retry", () => {
    expect(readSigninPopupContract(fixture({ retry: false }).asElement)?.retry).toBeNull();
  });

  const PATH_REFUSED = "[auth-signin-popup] data-auth-signin-popup-path must be a same-origin path; the popup will not mount";
  it.each([
    ["no path", { path: null }, PATH_REFUSED],
    ["an absolute URL as the path", { path: "https://evil.example/" }, PATH_REFUSED],
    ["a protocol-relative path", { path: "//evil" }, PATH_REFUSED],
    [
      "no trigger",
      { trigger: false },
      '[auth-signin-popup] no <a href> [data-ref="auth-signin-popup-trigger"] under the scope root; the popup will not mount',
    ],
    [
      "no dialog",
      { dialog: false },
      '[auth-signin-popup] no <dialog> [data-ref="auth-signin-popup-dialog"] under the scope root; the popup will not mount',
    ],
  ] as const)("mounts nothing on %s, and warns", (_label, overrides: Parameters<typeof fixture>[0] & object, warning) => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const { asElement, trigger } = fixture(overrides);
    const { realm, calls } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    const event = "trigger" in overrides ? null : click(trigger);

    expect([readSigninPopupContract(asElement), calls.opened, event?.defaultPrevented ?? false, warn.mock.calls[0]?.[0]]).toEqual([
      null,
      [],
      false,
      warning,
    ]);
  });
});

describe("mountSigninPopup — the trigger", () => {
  it("opens the popup path on a plain click, focuses it and holds the page under the modal dialog", () => {
    const { asElement, trigger, dialog } = fixture();
    const { realm, calls } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    const event = click(trigger);

    expect([calls.opened, calls.focused, calls.subscribed, dialog.open, dialog.modalCalls, event.defaultPrevented]).toEqual([
      [POPUP_PATH],
      1,
      1,
      true,
      1,
      true,
    ]);
  });

  it.each([
    ["ctrl", { ctrlKey: true }],
    ["meta", { metaKey: true }],
    ["shift", { shiftKey: true }],
    ["alt", { altKey: true }],
    ["middle", { button: 1 }],
    ["an already-handled", { defaultPrevented: true }],
  ])("leaves a %s click to the link", (_label, init) => {
    const { asElement, trigger, dialog } = fixture();
    const { realm, calls } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger, init);

    expect([calls.opened, dialog.open]).toEqual([[], false]);
  });

  it.each([
    ["no window", () => null],
    ["a window already closed", () => ({ closed: true, focus: () => undefined })],
  ])("falls back to the full-page sign-in when the popup is blocked, answering %s", (_label, opened) => {
    const { asElement, trigger, dialog, outcomes } = fixture();
    const { realm, calls } = createFakeRealm(opened);
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);

    expect([outcomes, calls.navigated, dialog.modalCalls, calls.subscribed, calls.unsubscribed]).toEqual([
      [{ outcome: "blocked", cancelable: false }],
      [SIGNIN_HREF],
      0,
      1,
      1,
    ]);
  });

  it("opens one popup however often the trigger is pressed while one is pending", () => {
    const { asElement, trigger } = fixture();
    const { realm, calls } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    const second = click(trigger);

    expect([calls.opened.length, calls.subscribed, second.defaultPrevented]).toEqual([1, 1, true]);
  });
});

describe("mountSigninPopup — the signal from the callback page", () => {
  it("closes the dialog, focuses the trigger, dispatches a cancelable signed-in and reloads the page", () => {
    const { doc, asElement, trigger, dialog, outcomes } = fixture();
    const { realm, calls, signal } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    signal();

    expect([dialog.open, doc.activeElement === trigger, outcomes, calls.reloaded, calls.unsubscribed]).toEqual([
      false,
      true,
      [{ outcome: "signed-in", cancelable: true }],
      1,
      1,
    ]);
  });

  it("keeps the page, and says so, when the app prevents the default", () => {
    const { win, root, asElement, trigger, polite } = fixture();
    root.addEventListener(SIGNIN_POPUP_OUTCOME_EVENT, (event) => event.preventDefault());
    const { realm, calls, signal } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    signal();
    win.flush();

    expect([calls.reloaded, spoken(polite)]).toEqual([0, ["Signed in."]]);
  });

  it("ignores a signal once the sign-in it answered is no longer pending", () => {
    const { asElement, trigger, outcomes } = fixture();
    const held: (() => void)[] = [];
    const { realm, calls } = createFakeRealm();
    const subscribe = realm.subscribe;
    realm.subscribe = (onSignedIn) => (held.push(onSignedIn), subscribe(onSignedIn));
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    held[0]?.();
    held[0]?.();

    expect([outcomes.map((o) => o.outcome), calls.reloaded]).toEqual([["signed-in"], 1]);
  });
});

describe("mountSigninPopup — cancel", () => {
  it("treats the visitor closing the dialog as a cancel: dispatches canceled, focuses the trigger and stops listening", () => {
    const { doc, win, asElement, trigger, dialog, outcomes, polite } = fixture();
    const { realm, calls } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    dialog.close();
    win.flush();

    expect([outcomes, doc.activeElement === trigger, calls.unsubscribed, spoken(polite)]).toEqual([
      [{ outcome: "canceled", cancelable: false }],
      true,
      1,
      ["Sign-in canceled."],
    ]);
  });

  it("ignores the signal of a sign-in the visitor canceled", () => {
    const { asElement, trigger, dialog, outcomes } = fixture();
    const held: (() => void)[] = [];
    const { realm, calls } = createFakeRealm();
    const subscribe = realm.subscribe;
    realm.subscribe = (onSignedIn) => (held.push(onSignedIn), subscribe(onSignedIn));
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    dialog.close();
    held[0]?.();

    expect([outcomes.map((o) => o.outcome), calls.reloaded]).toEqual([["canceled"], 0]);
  });

  it("dispatches no canceled for the close it makes itself on completion", () => {
    const { asElement, trigger, outcomes } = fixture();
    const { realm, signal } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    signal();

    expect(outcomes.map((o) => o.outcome)).toEqual(["signed-in"]);
  });
});

describe("mountSigninPopup — retry", () => {
  it("opens a fresh popup while one is pending", () => {
    const { asElement, trigger, retry, dialog } = fixture();
    const { realm, calls } = createFakeRealm();
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    click(retry);

    expect([calls.opened, calls.focused, dialog.open]).toEqual([[POPUP_PATH, POPUP_PATH], 2, true]);
  });

  it("falls back to the full-page sign-in when the fresh popup is blocked", () => {
    const { asElement, trigger, retry, dialog, outcomes } = fixture();
    let blocked = false;
    const { realm, calls } = createFakeRealm(() => (blocked ? null : { closed: false, focus: () => undefined }));
    mountSigninPopup(asElement, new AbortController().signal, realm);
    click(trigger);
    blocked = true;
    click(retry);

    expect([outcomes.map((o) => o.outcome), calls.navigated, dialog.open, calls.unsubscribed]).toEqual([["blocked"], [SIGNIN_HREF], false, 1]);
  });
});

describe("mountSigninPopup — abort", () => {
  it("stops listening and closes the dialog without an outcome, and later clicks do nothing", () => {
    const { asElement, trigger, dialog, outcomes } = fixture();
    const { realm, calls } = createFakeRealm();
    const lifetime = new AbortController();
    mountSigninPopup(asElement, lifetime.signal, realm);
    click(trigger);
    lifetime.abort();
    const after = click(trigger);

    expect([calls.unsubscribed, dialog.open, outcomes, calls.opened.length, after.defaultPrevented]).toEqual([1, false, [], 1, false]);
  });
});

describe("createSigninPopupRealm", () => {
  function realmOn(extra: Record<string, unknown>) {
    const { doc, el } = createFakeTree();
    Object.assign(doc.defaultView, extra);
    const root = el("DIV");
    doc.body.append(root);
    return createSigninPopupRealm(root as unknown as HTMLElement);
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

  it("opens a 480 by 720 popup centered on the window, keeping the opener", () => {
    const opened: unknown[][] = [];
    const realm = realmOn({
      screenX: 100,
      screenY: 50,
      outerWidth: 1281,
      outerHeight: 1000,
      open: (...args: unknown[]) => (opened.push(args), null),
    });
    realm.open(POPUP_PATH);
    expect(opened).toEqual([[POPUP_PATH, "_blank", "popup,width=480,height=720,left=501,top=190"]]);
  });

  it("hears only the signed-in kind on the contract's channel, until it stops listening", async () => {
    const realm = realmOn({ BroadcastChannel });
    let heard = 0;
    const stop = realm.subscribe(() => (heard += 1));
    const sender = new BroadcastChannel("forge:auth-signin-popup");
    sender.postMessage({ kind: "signed-out" });
    sender.postMessage("signed-in");
    sender.postMessage(null);
    await tick();
    const ignored = heard;
    sender.postMessage({ kind: "signed-in" });
    await tick();
    const signaled = heard;
    stop();
    sender.postMessage({ kind: "signed-in" });
    await tick();
    sender.close();

    expect([ignored, signaled, heard]).toEqual([0, 1, 1]);
  });
});
