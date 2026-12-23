/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttributes, readClasses, diffClasses, findElement, readInnerMarkup } from "../../testing/markup";
import { render } from "../../testing/render";
import { Link } from "./link";

const anchor = (props: Parameters<typeof Link>[0] = {}) => render(<Link {...props}>go</Link>);

describe("Link", () => {
  it("renders the whole anchor exactly, caller class merged last and children escaped", async () => {
    expect(
      await render(
        <Link decoration='plain' class='font-bold' id='l1' data-note='a&b'>
          {`R&D's`}
        </Link>,
      ),
    ).toBe(
      '<a data-slot="link" data-tone="primary" data-decoration="plain" class="[--tone-fg:var(--color-primary-foreground)]' +
        " [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)]" +
        " [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)]" +
        ' rounded-sm text-(--tone-text) focus-ring-outset no-underline font-bold" id="l1" data-note="a&amp;b">R&amp;D&#39;s</a>',
    );
  });

  it("stamps both axes as attributes, so a variant is readable without reading a class list", async () => {
    expect(readAttributes(await anchor({ href: "/a" }))).toEqual({
      "data-slot": "link",
      "data-tone": "primary",
      "data-decoration": "underline",
      href: "/a",
    });
  });

  it("names the tone it was given on the attribute a stylesheet and a reader both key on", async () => {
    expect(readAttributes(await anchor({ tone: "warning", decoration: "hover" }))).toEqual({
      "data-slot": "link",
      "data-tone": "warning",
      "data-decoration": "hover",
    });
  });

  it("swaps the whole tone palette rather than overlaying a second one", async () => {
    expect(diffClasses(await anchor({ tone: "warning" }), await anchor())).toEqual({
      added: [
        "[--tone-fg:var(--color-warning-foreground)]",
        "[--tone-soft-border:var(--color-status-warning-border)]",
        "[--tone-soft-fg:var(--color-status-warning-subtle-foreground)]",
        "[--tone-soft:var(--color-status-warning-subtle)]",
        "[--tone-text:var(--color-warning-text)]",
        "[--tone:var(--color-warning)]",
      ],
      dropped: [
        "[--tone-fg:var(--color-primary-foreground)]",
        "[--tone-soft-border:var(--color-primary-soft-border)]",
        "[--tone-soft-fg:var(--color-primary-soft-foreground)]",
        "[--tone-soft:var(--color-primary-soft)]",
        "[--tone-text:var(--color-primary-text)]",
        "[--tone:var(--color-primary)]",
      ],
    });
  });

  it("holds the underline back until hover rather than leaving the resting one in place", async () => {
    expect(diffClasses(await anchor({ decoration: "hover" }), await anchor())).toEqual({
      added: ["no-underline", "hover:underline"],
      dropped: ["underline", "underline-offset-4"],
    });
  });

  it("drops the underline outright for the plain decoration, which is what distinguishes it from hover", async () => {
    expect(diffClasses(await anchor({ decoration: "plain" }), await anchor())).toEqual({
      added: ["no-underline"],
      dropped: ["underline", "underline-offset-4"],
    });
  });

  it("merges its own styling onto a single element child under asChild, the child's class winning a conflict", async () => {
    const html = await render(
      <Link asChild>
        <a href='/c' class='block'>
          kid
        </a>
      </Link>,
    );

    expect(readAttributes(html)).toEqual({ href: "/c", "data-tone": "primary", "data-decoration": "underline", "data-slot": "link" });
    expect(readClasses(html).at(-1)).toBe("block");
    expect([findElement(html, "a"), readInnerMarkup(html)]).toEqual([html, "kid"]);
  });

  it("throws when asChild receives no single element child", async () => {
    expect(() => render(<Link asChild>text</Link>)).toThrow(
      "Link with asChild requires exactly one JSX element child (e.g. an <a> from a router); received a string, number, fragment, array, or empty child instead.",
    );
  });
});

describe("Link — aria-disabled", () => {
  it("renders no href, which the platform would follow regardless, and stays a focus stop", async () => {
    const attrs = readAttributes(
      await render(
        <Link href='/x' aria-disabled='true'>
          Docs
        </Link>,
      ),
    );

    expect({ href: attrs.href, role: attrs.role, tabindex: attrs.tabindex }).toEqual({ href: undefined, role: "link", tabindex: "0" });
  });
});
