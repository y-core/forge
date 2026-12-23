import { describe, expect, test } from "bun:test";

import { createAutolinkLiteralScanner, mayStartAutolinkLiteral } from "./autolink-literal";
import { parseMarkdown } from "./document";
import { renderMarkdownHtml } from "./html";
import { SPEC_SCHEMA } from "./spec-schema.fixture";

function scanned(content: string, at = 0) {
  return createAutolinkLiteralScanner(content).scan(at);
}

describe("createAutolinkLiteralScanner", () => {
  test("links a www. domain over http and an http(s):// URL as written", () => {
    expect([scanned("www.example.com"), scanned("https://example.com/a")]).toEqual([
      { end: 15, url: "http://www.example.com" },
      { end: 21, url: "https://example.com/a" },
    ]);
  });

  test("links an email address over mailto", () => {
    expect(scanned("a.b@example.com")).toEqual({ end: 15, url: "mailto:a.b@example.com" });
  });

  test("stops before trailing punctuation and an unbalanced closing paren", () => {
    expect([scanned("www.a.com."), scanned("www.a.com/b)")]).toEqual([
      { end: 9, url: "http://www.a.com" },
      { end: 11, url: "http://www.a.com/b" },
    ]);
  });

  test("stops before a trailing entity-like run", () => {
    expect(scanned("www.a.com/b&amp;")).toEqual({ end: 11, url: "http://www.a.com/b" });
  });

  test("answers null for a domain with an underscore in its last two labels, or no dot after www", () => {
    expect([scanned("www.a_b.com"), scanned("www")]).toEqual([null, null]);
  });

  test("leaves ftp:// to CommonMark, as micromark does", () => {
    expect(scanned("ftp://a.com")).toBeNull();
  });
});

describe("a literal under an open bracket", () => {
  const html = (source: string) => renderMarkdownHtml(parseMarkdown(source), { schema: SPEC_SCHEMA });

  test("reads an email's leading underscore as a delimiter run and goes on, instead of parsing the same offset forever", () => {
    expect([html("[_a@b.co"), html("![_a.b@c.de")]).toEqual(["<p>[_a@b.co</p>", "<p>![_a.b@c.de</p>"]);
  });

  test("ends for every pair of special characters before a literal and one after it", () => {
    const special = ["", "_", "*", "~", "`", "&", "!", "\\", "<", "[", "]", "(", ".", "-", "+", " "];
    let parsed = 0;
    for (const literal of ["a@b.co", "www.a.b/c", "http://a.b/c"])
      for (const first of special)
        for (const second of special)
          for (const after of special) {
            parseMarkdown(`[${first}${second}${literal}${after}`);
            parsed += 1;
          }
    expect(parsed).toBe(3 * special.length ** 3);
  });

  test("gives way to a construct inside it, and links whole where it holds none", () => {
    expect([html("[www.a.b/*x*"), html("[www.a.b/c")]).toEqual(["<p>[www.a.b/<em>x</em></p>", '<p>[<a href="http://www.a.b/c">www.a.b/c</a></p>']);
  });
});

describe("mayStartAutolinkLiteral", () => {
  test("answers true where a literal could start and false mid-word", () => {
    expect([
      mayStartAutolinkLiteral("www.a", 0),
      mayStartAutolinkLiteral(" www.a", 1),
      mayStartAutolinkLiteral("awww.a", 1),
      mayStartAutolinkLiteral("xhttps://a", 1),
      mayStartAutolinkLiteral("a@b.c", 0),
      mayStartAutolinkLiteral("/a@b.c", 1),
    ]).toEqual([true, true, false, false, true, false]);
  });
});
