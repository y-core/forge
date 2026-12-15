import { ANNOUNCE_COPY_CHANNEL } from "../contracts/announcer-contract";
import { COPY_BUTTON_ATTRS } from "../contracts/copy-button-contract";
import { announce } from "./announce";
import { readOwnerWindow } from "./dom";

/** Writes a `CopyButton`'s text to the clipboard and speaks whether it landed; a browser with no clipboard, or one that refuses, is a failure. @internal */
export async function copyToClipboard(button: HTMLElement): Promise<void> {
  const speak = (attr: string) => announce(button.getAttribute(attr) ?? "", { channel: ANNOUNCE_COPY_CHANNEL, repeat: true, within: button });
  // `navigator.clipboard` is absent outside a secure context, so it is read as optional rather than trusted to exist.
  const clipboard: Clipboard | undefined = readOwnerWindow(button).navigator.clipboard;
  try {
    if (!clipboard) throw new Error("no clipboard");
    await clipboard.writeText(button.getAttribute(COPY_BUTTON_ATTRS.value) ?? "");
  } catch {
    speak(COPY_BUTTON_ATTRS.failed);
    return;
  }
  speak(COPY_BUTTON_ATTRS.copied);
}
