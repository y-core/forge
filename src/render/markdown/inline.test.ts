import { describe, expect, test } from "bun:test";

import { MAX_DESTINATION_PARENS, MAX_LABEL_LENGTH } from "./definition";
import { parseMarkdown } from "./document";
import { renderMarkdownHtml } from "./html";
import { MARKDOWN_ELEMENTS } from "./html-schema";
import { parseInline } from "./inline";
import { SPEC_SCHEMA } from "./spec-schema.fixture";
import { commonmark } from "./syntax";
import type { MarkdownInline, MarkdownParagraph } from "./types";

function inlines(
  text: string,
  isDefined: (label: string) => boolean = () => false,
  isFootnoteDefined: (label: string) => boolean = () => false,
): MarkdownInline[] {
  const leaf: MarkdownParagraph = { type: "paragraph", start: 0, end: text.length, segments: [0, text.length, 0], children: [] };
  return parseInline(text, 0, leaf.segments, {
    isDefined,
    isFootnoteDefined,
    tableCell: false,
    syntax: commonmark,
    leaf,
    leafIndex: 0,
    container: null,
  });
}

function render(markdown: string): string {
  return renderMarkdownHtml(parseMarkdown(markdown), { schema: SPEC_SCHEMA });
}

const nested = (depth: number) => "(".repeat(depth) + "x" + ")".repeat(depth);

describe("link label lookahead", () => {
  test("looks a full reference label up only while it is at most 999 characters", () => {
    const asked: string[] = [];
    inlines(`[x][${"a".repeat(MAX_LABEL_LENGTH)}] [y][${"b".repeat(MAX_LABEL_LENGTH + 1)}]`, (label) => {
      asked.push(label);
      return false;
    });
    expect(asked).toContain("A".repeat(MAX_LABEL_LENGTH));
    expect(asked.every((label) => label.length <= MAX_LABEL_LENGTH)).toBe(true);
  });

  test("looks link text up as a shortcut label only while it is at most 999 characters", () => {
    const asked: number[] = [];
    inlines(`[${"a".repeat(MAX_LABEL_LENGTH)}] [${"b".repeat(MAX_LABEL_LENGTH + 1)}]`, (label) => {
      asked.push(label.length);
      return false;
    });
    expect(asked).toEqual([MAX_LABEL_LENGTH]);
  });
});

describe("footnote call label lookahead", () => {
  test("reads a call whose label holds at most 999 characters, a backslash escape counting as two", () => {
    const looked = (label: string) => {
      const asked: number[] = [];
      const nodes = inlines(
        `[^${label}]`,
        () => false,
        (found) => {
          asked.push(found.length);
          return true;
        },
      );
      return { asked, types: nodes.map((node) => node.type) };
    };
    const read = { asked: [999], types: ["footnoteReference"] };
    const text = { asked: [], types: ["text"] };
    expect([looked("a".repeat(999)), looked("a".repeat(1000))]).toEqual([read, text]);
    expect([looked(`${"a".repeat(997)}\\]`), looked(`${"a".repeat(998)}\\]`)]).toEqual([read, text]);
  });

  test("reads no call whose label holds a space, a tab, a line ending or a bracket, or whose closing bracket is escaped", () => {
    const calls = ["[^a b]", "[^a\tb]", "[^a\nb]", "[^a[b]", "[^a\\]"];
    const read = calls.filter((call) => {
      const nodes = inlines(
        call,
        () => false,
        () => true,
      );
      return nodes.some((node) => node.type === "footnoteReference");
    });
    expect(read).toEqual([]);
  });
});

describe("autolink scheme length", () => {
  const linked = (scheme: string) => inlines(`<${scheme}:x>`).map((node) => (node.type === "link" ? node.url : node.type));

  test("links a scheme of 2 to 32 characters, CommonMark's bounds, and leaves 1 or 33 as text", () => {
    const [longest, tooLong] = ["a".repeat(32), "a".repeat(33)];
    expect([linked("a"), linked("ab"), linked(longest), linked(tooLong)]).toEqual([["text"], ["ab:x"], [`${longest}:x`], ["text"]]);
  });

  test("leaves a scheme that does not start with a letter as text", () => {
    expect([linked("1ab"), linked("+ab")]).toEqual([["text"], ["text"]]);
  });
});

describe("U+0000", () => {
  test("is written as U+FFFD in text, a code span, a link's text, an indented code block and a fence", () => {
    expect(render("a\u0000b `c\u0000d` [e\u0000f](g)\n\n    h\u0000i\n\n```\nj\u0000k\n```\n")).toBe(
      '<p>a\u{fffd}b <code>c\u{fffd}d</code> <a href="g">e\u{fffd}f</a></p>\n<pre><code>h\u{fffd}i\n</code></pre>\n<pre><code>j\u{fffd}k\n</code></pre>',
    );
  });
});

describe("destination parenthesis depth", () => {
  test(`links through ${MAX_DESTINATION_PARENS} nested parentheses and leaves ${MAX_DESTINATION_PARENS + 1} as text`, () => {
    expect(inlines(`[a](${nested(MAX_DESTINATION_PARENS)})`)).toMatchObject([{ type: "link", url: nested(MAX_DESTINATION_PARENS) }]);
    expect(inlines(`[a](${nested(MAX_DESTINATION_PARENS + 1)})`).some((node) => node.type === "link")).toBe(false);
  });
});

describe("character reference lookahead", () => {
  test("decodes up to 7 decimal and 6 hexadecimal digits and leaves longer ones as text", () => {
    expect(inlines("&#1114112;&#x10FFFD;")).toEqual([{ type: "text", start: 0, end: 20, value: "\u{fffd}\u{10fffd}" }]);
    expect(inlines("&#11141110;&#x10FFFF0;")).toEqual([{ type: "text", start: 0, end: 22, value: "&#11141110;&#x10FFFF0;" }]);
  });

  test("leaves a name longer than any HTML entity as text", () => {
    const name = "a".repeat(33);
    expect(inlines(`&${name};`)).toEqual([{ type: "text", start: 0, end: 35, value: `&${name};` }]);
  });
});

describe("reference expansion", () => {
  test("renders references as their text once their URLs would pass max(64 KiB, twice the source)", () => {
    const url = "/" + "u".repeat(30 * 1024);
    const source = `[r]: ${url}\n\n${"[r] ".repeat(20)}\n`;
    const budget = Math.max(64 * 1024, 2 * source.length);
    const links = render(source).split("<a ").length - 1;
    expect(links).toBe(Math.floor(budget / url.length));
  });

  test("renders footnote calls as their text once they spend max(64 KiB, twice the source), so repeats cannot multiply back-references", () => {
    const source = `${"[^a]".repeat(1000)}\n\n[^a]: x\n`;
    const budget = Math.max(64 * 1024, 2 * source.length);
    const calls = Math.floor(budget / (256 + 2 * "user-content-a".length));
    const html = renderMarkdownHtml(parseMarkdown(source), { schema: { elements: MARKDOWN_ELEMENTS, url: ({ value }) => value } });
    expect(html.split("data-footnote-ref").length - 1).toBe(calls);
    expect(html.split("data-footnote-backref=").length - 1).toBe(calls);
    expect(html.split("[^a]").length - 1).toBe(1000 - calls);
  });
});

describe("offsets", () => {
  test("place every node at its source span relative to the unit, across a block quote's markers", () => {
    const { units } = parseMarkdown("> *a*\n> [b](c)\n");
    const node = units[0]?.node;
    const paragraph = node?.type === "blockquote" ? node.children[0] : undefined;
    expect(paragraph?.type === "paragraph" ? paragraph.children : []).toMatchObject([
      { type: "emphasis", start: 2, end: 5 },
      { type: "text", start: 5, end: 8, value: "\n" },
      { type: "link", start: 8, end: 14 },
    ]);
  });
});

// CommonMark turns each line ending in a code span into a space before stripping one space from each end, and `\r\n` is one ending.
describe("code span line endings", () => {
  for (const [name, ending] of [
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ] as const) {
    test(`strips a leading and a trailing ${name} as one space each`, () => {
      expect(render(`\`${ending}a${ending}\``)).toBe("<p><code>a</code></p>");
    });
  }
});
