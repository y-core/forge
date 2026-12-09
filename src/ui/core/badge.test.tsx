import { describe, expect, it } from "bun:test";

import { readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { TONES } from "../contracts/vocabulary";
import { Badge } from "./badge";

const chip = (props: Parameters<typeof Badge>[0] = {}) => render(<Badge {...props}>New</Badge>);

describe("Badge", () => {
  it("renders the whole chip exactly, caller class merged last and children escaped", async () => {
    expect(await render(<Badge class='uppercase'>{`R&D's`}</Badge>)).toBe(
      '<span data-slot="badge" data-tone="neutral" data-appearance="soft" class="inline-flex items-center rounded-selector border-field' +
        " font-medium px-2.5 py-0.5 text-xs [--tone:var(--color-foreground)] [--tone-fg:var(--color-background)]" +
        " [--tone-text:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-soft-fg:var(--color-foreground)]" +
        " [--tone-soft-border:var(--color-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg)" +
        ' [--focus-ring:var(--color-ring)] uppercase">R&amp;D&#39;s</span>',
    );
  });

  it("stamps both axes as attributes, so a variant is readable without reading a class list", async () => {
    expect(readAttributes(await chip())).toEqual({ "data-slot": "badge", "data-tone": "neutral", "data-appearance": "soft" });
  });

  it("names the tone it was given on the attribute a stylesheet and a reader both key on", async () => {
    expect(readAttributes(await chip({ tone: "warning", appearance: "solid" }))).toEqual({
      "data-slot": "badge",
      "data-tone": "warning",
      "data-appearance": "solid",
    });
  });

  it("swaps the whole tone palette rather than overlaying a second one", async () => {
    expect(diffClasses(await chip({ tone: "primary" }), await chip())).toEqual({
      added: [
        "[--tone:var(--color-primary)]",
        "[--tone-fg:var(--color-primary-foreground)]",
        "[--tone-text:var(--color-primary-text)]",
        "[--tone-soft:var(--color-primary-soft)]",
        "[--tone-soft-fg:var(--color-primary-soft-foreground)]",
        "[--tone-soft-border:var(--color-primary-soft-border)]",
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

  it("paints no hover fill in any tone or appearance, since a badge takes no pointer action", async () => {
    const appearances = ["solid", "soft", "outline"] as const;
    const chips = await Promise.all(TONES.flatMap((tone) => appearances.map((appearance) => chip({ tone, appearance }))));
    expect(chips.flatMap((html) => readClasses(html).filter((token) => token.startsWith("hover:")))).toEqual([]);
  });

  it("gives the solid appearance its own fill and evicts the soft one it conflicts with", async () => {
    expect(diffClasses(await chip({ appearance: "solid" }), await chip())).toEqual({
      added: ["border-transparent", "bg-(--tone)", "text-(--tone-fg)", "[--focus-ring:var(--tone-fg)]"],
      dropped: ["border-(--tone-soft-border)", "bg-(--tone-soft)", "text-(--tone-soft-fg)", "[--focus-ring:var(--color-ring)]"],
    });
  });

  it("gives the outline appearance a border in the tone's own text color and no fill", async () => {
    const { added } = diffClasses(await chip({ appearance: "outline" }), await chip());

    expect(added).toEqual(["border-(--tone-text)", "bg-transparent", "text-(--tone-text)"]);
  });

  it("tightens the padding and drops a type step at the sm size, which nothing but the classes says", async () => {
    expect(diffClasses(await chip({ size: "sm" }), await chip())).toEqual({
      added: ["px-2", "py-px", "text-[0.6875rem]"],
      dropped: ["px-2.5", "py-0.5", "text-xs"],
    });
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Badge class='uppercase'>New</Badge>)).at(-1)).toBe("uppercase");
  });

  it("forwards an id and a data attribute, with the value escaped", async () => {
    expect(
      readAttributes(
        await render(
          <Badge id='b1' data-note='a&b'>
            x
          </Badge>,
        ),
      ),
    ).toEqual({ "data-slot": "badge", "data-tone": "neutral", "data-appearance": "soft", id: "b1", "data-note": "a&amp;b" });
  });
});
