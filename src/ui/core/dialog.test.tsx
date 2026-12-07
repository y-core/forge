/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import type { JSXNode } from "../../render/jsx/types";
import { readAttribute, readAttributes, readClasses, readInnerMarkup, findTag, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { Dialog } from "./dialog";

describe("Dialog", () => {
  it("renders the whole dialog exactly, caller class merged last and children escaped", async () => {
    expect(
      await render(
        <Dialog id='confirm' titled class='w-96' data-note="a&b's">
          {`R&D's <plan>`}
        </Dialog>,
      ),
    ).toBe(
      '<dialog id="confirm" data-slot="dialog" aria-labelledby="confirm-title" closedby="any"' +
        ' class="rounded-box border-field border-border bg-popover text-popover-foreground shadow-lg w-96" data-note="a&amp;b&#39;s">' +
        "R&amp;D&#39;s &lt;plan&gt;</dialog>",
    );
  });

  it("names a heading it has not seen and opts into light dismiss, both derived from the one written id", async () => {
    expect(
      readAttributes(
        await render(
          <Dialog id='confirm' titled>
            Body
          </Dialog>,
        ),
      ),
    ).toEqual({ id: "confirm", "data-slot": "dialog", "aria-labelledby": "confirm-title", closedby: "any" });
  });

  // Both attributes together is the one markup `showModal()` throws `InvalidStateError` on, and the
  // reader is left with no dialog at all — so `openModal` wins and `open` never reaches the markup.
  it("drops the non-modal open attribute when the caller asks for a modal as well", async () => {
    const attrs = readAttributes(await render(<Dialog id='confirm' titled open openModal />));

    expect(attrs["data-open-modal"]).toBe("");
    expect(attrs["data-scope"]).toBe("dialog");
    expect(attrs.open).toBeUndefined();
  });

  it("still renders a plain open dialog non-modal, with neither scope nor modal marker", async () => {
    const attrs = readAttributes(await render(<Dialog id='confirm' titled open />));

    expect(attrs.open).toBe("");
    expect(attrs["data-scope"]).toBeUndefined();
  });

  it("leaves a plain open dialog without closedby, so an outside click or a stray Escape cannot dismiss it", async () => {
    expect(readAttributes(await render(<Dialog id='confirm' titled open />)).closedby).toBeUndefined();
  });

  it("dismisses an alert dialog on a close request only, never on a backdrop click", async () => {
    expect(readAttributes(await render(<Dialog id='confirm' titled alert />)).closedby).toBe("closerequest");
  });
});

describe("Dialog.Title", () => {
  it("derives its id from the dialog's, so aria-labelledby resolves to the rendered heading", async () => {
    const html = await render(
      <Dialog id='confirm' titled>
        <Dialog.Title for='confirm'>Delete project?</Dialog.Title>
      </Dialog>,
    );

    expect(readAttribute(html, "id", 'data-slot="dialog-title"')).toBe("confirm-title");
    expect(readAttribute(html, "aria-labelledby", 'data-slot="dialog"')).toBe("confirm-title");
  });

  it("renders each level as its own tag, leaving the slot token, the derived id and the class untouched", async () => {
    const base = await render(<Dialog.Title for='confirm'>t</Dialog.Title>);

    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const html = await render(
        <Dialog.Title for='confirm' level={level}>
          t
        </Dialog.Title>,
      );

      expect(findTag(html).startsWith(`<h${level} `)).toBe(true);
      expect(readAttributes(html)).toEqual({ "data-slot": "dialog-title", id: "confirm-title" });
      expect(readClasses(html)).toEqual(readClasses(base));
      expect(readInnerMarkup(html)).toBe("t");
    }
  });
});

describe("Dialog.Trigger", () => {
  it("opens the dialog as a modal through an invoker command, needing no script of its own", async () => {
    const html = await render(<Dialog.Trigger for='confirm'>Open</Dialog.Trigger>);

    expect(readAttributes(html)).toEqual({ type: "button", "data-slot": "dialog-trigger", command: "show-modal", commandfor: "confirm" });
    expect(readInnerMarkup(html)).toBe("Open");
  });
});

describe("Dialog.Close", () => {
  it("closes the dialog outright by default, through the same invoker mechanism", async () => {
    expect(readAttributes(await render(<Dialog.Close for='confirm'>Cancel</Dialog.Close>))).toEqual({
      type: "button",
      "data-slot": "dialog-close",
      command: "close",
      commandfor: "confirm",
    });
  });

  it("runs the cancelable close-request algorithm instead when the caller asks for one", async () => {
    expect(
      readAttribute(
        await render(
          <Dialog.Close for='confirm' request>
            Cancel
          </Dialog.Close>,
        ),
        "command",
      ),
    ).toBe("request-close");
  });
});

describe("Dialog.Trigger and Dialog.Close — the sm button box", () => {
  const invokers = [Dialog.Trigger, Dialog.Close] as const;

  it("clears the Floor bare, with the sm height, a focus ring and an unpainted border", async () => {
    for (const Invoker of invokers) {
      const classes = readClasses(await render(<Invoker for='confirm'>Go</Invoker>));

      for (const token of ["h-control-sm", "focus-ring", "border-transparent"]) expect(classes).toContain(token);
    }
  });

  it("lets a caller's conflicting class evict the box's own while the height stays", async () => {
    for (const Invoker of invokers) {
      const classes = readClasses(
        await render(
          <Invoker for='confirm' class='px-6 text-base'>
            Go
          </Invoker>,
        ),
      );

      for (const token of ["px-6", "text-base", "h-control-sm"]) expect(classes).toContain(token);
      expect(classes).not.toContain("px-3");
      expect(classes).not.toContain("text-sm");
    }
  });

  it('squares the box with no inline padding under shape="icon", so an icon child keeps its size', async () => {
    for (const Invoker of invokers) {
      const html = await render(
        <Invoker for='confirm' shape='icon'>
          <svg class='size-4' />
        </Invoker>,
      );
      const classes = readClasses(html);

      for (const token of ["w-control-sm", "px-0", "h-control-sm", "focus-ring"]) expect(classes).toContain(token);
      expect(classes).not.toContain("px-3");
      expect(readAttributes(html)).not.toHaveProperty("shape");
    }
  });
});

describe("Dialog sections", () => {
  it("renders the three bands as divs under their own slot tokens", async () => {
    expect(readAttributes(await render(<Dialog.Header>Delete project</Dialog.Header>))).toEqual({ "data-slot": "dialog-header" });
    expect(readAttributes(await render(<Dialog.Content>This cannot be undone.</Dialog.Content>))).toEqual({ "data-slot": "dialog-content" });
    expect(readAttributes(await render(<Dialog.Footer>Actions</Dialog.Footer>))).toEqual({ "data-slot": "dialog-footer" });
  });

  it("rules the header off below and the footer off above, so the body reads as the panel between them", async () => {
    expect(readClasses(await render(<Dialog.Header>h</Dialog.Header>)).filter((token) => token.startsWith("border-"))).toEqual([
      "border-b",
      "border-border",
    ]);
    expect(readClasses(await render(<Dialog.Footer>f</Dialog.Footer>)).filter((token) => token.startsWith("border-"))).toEqual([
      "border-t",
      "border-border",
    ]);
  });

  it("lets a caller's padding evict the section default rather than stacking a second one", async () => {
    expect(
      diffClasses(await render(<Dialog.Content class='p-2'>Body</Dialog.Content>), await render(<Dialog.Content>Body</Dialog.Content>)),
    ).toEqual({ added: ["p-2"], dropped: ["px-6", "py-5"] });
  });
});

// APG's Alert and Message Dialogs: the container is an `alertdialog` named by its title and described
// by its message, so a reader landing on "Cancel" hears the consequence rather than the button alone.
describe("Dialog — the alert-dialog shape", () => {
  it("announces as an alert dialog and points at the message it renders, both on the caller's word", async () => {
    const html = await render(
      <Dialog id='confirm' titled alert described>
        <Dialog.Title for='confirm'>Delete project?</Dialog.Title>
        <Dialog.Description for='confirm'>Every environment attached to it goes too.</Dialog.Description>
      </Dialog>,
    );

    expect(readAttribute(html, "role", 'data-slot="dialog"')).toBe("alertdialog");
    expect(readAttribute(html, "aria-describedby", 'data-slot="dialog"')).toBe("confirm-description");
    expect(readAttribute(html, "id", 'data-slot="dialog-description"')).toBe("confirm-description");
  });

  it("is an ordinary dialog with no description reference unless asked for both", async () => {
    const attrs = readAttributes(await render(<Dialog id='confirm' titled />));

    expect(attrs).not.toHaveProperty("role");
    expect(attrs).not.toHaveProperty("aria-describedby");
  });
});

describe("Dialog composition", () => {
  it("links a trigger and a close to the dialog by the one id the caller wrote", async () => {
    const html = await render(
      <>
        <Dialog.Trigger for='confirm'>Delete…</Dialog.Trigger>
        <Dialog id='confirm' titled>
          <p>Are you sure?</p>
          <Dialog.Close for='confirm'>Cancel</Dialog.Close>
        </Dialog>
      </>,
    );

    expect(readAttribute(html, "id", 'data-slot="dialog"')).toBe("confirm");
    expect(readAttribute(html, "commandfor", 'data-slot="dialog-trigger"')).toBe("confirm");
    expect(readAttribute(html, "commandfor", 'data-slot="dialog-close"')).toBe("confirm");
  });
});

describe("Dialog — the name the root resolves to", () => {
  it("takes the caller's own name and drops the derived reference, which would name a heading they did not write", async () => {
    const byRef = readAttributes(
      await render(
        <Dialog id='confirm' labelledby='filters-trigger'>
          Body
        </Dialog>,
      ),
    );
    const byLabel = readAttributes(
      await render(
        <Dialog id='confirm' label='Filters'>
          Body
        </Dialog>,
      ),
    );

    expect(byRef["aria-labelledby"]).toBe("filters-trigger");
    expect(byLabel["aria-labelledby"]).toBeUndefined();
    expect(byLabel["aria-label"]).toBe("Filters");
  });

  // A widened type is how the union is escaped in practice — a spread of a wider object, an `as`, or
  // a `.js` consumer — so the mechanism is asserted where the type is not the thing holding it.
  it("emits no reference at all when the caller asserted nothing, reached through a widened type", async () => {
    const widened = Dialog as unknown as (props: { id: string }) => JSXNode;
    const attrs = readAttributes(await render(widened({ id: "confirm" })));

    expect(attrs).not.toHaveProperty("aria-labelledby");
    expect(attrs).not.toHaveProperty("aria-label");
  });

  // Single-pass SSR cannot see whether a `.Title` child exists, so the derived reference is emitted
  // on the caller's word: `titled` is that word, and naming nothing at all no longer type-checks.
  it("cannot be rendered without a name, and the reference it does emit resolves to its own title", async () => {
    // @ts-expect-error — one of `label`, `labelledby` or `titled` is required.
    const unnamed = <Dialog id='confirm'>Body</Dialog>;
    void unnamed;

    const html = await render(
      <Dialog id='confirm' titled>
        <Dialog.Title for='confirm'>Delete project?</Dialog.Title>
      </Dialog>,
    );
    const named = readAttribute(html, "aria-labelledby", 'data-slot="dialog"');

    expect(named).toBe("confirm-title");
    expect(findTag(html, `id="${named}"`).startsWith("<h2 ")).toBe(true);
  });
});

describe("Dialog — a caller's aria-describedby joins the description reference rather than replacing it", () => {
  it("lists the caller's id ahead of the description it renders", async () => {
    expect(
      readAttribute(
        await render(
          <Dialog id='confirm' titled described aria-describedby='hint'>
            <Dialog.Title for='confirm'>Delete project?</Dialog.Title>
            <Dialog.Description for='confirm'>Every environment attached to it goes too.</Dialog.Description>
          </Dialog>,
        ),
        "aria-describedby",
        'data-slot="dialog"',
      ),
    ).toBe("hint confirm-description");
  });

  it("keeps the caller's id alone when the dialog renders no description", async () => {
    expect(readAttribute(await render(<Dialog id='confirm' titled aria-describedby='hint' />), "aria-describedby", 'data-slot="dialog"')).toBe(
      "hint",
    );
  });

  it("emits no reference for a blank caller id when the dialog renders no description", async () => {
    expect(readAttributes(await render(<Dialog id='confirm' titled aria-describedby='  ' />))).not.toHaveProperty("aria-describedby");
  });
});

describe("Dialog — a caller's aria-labelledby joins the derived name rather than replacing it", () => {
  it("lists the caller's id ahead of the title reference", async () => {
    expect(readAttribute(await render(<Dialog id='confirm' titled aria-labelledby='extra' />), "aria-labelledby", 'data-slot="dialog"')).toBe(
      "extra confirm-title",
    );
  });

  it("lists an id once when the caller repeats the one they named the dialog by", async () => {
    expect(readAttribute(await render(<Dialog id='confirm' labelledby='t' aria-labelledby='t' />), "aria-labelledby", 'data-slot="dialog"')).toBe(
      "t",
    );
  });
});
