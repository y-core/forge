import { describe, expect, it } from "bun:test";

import { readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { Status } from "./status";

const dot = (props: Omit<Parameters<typeof Status>[0], "label"> = {}) => render(<Status label='Idle' {...props} />);

describe("Status", () => {
  it("renders the whole dot exactly, its label escaped and the caller class merged last", async () => {
    expect(await render(<Status label={`R&D's`} class='ring-2' />)).toBe(
      '<span role="img" aria-label="R&amp;D&#39;s" data-slot="status" data-tone="neutral" class="[--tone-fg:var(--color-background)]' +
        " [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)]" +
        " [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] inline-block rounded-selector" +
        ' bg-(--tone) size-2.5 ring-2"></span>',
    );
  });

  it("carries its whole meaning in an accessible name, since a colored dot announces nothing on its own", async () => {
    expect(readAttributes(await dot())).toEqual({ role: "img", "aria-label": "Idle", "data-slot": "status", "data-tone": "neutral" });
  });

  it("names the tone it was given on the attribute a stylesheet and a reader both key on", async () => {
    expect(readAttributes(await dot({ tone: "success" }))).toEqual({
      role: "img",
      "aria-label": "Idle",
      "data-slot": "status",
      "data-tone": "success",
    });
  });

  it("swaps the whole tone palette rather than overlaying a second one", async () => {
    expect(diffClasses(await dot({ tone: "success" }), await dot())).toEqual({
      added: [
        "[--tone-fg:var(--color-success-foreground)]",
        "[--tone-soft-border:var(--color-status-success-border)]",
        "[--tone-soft-fg:var(--color-status-success-subtle-foreground)]",
        "[--tone-soft:var(--color-status-success-subtle)]",
        "[--tone-text:var(--color-success-text)]",
        "[--tone:var(--color-success)]",
      ],
      dropped: [
        "[--tone-fg:var(--color-background)]",
        "[--tone-soft-border:var(--color-border)]",
        "[--tone-soft-fg:var(--color-foreground)]",
        "[--tone-soft:var(--color-muted)]",
        "[--tone-text:var(--color-foreground)]",
        "[--tone:var(--color-foreground)]",
      ],
    });
  });

  it("exchanges one size class at lg rather than stacking a second diameter", async () => {
    expect(diffClasses(await dot({ size: "lg" }), await dot())).toEqual({ added: ["size-3"], dropped: ["size-2.5"] });
  });

  it("exchanges one size class at sm rather than stacking a second diameter", async () => {
    expect(diffClasses(await dot({ size: "sm" }), await dot())).toEqual({ added: ["size-2"], dropped: ["size-2.5"] });
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await dot({ class: "ring-2" })).at(-1)).toBe("ring-2");
  });

  it("forwards an id and a data attribute, with the value escaped", async () => {
    expect(readAttributes(await dot({ id: "s1", "data-note": "a&b" }))).toEqual({
      role: "img",
      "aria-label": "Idle",
      "data-slot": "status",
      "data-tone": "neutral",
      id: "s1",
      "data-note": "a&amp;b",
    });
  });

  it("composes an inherited slot token after its own, so both stylesheets still reach it", async () => {
    expect(readAttributes(await dot({ "data-slot": "inherited" }))).toEqual({
      role: "img",
      "aria-label": "Idle",
      "data-slot": "status inherited",
      "data-tone": "neutral",
    });
  });
});
