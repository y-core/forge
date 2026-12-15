import { describe, expect, it } from "bun:test";

import { FakeElement, FakeEvent, createFakeTree } from "../client/dom.fixture";
import { resume, resumeScope } from "../client/resume";
import { ALERT_SCOPE } from "../contracts/alert-contract";
import { ANNOUNCE_FAILURE_ATTR, ANNOUNCER_REGION_SLOTS, ANNOUNCER_SCOPE } from "../contracts/announcer-contract";
import { COPY_BUTTON_ATTRS, COPY_BUTTON_SCOPE } from "../contracts/copy-button-contract";
import { DIALOG_OPEN_MODAL_ATTR, DIALOG_SCOPE } from "../contracts/dialog-contract";
import { DOWNLOAD_BUTTON_ATTRS, DOWNLOAD_BUTTON_SCOPE } from "../contracts/download-button-contract";
import { ISLAND_STATE_ATTR, islandStateKey } from "../contracts/island-contract";
import { OTP_INPUT_SCOPE, OTP_LENGTH_ATTR } from "../contracts/otp-input-contract";
import { PRINT_BUTTON_SCOPE } from "../contracts/print-button-contract";
import { SLIDER_SCOPE } from "../contracts/slider-contract";
import { TOAST_CONTAINER_SCOPE, TOAST_DURATION_KEY, TOAST_SCOPE } from "../contracts/toast-contract";
import "./client";

class FakeEl {
  dataset: Record<string, string>;
  removed = false;
  remove() {
    this.removed = true;
  }
  constructor(scopeName: string, state?: Record<string, unknown>) {
    this.dataset = { scope: scopeName };
    if (state !== undefined) this.dataset[islandStateKey] = JSON.stringify(state);
  }
}

class FakeDialog extends FakeElement {
  modalOpens = 0;

  constructor(attrs: Record<string, string>, modal = true) {
    super("DIALOG", { "data-scope": DIALOG_SCOPE, ...attrs });
    if (modal) {
      this.showModal = () => {
        this.modalOpens += 1;
      };
    }
  }

  showModal?: () => void;
}

function captureErrors<T>(run: () => T): { result: T; errors: string[] } {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    return { result: run(), errors };
  } finally {
    console.error = original;
  }
}

describe("slider scope", () => {
  it("is registered lazily, so resume() leaves an untouched slider's state unread", () => {
    const { doc } = createFakeTree();
    const untouched = new FakeElement("DIV", { "data-scope": SLIDER_SCOPE, [ISLAND_STATE_ATTR]: "{" });
    doc.root.append(untouched);

    const { result: release, errors } = captureErrors(() => resume(doc as never));
    release();

    expect({ registered: resumeScope(new FakeElement("DIV", { "data-scope": SLIDER_SCOPE }) as never), errors }).toEqual({
      registered: {},
      errors: [],
    });
  });
});

describe("dialog scope", () => {
  it("calls showModal only on the dialog the server marked open, because open alone is never modal", () => {
    const { doc } = createFakeTree();
    const marked = new FakeDialog({ [DIALOG_OPEN_MODAL_ATTR]: "", id: "marked" });
    const unmarked = new FakeDialog({ id: "unmarked" });
    doc.root.append(marked, unmarked);

    resume(doc as never)();

    expect({ marked: marked.modalOpens, unmarked: unmarked.modalOpens }).toEqual({ marked: 1, unmarked: 0 });
  });

  it("carries on in a realm whose dialog has no showModal, and still opens the one that has", () => {
    const { doc } = createFakeTree();
    const legacy = new FakeDialog({ [DIALOG_OPEN_MODAL_ATTR]: "", id: "legacy" }, false);
    const modern = new FakeDialog({ [DIALOG_OPEN_MODAL_ATTR]: "", id: "modern" });
    doc.root.append(legacy, modern);

    const { errors } = captureErrors(() => resume(doc as never)());

    expect({ errors, opened: modern.modalOpens }).toEqual({ errors: [], opened: 1 });
  });

  it("drops the open-on-load marker once the dialog closes, so its next open is an ordinary one", () => {
    const { doc } = createFakeTree();
    const marked = new FakeDialog({ [DIALOG_OPEN_MODAL_ATTR]: "" });
    doc.root.append(marked);

    const release = resume(doc as never);
    const resumed = marked.hasAttribute(DIALOG_OPEN_MODAL_ATTR);
    marked.dispatchEvent(new FakeEvent("close"));
    release();

    expect({ resumed, closed: marked.hasAttribute(DIALOG_OPEN_MODAL_ATTR) }).toEqual({ resumed: true, closed: false });
  });

  it("leaves no close listener behind once the scope is disposed", () => {
    const { doc } = createFakeTree();
    const marked = new FakeDialog({ [DIALOG_OPEN_MODAL_ATTR]: "" });
    doc.root.append(marked);

    resume(doc as never)();

    expect(marked.listeners.get("close") ?? []).toEqual([]);
  });

  it("still drops the marker when a scope disposed while its dialog is open is resumed again", () => {
    const { doc } = createFakeTree();
    const marked = new FakeDialog({ [DIALOG_OPEN_MODAL_ATTR]: "" });
    doc.root.append(marked);

    resume(doc as never)();
    Object.assign(marked, { open: true });
    const release = resume(doc as never);
    marked.dispatchEvent(new FakeEvent("close"));
    release();

    expect({ opens: marked.modalOpens, marked: marked.hasAttribute(DIALOG_OPEN_MODAL_ATTR) }).toEqual({ opens: 1, marked: false });
  });
});

describe("toast scope — registration", () => {
  it("is registered and returns state on resumeScope", () => {
    const root = new FakeEl(TOAST_SCOPE) as unknown as HTMLElement;
    const state = resumeScope(root);
    expect(state).toBeDefined();
  });
});

function timedToast(state: Record<string, unknown>) {
  const { doc, el } = createFakeTree();
  const region = el("SECTION");
  region.append(el("DIV", { "data-scope": TOAST_SCOPE, [ISLAND_STATE_ATTR]: JSON.stringify(state) }));
  doc.root.append(region);
  return { doc, win: doc.defaultView, region };
}

describe("toast scope — auto-close", () => {
  it("dismisses the toast once its configured duration elapses, and not before", () => {
    const { doc, win, region } = timedToast({ [TOAST_DURATION_KEY]: 3000 });
    const release = resume(doc as never);

    win.advance(2999);
    const before = region.children.length;
    win.advance(1);
    release();

    expect({ before, after: region.children.length }).toEqual({ before: 1, after: 0 });
  });

  it("never dismisses the toast when duration is absent", () => {
    const { doc, win, region } = timedToast({});
    resume(doc as never);
    win.advance(60_000);

    expect(region.children.length).toBe(1);
  });

  it("never dismisses the toast when duration is 0", () => {
    const { doc, win, region } = timedToast({ [TOAST_DURATION_KEY]: 0 });
    resume(doc as never);
    win.advance(60_000);

    expect(region.children.length).toBe(1);
  });
});

function announcedPage() {
  const { doc, el } = createFakeTree();
  const polite = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.polite });
  const assertive = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.assertive });
  doc.root.append(el("DIV", { "data-scope": ANNOUNCER_SCOPE }).append(polite, assertive));
  return { doc, el, win: doc.defaultView, polite, assertive };
}

const heldBy = (region: FakeElement): string[] => region.children.map((node) => node.textContent);

describe("toast-container scope", () => {
  it("announces the toasts it holds at load, and every toast inserted until it is disposed", () => {
    const { doc, el, win, polite } = announcedPage();
    win.observeMutations();
    const toast = (text: string) => {
      const described = el("DIV", { "data-slot": "toast-description" });
      described.textContent = text;
      return el("DIV", { "data-slot": "toast" }).append(el("DIV", { "data-slot": "toast-body" }).append(described));
    };
    doc.root.append(el("SECTION", { "data-scope": TOAST_CONTAINER_SCOPE }).append(toast("Signed in")));

    const release = resume(doc as never);
    win.flush();
    const atLoad = heldBy(polite);
    win.observers[0]?.deliver(toast("Saved"));
    win.flush();
    const inserted = heldBy(polite);
    release();

    expect({ atLoad, inserted, connected: win.observers[0]?.connected }).toEqual({ atLoad: ["Signed in"], inserted: ["Saved"], connected: false });
  });
});

describe("announcer scope", () => {
  it("interrupts with the first field error a full-page submission rendered", () => {
    const { doc, el, win, assertive } = announcedPage();
    const first = el("P", { "data-slot": "field-error" });
    first.textContent = "Enter an email address";
    const second = el("P", { "data-slot": "field-error" });
    second.textContent = "Choose a password";
    doc.root.append(el("FORM").append(first, second));

    const release = resume(doc as never);
    win.flush();
    release();

    expect(heldBy(assertive)).toEqual(["Enter an email address"]);
  });

  it("interrupts with the failure panel a page was rendered with", () => {
    const { doc, el, win, assertive } = announcedPage();
    doc.root.append(el("DIV", { [ANNOUNCE_FAILURE_ATTR]: "Could not read the log stream" }));

    const release = resume(doc as never);
    win.flush();
    release();

    expect(heldBy(assertive)).toEqual(["Could not read the log stream"]);
  });

  it("says nothing on a page with no field error or failure panel", () => {
    const { doc, win } = announcedPage();

    const release = resume(doc as never);
    release();

    expect(win.timers.size).toBe(0);
  });
});

describe("otp-input scope", () => {
  it("filters the frame's editor from resume on, so a code typed with a space reaches the form as digits", () => {
    const { doc, el } = createFakeTree();
    const editor = el("INPUT", { "data-slot": "otp-input" });
    doc.root.append(el("DIV", { "data-scope": OTP_INPUT_SCOPE, [OTP_LENGTH_ATTR]: "6" }).append(editor));

    const release = resume(doc as never);
    editor.value = "123 456";
    editor.dispatchEvent(new FakeEvent("input"));
    release();

    expect(editor.value).toBe("123456");
  });
});

describe("alert scope", () => {
  it("is registered and can be resumed", () => {
    const root = new FakeEl(ALERT_SCOPE) as unknown as HTMLElement;
    const state = resumeScope(root);
    expect(state).toBeDefined();
  });

  it("removes the alert when its dismiss button is clicked, and rehomes the focus it was holding", () => {
    const { doc, el } = createFakeTree();
    const region = el("SECTION", { id: "region" });
    const root = el("DIV", { "data-scope": ALERT_SCOPE, id: "alert" });
    const close = el("BUTTON", { "data-slot": "alert-dismiss", "data-on-click": "dismiss" });
    root.append(close);
    region.append(root);
    doc.root.append(region);
    close.focus();

    const release = resume(doc as never);
    close.dispatchEvent(new FakeEvent("click"));
    release();

    expect({ alert: doc.root.querySelector("#alert"), focused: doc.activeElement?.id }).toEqual({ alert: null, focused: "region" });
  });
});

describe("copy-button scope", () => {
  it("writes the pressed button's text to the clipboard", async () => {
    const { doc, el } = createFakeTree();
    const written: string[] = [];
    Object.assign(doc.defaultView.navigator, {
      clipboard: {
        writeText: (text: string) => {
          written.push(text);
          return Promise.resolve();
        },
      },
    });
    const button = el("BUTTON", { "data-scope": COPY_BUTTON_SCOPE, "data-on-click": "copy", [COPY_BUTTON_ATTRS.value]: "JBSWY3DPEHPK3PXP" });
    doc.root.append(button);

    const release = resume(doc as never);
    button.dispatchEvent(new FakeEvent("click"));
    release();
    await Promise.resolve();

    expect(written).toEqual(["JBSWY3DPEHPK3PXP"]);
  });
});

describe("download-button scope", () => {
  it("builds the file from the pressed button's text", async () => {
    const { doc, el } = createFakeTree();
    const blobs: Blob[] = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = (blob: Blob) => {
      blobs.push(blob);
      return "blob:https://forge.test/1";
    };
    const button = el("BUTTON", {
      "data-scope": DOWNLOAD_BUTTON_SCOPE,
      "data-on-click": "download",
      [DOWNLOAD_BUTTON_ATTRS.value]: "AAAA-BBBB",
      [DOWNLOAD_BUTTON_ATTRS.filename]: "codes.txt",
    });
    doc.root.append(button);
    const createElement = doc.createElement.bind(doc);
    doc.createElement = (tag: string) => Object.assign(createElement(tag), { click: () => {} });

    try {
      const release = resume(doc as never);
      button.dispatchEvent(new FakeEvent("click"));
      release();
    } finally {
      URL.createObjectURL = original;
    }

    expect(await Promise.all(blobs.map((blob) => blob.text()))).toEqual(["AAAA-BBBB"]);
  });
});

describe("print-button scope", () => {
  it("opens the print dialog of the window the pressed button is in", () => {
    const { doc, el } = createFakeTree();
    let prints = 0;
    Object.assign(doc.defaultView, { print: () => (prints += 1) });
    const button = el("BUTTON", { "data-scope": PRINT_BUTTON_SCOPE, "data-on-click": "print" });
    doc.root.append(button);

    const release = resume(doc as never);
    button.dispatchEvent(new FakeEvent("click"));
    release();

    expect(prints).toBe(1);
  });
});
