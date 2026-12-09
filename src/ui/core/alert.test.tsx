import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, findTag, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { TONES } from "../contracts/vocabulary";
import { Alert } from "./alert";

const callout = (props: Parameters<typeof Alert>[0] = {}) => render(<Alert {...props}>Message</Alert>);
const textNodes = (html: string) => html.split(/<[^>]+>/).filter(Boolean);

describe("Alert", () => {
  it("renders the whole callout exactly, forwarded attributes and children escaped", async () => {
    expect(await render(<Alert id='a1' data-note='a&b'>{`R&D's`}</Alert>)).toBe(
      '<div data-slot="alert" data-tone="neutral" data-appearance="soft" class="relative grid gap-1.5 rounded-box border-field py-3 ps-4' +
        " pe-4 text-sm [--tone:var(--color-foreground)] [--tone-fg:var(--color-background)] [--tone-text:var(--color-foreground)]" +
        " [--tone-soft:var(--color-muted)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft-border:var(--color-border)]" +
        " border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]" +
        '" id="a1" data-note="a&amp;b">R&amp;D&#39;s</div>',
    );
  });

  it("stamps both axes as attributes, so a variant is readable without reading a class list", async () => {
    expect(readAttributes(await callout())).toEqual({ "data-slot": "alert", "data-tone": "neutral", "data-appearance": "soft" });
  });

  it("carries no role at any tone, because the page's `<Announcer />` is its one live region", async () => {
    const tones = ["neutral", "primary", "destructive", "success", "warning", "info"] as const;
    const rendered = await Promise.all(tones.map((tone) => callout({ tone })));

    expect(rendered.map((html) => readAttribute(html, "role"))).toEqual(tones.map(() => ""));
  });

  it("takes a caller's role, which is how a callout that must announce gets to", async () => {
    expect(readAttributes(await callout({ role: "status" }))).toEqual({
      "data-slot": "alert",
      "data-tone": "neutral",
      "data-appearance": "soft",
      role: "status",
    });
  });

  it("swaps the whole tone palette rather than overlaying a second one", async () => {
    expect(diffClasses(await callout({ tone: "destructive" }), await callout())).toEqual({
      added: [
        "[--tone:var(--color-destructive)]",
        "[--tone-fg:var(--color-destructive-foreground)]",
        "[--tone-text:var(--color-destructive-text)]",
        "[--tone-soft:var(--color-status-danger-subtle)]",
        "[--tone-soft-fg:var(--color-status-danger-subtle-foreground)]",
        "[--tone-soft-border:var(--color-status-danger-border)]",
      ],
      dropped: [
        "[--tone:var(--color-foreground)]",
        "[--tone-fg:var(--color-background)]",
        "[--tone-text:var(--color-foreground)]",
        "[--tone-soft:var(--color-muted)]",
        "[--tone-soft-fg:var(--color-foreground)]",
        "[--tone-soft-border:var(--color-border)]",
      ],
    });
  });

  it("paints no hover fill on the panel in any tone or appearance, since the panel takes no pointer action", async () => {
    const appearances = ["solid", "soft"] as const;
    const panels = await Promise.all(TONES.flatMap((tone) => appearances.map((appearance) => callout({ tone, appearance }))));
    expect(panels.flatMap((html) => readClasses(html).filter((token) => token.startsWith("hover:")))).toEqual([]);
  });

  it("gives the solid appearance its own fill and evicts the soft one it conflicts with", async () => {
    expect(diffClasses(await callout({ tone: "success", appearance: "solid" }), await callout({ tone: "success" }))).toEqual({
      added: ["border-transparent", "bg-(--tone)", "text-(--tone-fg)", "[--focus-ring:var(--tone-fg)]"],
      dropped: ["border-(--tone-soft-border)", "bg-(--tone-soft)", "text-(--tone-soft-fg)", "[--focus-ring:var(--color-ring)]"],
    });
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await callout({ class: "my-custom" })).at(-1)).toBe("my-custom");
  });

  it("nests the title and the description as sibling slots, in the order they were given", async () => {
    const html = await render(
      <Alert>
        <Alert.Title>Status</Alert.Title>
        <Alert.Description>Everything is in sync.</Alert.Description>
      </Alert>,
    );

    expect(textNodes(html)).toEqual(["Status", "Everything is in sync."]);
  });

  it("forwards an attribute onto the title and the description rather than onto their parent", async () => {
    const html = await render(
      <Alert>
        <Alert.Title id='t1'>Status</Alert.Title>
        <Alert.Description role='note'>Detail</Alert.Description>
      </Alert>,
    );

    expect(readAttributes(html, 'data-slot="alert-title"')).toEqual({ "data-slot": "alert-title", id: "t1" });
    expect(readAttributes(html, 'data-slot="alert-description"')).toEqual({ "data-slot": "alert-description", role: "note" });
  });

  it("stamps the scope its dismiss controller registers, and widens the end padding to clear the button", async () => {
    const html = await callout({ dismissible: true });

    expect(readAttributes(html)).toEqual({ "data-slot": "alert", "data-tone": "neutral", "data-appearance": "soft", "data-scope": "alert" });
    expect(readAttributes(html, 'data-slot="alert-dismiss"')).toEqual({
      type: "button",
      "data-slot": "alert-dismiss",
      "aria-label": "Dismiss",
      "data-on-click": "dismiss",
    });
    expect(diffClasses(html, await callout())).toEqual({ added: ["pe-10"], dropped: ["pe-4"] });
    expect(textNodes(html)).toEqual(["Message", "×"]);
  });

  it("paints the dismiss button at full strength on a 32px target, with no opacity utility dimming the glyph", async () => {
    expect(readClasses(await callout({ dismissible: true }), 'data-slot="alert-dismiss"')).toEqual([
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

  it("renders neither the dismiss button nor the scope unless it was asked for one", async () => {
    const html = await callout();

    expect(findTag(html, 'data-slot="alert-dismiss"')).toBe("");
    expect(readAttribute(html, "data-scope")).toBe("");
  });
});
