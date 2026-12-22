import { ANNOUNCE_DOWNLOAD_CHANNEL } from "../contracts/announcer-contract";
import { DOWNLOAD_BUTTON_ATTRS } from "../contracts/download-button-contract";
import { announce } from "./announce";
import { readOwnerDocument, readOwnerWindow } from "./dom";

// Revoked after a delay, not at once: Firefox and Safari read the URL after `click()` returns.
const REVOKE_DELAY_MS = 10_000;

/** Saves a `DownloadButton`'s text as a file through a temporary `blob:` link, and speaks whether the browser was handed it. @internal */
export function downloadValue(button: HTMLElement): void {
  const speak = (attr: string) => announce(button.getAttribute(attr) ?? "", { channel: ANNOUNCE_DOWNLOAD_CHANNEL, repeat: true, within: button });
  const doc = readOwnerDocument(button);
  const win = readOwnerWindow(button);
  const realmUrl = (win as Window & { URL: typeof URL }).URL;
  let url: string;
  try {
    const blob = new Blob([button.getAttribute(DOWNLOAD_BUTTON_ATTRS.value) ?? ""], {
      type: button.getAttribute(DOWNLOAD_BUTTON_ATTRS.mediaType) ?? "",
    });
    url = realmUrl.createObjectURL(blob);
  } catch {
    speak(DOWNLOAD_BUTTON_ATTRS.failed);
    return;
  }
  const link = doc.createElement("a");
  link.href = url;
  link.download = button.getAttribute(DOWNLOAD_BUTTON_ATTRS.filename) ?? "";
  link.hidden = true;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  // warden-allow forge-client-timer-cleared — fire-and-forget: revoking the object URL must outlive the click that started the download
  win.setTimeout(() => realmUrl.revokeObjectURL(url), REVOKE_DELAY_MS);
  speak(DOWNLOAD_BUTTON_ATTRS.started);
}
