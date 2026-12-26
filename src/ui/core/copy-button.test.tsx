import { describe, expect, it } from "bun:test";

import { readAttributes, readClasses, readInnerMarkup } from "../../testing/markup";
import { render } from "../../testing/render";
import { CopyButton } from "./copy-button";

const NEUTRAL_OUTLINE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap" +
  " focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)]" +
  " [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)]" +
  " [--tone:var(--color-foreground)] bg-transparent [--focus-ring:var(--color-ring)] border-input text-foreground hover:bg-accent" +
  " hover:text-accent-foreground relative print:hidden";

describe("CopyButton", () => {
  it("renders a neutral outline button carrying its text, its two messages and the copy action, escaped", async () => {
    expect(await render(<CopyButton value={`R&D's "k" <x>`} />)).toBe(
      `<button type="button" data-slot="copy-button" class="${NEUTRAL_OUTLINE}" data-scope="copy-button"` +
        ' data-copy-value="R&amp;D&#39;s &quot;k&quot; &lt;x&gt;" data-copy-copied="Copied to the clipboard"' +
        ' data-copy-failed="Copy failed. Select the text and copy it yourself." data-on-click="copy">Copy</button>',
    );
  });

  it("speaks the caller's messages and shows the caller's label in place of the defaults", async () => {
    const html = await render(
      <CopyButton value='K' copiedMessage='Key copied' failedMessage='Key not copied'>
        Copy key
      </CopyButton>,
    );

    expect({ attrs: readAttributes(html), label: readInnerMarkup(html) }).toEqual({
      attrs: {
        type: "button",
        "data-slot": "copy-button",
        "data-scope": "copy-button",
        "data-copy-value": "K",
        "data-copy-copied": "Key copied",
        "data-copy-failed": "Key not copied",
        "data-on-click": "copy",
      },
      label: "Copy key",
    });
  });

  it("stays a button and stays hidden in print whatever class or tone the caller passes", async () => {
    const html = await render(<CopyButton value='K' tone='primary' appearance='solid' class='w-full' />);

    expect({ type: readAttributes(html).type, classes: readClasses(html).slice(-2) }).toEqual({
      type: "button",
      classes: ["print:hidden", "w-full"],
    });
  });

  it("appends the caller's slot to its own, so the copy slot stays addressable", async () => {
    expect(readAttributes(await render(<CopyButton value='K' data-slot='setup-copy' />))["data-slot"]).toBe("copy-button setup-copy");
  });

  it("anchors its mark, and lets the caller's position class replace that anchor", async () => {
    const positions = async (cls?: string) =>
      readClasses(await render(<CopyButton value='K' class={cls} />)).filter((token) => token === "relative" || token === "absolute");

    expect({ own: await positions(), caller: await positions("absolute") }).toEqual({ own: ["relative"], caller: ["absolute"] });
  });
});
