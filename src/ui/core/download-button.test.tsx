import { describe, expect, it } from "bun:test";

import { readAttributes, readClasses, readInnerMarkup } from "../../testing/markup";
import { render } from "../../testing/render";
import { DownloadButton } from "./download-button";

describe("DownloadButton", () => {
  it("renders a neutral outline button carrying its file, its two messages and the download action, escaped", async () => {
    expect(await render(<DownloadButton value={`R&D's "k" <x>`} filename='recovery-codes.txt' />)).toBe(
      '<button type="button" data-slot="download-button" class="state-busy state-disabled inline-flex items-center justify-center gap-2' +
        " rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm" +
        " [--tone:var(--color-foreground)] [--tone-fg:var(--color-background)] [--tone-text:var(--color-foreground)] [--tone-soft:var(--color-muted)]" +
        " [--tone-soft-fg:var(--color-foreground)] [--tone-soft-border:var(--color-border)] bg-transparent [--focus-ring:var(--color-ring)]" +
        ' border-input text-foreground hover:bg-accent hover:text-accent-foreground print:hidden" data-scope="download-button"' +
        ' data-download-value="R&amp;D&#39;s &quot;k&quot; &lt;x&gt;" data-download-filename="recovery-codes.txt"' +
        ' data-download-type="text/plain;charset=utf-8" data-download-started="Download started"' +
        ' data-download-failed="Download failed. Copy the text from the page instead." data-on-click="download">Download</button>',
    );
  });

  it("takes the caller's media type, messages, label, class and slot", async () => {
    const html = await render(
      <DownloadButton
        value='{}'
        filename='codes.json'
        mediaType='application/json'
        startedMessage='Codes saved'
        failedMessage='Codes not saved'
        class='w-full'
        data-slot='codes-download'>
        Download codes
      </DownloadButton>,
    );

    expect({ attrs: readAttributes(html), classes: readClasses(html).slice(-2), label: readInnerMarkup(html) }).toEqual({
      attrs: {
        type: "button",
        "data-slot": "download-button codes-download",
        "data-scope": "download-button",
        "data-download-value": "{}",
        "data-download-filename": "codes.json",
        "data-download-type": "application/json",
        "data-download-started": "Codes saved",
        "data-download-failed": "Codes not saved",
        "data-on-click": "download",
      },
      classes: ["print:hidden", "w-full"],
      label: "Download codes",
    });
  });

  it.each(["recovery-codes.txt", "Recovery codes (Forge).txt", "a.TXT", "codes.v2.csv"])("accepts %p as a filename", async (filename) => {
    expect(readAttributes(await render(<DownloadButton value='x' filename={filename} />))["data-download-filename"]).toBe(filename);
  });

  it.each([
    ["an empty name", ""],
    ["a name with no extension", "recovery-codes"],
    ["a trailing dot", "recovery-codes."],
    ["a hidden file", ".txt"],
    ["a leading dot", ".codes.txt"],
    ["a forward slash", "../codes.txt"],
    ["a directory", "keys/codes.txt"],
    ["a backslash", "keys\\codes.txt"],
    ["a newline", "codes\n.txt"],
    ["a NUL", "codes\u0000.txt"],
    ["a C1 control", "codes\u0085.txt"],
    ["a Windows drive colon", "C:codes.txt"],
    ["a Windows-reserved character", "codes?.txt"],
  ])("refuses %s as a filename, while rendering", (_case, filename) => {
    expect(() => render(<DownloadButton value='x' filename={filename} />)).toThrow(RangeError);
  });
});
