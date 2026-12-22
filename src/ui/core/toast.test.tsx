import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { TOAST_CONTAINER_SCOPE } from "../contracts/toast-contract";
import { TONES } from "../contracts/vocabulary";
import { Toast } from "./toast";

const textOf = (html: string) => html.replaceAll(/<[^>]*>/g, "");
const slotsOf = (html: string) => [...html.matchAll(/data-slot="([^"]+)"/g)].map((match) => match[1]);

describe("Toast", () => {
  it("renders the whole notification exactly, with forwarded values escaped", async () => {
    expect(
      await render(
        <Toast id='t1' data-testid='toast' data-note='a&b'>
          Hello
        </Toast>,
      ),
    ).toBe(
      '<div data-slot="toast" data-tone="neutral" data-appearance="soft" class="pointer-events-auto relative flex w-full items-start gap-3 rounded-box border-field' +
        " py-4 ps-4 pe-4 shadow-lg [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)]" +
        " [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)]" +
        " border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" +
        '" id="t1" data-testid="toast" data-note="a&amp;b">' +
        '<div data-slot="toast-body" class="flex-1 space-y-1">Hello</div></div>',
    );
  });

  it("claims no role and no live region of its own, since the page's `<Announcer />` speaks it", async () => {
    const html = await render(<Toast>Message</Toast>);

    expect(readAttributes(html)).toEqual({ "data-slot": "toast", "data-tone": "neutral", "data-appearance": "soft" });
    expect(slotsOf(html)).toEqual(["toast", "toast-body"]);
  });

  it("stamps the tone it was given and swaps the whole palette rather than overlaying a second one", async () => {
    const tones = ["success", "info", "warning", "destructive"] as const;
    const neutral = await render(<Toast>Message</Toast>);
    const rendered = await Promise.all(tones.map((tone) => render(<Toast tone={tone}>Message</Toast>)));

    expect(
      rendered.map((html) => {
        const { added, dropped } = diffClasses(html, neutral);
        return {
          tone: readAttribute(html, "data-tone"),
          palette: added[0],
          beyondPalette: [...added, ...dropped].filter((t) => !t.startsWith("[--tone")),
        };
      }),
    ).toEqual([
      { tone: "success", palette: "[--tone-fg:var(--color-success-foreground)]", beyondPalette: [] },
      { tone: "info", palette: "[--tone-fg:var(--color-info-foreground)]", beyondPalette: [] },
      { tone: "warning", palette: "[--tone-fg:var(--color-warning-foreground)]", beyondPalette: [] },
      { tone: "destructive", palette: "[--tone-fg:var(--color-destructive-foreground)]", beyondPalette: [] },
    ]);
  });

  it("gives a dismissible toast a close button, the toast scope, and the end padding that button needs", async () => {
    const html = await render(<Toast dismissible>Message</Toast>);

    expect(readAttributes(html)).toEqual({
      "data-slot": "toast",
      "data-tone": "neutral",
      "data-appearance": "soft",
      "data-scope": "toast",
      "data-island-state": "{}",
    });
    expect(diffClasses(html, await render(<Toast>Message</Toast>))).toEqual({ added: ["pe-10"], dropped: ["pe-4"] });
    expect(readAttributes(html, 'data-slot="toast-close"')).toEqual({
      type: "button",
      "data-slot": "toast-close",
      "aria-label": "Dismiss notification",
      "data-on-click": "dismiss",
    });
  });

  it("paints no hover fill on the panel in any tone or appearance, since the panel takes no pointer action", async () => {
    const appearances = ["solid", "soft"] as const;
    const panels = await Promise.all(
      TONES.flatMap((tone) => appearances.map((appearance) => render(<Toast {...{ tone, appearance }}>Message</Toast>))),
    );
    expect(panels.flatMap((html) => readClasses(html).filter((token) => token.startsWith("hover:")))).toEqual([]);
  });

  it("paints the close button at full strength on a 32px target, with no opacity utility dimming the glyph", async () => {
    expect(readClasses(await render(<Toast dismissible>Message</Toast>), 'data-slot="toast-close"')).toEqual([
      "absolute",
      "end-2",
      "top-2",
      "inline-flex",
      "size-8",
      "items-center",
      "justify-center",
      "rounded-sm",
      "focus-ring",
      "hover:outline-1",
      "hover:-outline-offset-1",
      "hover:outline-current",
      "hover:outline-solid",
    ]);
  });

  it("hands the controller a duration in island state once there is a timer to run", async () => {
    const html = await render(<Toast duration={3000}>Message</Toast>);

    expect(readAttribute(html, "data-scope")).toBe("toast");
    expect(readAttribute(html, "data-island-state")).toBe("{&quot;duration&quot;:3000}");
  });

  it("stays inert with no scope when a duration of 0 leaves nothing for a controller to do", async () => {
    expect(readAttributes(await render(<Toast duration={0}>Message</Toast>))).toEqual({
      "data-slot": "toast",
      "data-tone": "neutral",
      "data-appearance": "soft",
    });
  });

  it("keeps a duration of 0 in island state, distinguishable from a duration never passed", async () => {
    const zero = await render(
      <Toast dismissible duration={0}>
        Message
      </Toast>,
    );

    expect(readAttribute(zero, "data-island-state")).toBe("{&quot;duration&quot;:0}");
    expect(readAttribute(await render(<Toast dismissible>Message</Toast>), "data-island-state")).toBe("{}");
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Toast class='my-toast'>Hello</Toast>)).at(-1)).toBe("my-toast");
  });
});

describe("Toast.Container", () => {
  it("is a named, visual stack that resumes as a scope and opens no live region, defaulting to the bottom right", async () => {
    const html = await render(<Toast.Container />);

    expect(readAttributes(html)).toEqual({
      "data-slot": "toast-container",
      "data-scope": TOAST_CONTAINER_SCOPE,
      "data-position": "bottom-right",
      "aria-label": "Notifications",
    });
    expect(readClasses(html).filter((token) => token === "fixed" || token === "z-50")).toEqual(["fixed", "z-50"]);
  });

  it("moves the stack to the corner it was asked for and abandons the one it left", async () => {
    const positions = ["top-left", "top-center", "top-right"] as const;
    const bottomRight = await render(<Toast.Container />);
    const rendered = await Promise.all(positions.map((position) => render(<Toast.Container position={position} />)));

    expect(rendered.map((html) => readAttribute(html, "data-position"))).toEqual([...positions]);
    expect(rendered.map((html) => diffClasses(html, bottomRight))).toEqual([
      { added: ["top-4", "left-4", "items-start"], dropped: ["bottom-4", "right-4", "items-end"] },
      { added: ["top-4", "left-1/2", "-translate-x-1/2", "items-center"], dropped: ["bottom-4", "right-4", "items-end"] },
      { added: ["top-4"], dropped: ["bottom-4"] },
    ]);
  });

  it("nests the toasts it was given inside the stack its scope announces from", async () => {
    expect(
      slotsOf(
        await render(
          <Toast.Container>
            <Toast>Hello</Toast>
          </Toast.Container>,
        ),
      ),
    ).toEqual(["toast-container", "toast", "toast-body"]);
  });

  it("forwards an id and a data attribute through the spread", async () => {
    expect(readAttributes(await render(<Toast.Container id='toasts' data-testid='container' />))).toEqual({
      "data-slot": "toast-container",
      "data-scope": TOAST_CONTAINER_SCOPE,
      "data-position": "bottom-right",
      "aria-label": "Notifications",
      id: "toasts",
      "data-testid": "container",
    });
  });
});

describe("Toast.Title and Toast.Description", () => {
  it("names the title and the description apart, so a stylesheet can weight one over the other", async () => {
    const title = await render(<Toast.Title>Success</Toast.Title>);
    const description = await render(<Toast.Description>Your changes were saved.</Toast.Description>);

    expect([readAttributes(title), readAttributes(description)]).toEqual([{ "data-slot": "toast-title" }, { "data-slot": "toast-description" }]);
    expect([textOf(title), textOf(description)]).toEqual(["Success", "Your changes were saved."]);
  });

  it("forwards an id onto the title and an escaped value onto the description", async () => {
    expect(readAttributes(await render(<Toast.Title id='tt'>Saved</Toast.Title>))).toEqual({ "data-slot": "toast-title", id: "tt" });
    expect(readAttributes(await render(<Toast.Description data-note='a&b'>Detail</Toast.Description>))).toEqual({
      "data-slot": "toast-description",
      "data-note": "a&amp;b",
    });
  });
});
