import { ANNOUNCE_COPY_CHANNEL } from "../contracts/announcer-contract";
import { COPY_BUTTON_ATTRS, COPY_BUTTON_RESET_MS, COPY_BUTTON_STATES } from "../contracts/copy-button-contract";
import { applyStateToElement } from "../contracts/state-attrs";
import { announce } from "./announce";
import { readOwnerWindow } from "./dom";

const pendingResets = new WeakMap<HTMLElement, number>();

function showOutcome(button: HTMLElement, outcome: keyof typeof COPY_BUTTON_STATES): void {
  const win = readOwnerWindow(button);
  win.clearTimeout(pendingResets.get(button));
  applyStateToElement(button, { state: COPY_BUTTON_STATES[outcome] });
  // warden-allow forge-client-timer-cleared — a press mounts no controller; the next press on the button clears it
  const timer = win.setTimeout(() => {
    pendingResets.delete(button);
    applyStateToElement(button, { state: "" });
  }, COPY_BUTTON_RESET_MS);
  pendingResets.set(button, timer);
}

/** Writes a `CopyButton`'s text to the clipboard, then speaks and shows whether it landed; a browser with no clipboard, or one that refuses, is a failure. @internal */
export async function copyToClipboard(button: HTMLElement): Promise<void> {
  const report = (outcome: keyof typeof COPY_BUTTON_STATES) => {
    announce(button.getAttribute(COPY_BUTTON_ATTRS[outcome]) ?? "", { channel: ANNOUNCE_COPY_CHANNEL, repeat: true, within: button });
    showOutcome(button, outcome);
  };
  // `navigator.clipboard` is absent outside a secure context, so it is read as optional rather than trusted to exist.
  const clipboard: Clipboard | undefined = readOwnerWindow(button).navigator.clipboard;
  try {
    if (!clipboard) throw new Error("no clipboard");
    await clipboard.writeText(button.getAttribute(COPY_BUTTON_ATTRS.value) ?? "");
  } catch {
    report("failed");
    return;
  }
  report("copied");
}
