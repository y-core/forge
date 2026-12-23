import { describe, expect, it } from "bun:test";

import { createHtmlWriter } from "./html";
import { deriveDrawingPrefix, sanitizeSvg, tokenizeSvg, writeSvg } from "./svg";
import { SVG_ATTRIBUTES, SVG_TAGS } from "./svg-schema";
import type { ElementRule, HtmlSchema } from "./types";
import { isSafeUrl } from "./url-policy";

const SVG_SCHEMA: HtmlSchema = {
  elements: Object.fromEntries(
    SVG_TAGS.map((tag): [string, ElementRule] => [
      tag === "a" ? "svgA" : tag,
      { attributes: ["id", ...(SVG_ATTRIBUTES[tag] ?? [])], urls: ["href", "xlink:href"], ...(tag === "a" ? { tag: "a" } : {}) },
    ]),
  ),
  url: (candidate) => (isSafeUrl(candidate) ? candidate.value : null),
};

function written(markup: string): string {
  const clean = sanitizeSvg(markup);
  if (!clean.ok) return clean.error;
  const writer = createHtmlWriter(SVG_SCHEMA);
  writeSvg(clean.data, writer);
  return writer.html();
}

describe("tokenizeSvg", () => {
  it("answers the root element with its attributes in order and its children", () => {
    expect(tokenizeSvg('<svg a="1" b="2"><g/>t</svg>')).toEqual({
      name: "svg",
      attributes: [
        ["a", "1"],
        ["b", "2"],
      ],
      children: [{ name: "g", attributes: [], children: [] }, "t"],
    });
  });

  it("honors a self-closing tag, so the next element is its sibling", () => {
    expect(written("<svg><circle/><rect/></svg>")).toBe("<svg><circle></circle><rect></rect></svg>");
  });

  for (const [name, markup] of [
    ["an unquoted attribute value", "<svg><rect width=1></rect></svg>"],
    ["an unquoted attribute value that ends as it begins", "<svg><rect width=121></rect></svg>"],
    ["a raw < in an attribute value", '<svg><rect id="a<b"></rect></svg>'],
    ["a reference to the NUL character", "<svg><text>&#0;</text></svg>"],
    ["an attribute written twice", '<svg><rect width="1" WIDTH="2"></rect></svg>'],
    ["an unknown named reference", "<svg><text>&nosuch;</text></svg>"],
    ["an unterminated reference", "<svg><text>a &amp b</text></svg>"],
    ["a raw < in text", "<svg><text>a < b</text></svg>"],
    ["a mismatched closing tag", "<svg><g></text></svg>"],
    ["an element closed by its parent's tag", "<svg><g></svg>"],
    ["an unclosed element", "<svg><g></g>"],
    ["a CDATA section", "<svg><text><![CDATA[x]]></text></svg>"],
    ["a processing instruction inside the root", "<svg><?php x ?></svg>"],
    ["a DOCTYPE with an internal subset", '<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>'],
    ["a DOCTYPE with an empty internal subset", "<!DOCTYPE svg []><svg></svg>"],
    ["nesting past 64 levels", "<svg>" + "<g>".repeat(64) + "</g>".repeat(64) + "</svg>"],
  ] as const) {
    it(`refuses ${name}, so the fence renders as code`, () => {
      expect(written(markup)).toBe("unparseable");
    });
  }

  it("accepts an xml declaration, a DOCTYPE and comments before the root, and XML, numeric and named references", () => {
    expect(written('<?xml version="1.0"?>\n<!DOCTYPE svg>\n<!-- c --><svg><text>&lt;&#65;&#x42;&eacute;&apos;</text></svg>')).toBe(
      "<svg><text>&#x3C;ABé'</text></svg>",
    );
  });

  it("accepts nesting of exactly 64 levels", () => {
    expect(written("<svg>" + "<g>".repeat(63) + "</g>".repeat(63) + "</svg>")).toBe("<svg>" + "<g>".repeat(63) + "</g>".repeat(63) + "</svg>");
  });
});

describe("sanitizeSvg", () => {
  it("drops an attribute the element's list does not name, before any writer sees it", () => {
    const clean = sanitizeSvg('<svg onload="alert(1)" style="x"><rect ONCLICK="alert(1)" width="1"></rect></svg>');
    expect(clean).toEqual({
      ok: true,
      data: { tag: "svg", attributes: [], children: [{ tag: "rect", attributes: [["width", "1"]], children: [] }] },
    });
  });

  it("unwraps every SVG animation element, which could set an attribute after the sanitizer has checked it", () => {
    const animations = ["animate", "animateMotion", "animateTransform", "set", "discard", "mpath"];
    const markup = animations.map((tag) => `<${tag} attributeName="href" to="javascript:alert(1)"></${tag}>`).join("");
    expect(written(`<svg><a>${markup}</a></svg>`)).toBe("<svg><a></a></svg>");
  });

  it("writes element and attribute names in their SVG case, whatever case the fence used", () => {
    expect(written('<SVG VIEWBOX="0 0 1 1"><lineargradient GradientUnits="userSpaceOnUse"></lineargradient></SVG>')).toBe(
      '<svg viewBox="0 0 1 1"><linearGradient gradientUnits="userSpaceOnUse"></linearGradient></svg>',
    );
  });

  it("drops an xml declaration and comments beside the svg root", () => {
    expect(written('<?xml version="1.0"?><!-- a --><svg><!-- b --><g></g></svg><!-- c -->')).toBe("<svg><g></g></svg>");
  });

  it("answers unparseable when the root is not an svg", () => {
    expect(written("<g><text>a</text></g>")).toBe("unparseable");
  });

  it("answers unparseable when the root is a disallowed element", () => {
    expect(written("<foreignObject><text>a</text></foreignObject>")).toBe("unparseable");
  });

  it("strips script, style and foreignObject with their content", () => {
    expect(written("<svg><script>a</script><style>b</style><foreignObject>c</foreignObject><text>d</text></svg>")).toBe(
      "<svg><text>d</text></svg>",
    );
  });

  it("keeps geometry and presentation attributes on a shape", () => {
    expect(written('<svg><path d="M0 0" fill="red" stroke-width="2" transform="scale(2)"></path></svg>')).toBe(
      '<svg><path d="M0 0" fill="red" stroke-width="2" transform="scale(2)"></path></svg>',
    );
  });

  it("answers unparseable for two svg roots", () => {
    expect(written("<svg></svg><svg></svg>")).toBe("unparseable");
  });

  it("answers unparseable for text beside the svg root", () => {
    expect(written("x <svg></svg>")).toBe("unparseable");
  });

  it("answers the one svg root when only a comment and whitespace surround it", () => {
    expect(written("<!-- c -->\n<svg><text>a</text></svg>\n")).toBe("<svg><text>a</text></svg>");
  });

  it("answers unparseable for an HTML element that would carry a browser out of the svg", () => {
    expect(written("<svg><p><style>*{x:y}</style></p><text>a</text></svg>")).toBe("unparseable");
    expect(written("<svg><P>a</P></svg>")).toBe("unparseable");
  });

  it("keeps an HTML element inside an integration point, which is stripped with it", () => {
    expect(written("<svg><foreignObject><div>x</div></foreignObject><text>a</text></svg>")).toBe("<svg><text>a</text></svg>");
  });

  it("keeps only the text of an element inside <title>", () => {
    // HTML parses an element inside `<title>` or `<desc>` as HTML, where `<title>` is raw text a `</title>` in an attribute would close.
    expect(written('<svg><title>a<title><text dx="1">b</text></title>c</title></svg>')).toBe("<svg><title>abc</title></svg>");
  });

  it("unwraps an element outside the SVG subset, keeping its children", () => {
    expect(written('<svg><switch><text>a</text></switch><image href="https://x/a.png"></image></svg>')).toBe("<svg><text>a</text></svg>");
  });
});

const GUARDED_SCHEMA: HtmlSchema = {
  elements: Object.fromEntries(
    SVG_TAGS.map((tag): [string, ElementRule] => [
      tag === "a" ? "svgA" : tag,
      { attributes: ["id", ...(SVG_ATTRIBUTES[tag] ?? [])], ...(tag === "a" ? { tag: "a" } : {}) },
    ]),
  ),
  url: () => null,
};

function writtenGuarded(markup: string): string {
  const clean = sanitizeSvg(markup);
  if (!clean.ok) return clean.error;
  const writer = createHtmlWriter(GUARDED_SCHEMA);
  writeSvg(clean.data, writer);
  return writer.html();
}

function guarded(markup: string): string {
  return writtenGuarded(markup).replaceAll(deriveDrawingPrefix(markup), "§");
}

describe("sanitizeSvg's own guards, under a schema with no URL rule behind them", () => {
  it("keeps an https link", () => {
    expect(guarded('<svg><a href="https://x.example/"><text>a</text></a></svg>')).toBe(
      '<svg><a href="https://x.example/"><text>a</text></a></svg>',
    );
  });

  for (const [name, attribute] of [
    ["a javascript: href", 'href="javascript:alert(1)"'],
    ["a data: href", 'href="data:text/html,x"'],
    ["a javascript: xlink:href", 'xlink:href="javascript:alert(1)"'],
  ] as const) {
    it(`drops ${name} on a link`, () => {
      expect(guarded(`<svg><a ${attribute}><text>a</text></a></svg>`)).toBe("<svg><a><text>a</text></a></svg>");
    });
  }

  it("rewrites a link's fragment to the prefixed id it targets", () => {
    expect(guarded('<svg><a href="#x"><text>a</text></a><g id="x"></g></svg>')).toBe('<svg><a href="#§x"><text>a</text></a><g id="§x"></g></svg>');
  });

  it("rewrites a link's xlink:href fragment, and the href it supplies, to the prefixed id", () => {
    expect(guarded('<svg><a xlink:href="#x"><text>a</text></a></svg>')).toBe('<svg><a xlink:href="#§x" href="#§x"><text>a</text></a></svg>');
  });

  it("keeps a _blank target, forcing rel to noopener noreferrer", () => {
    expect(guarded('<svg><a href="https://x.example/" target="_BLANK" rel="opener"><text>a</text></a></svg>')).toBe(
      '<svg><a href="https://x.example/" target="_blank" rel="noopener noreferrer"><text>a</text></a></svg>',
    );
  });

  it("drops a target other than _blank", () => {
    expect(guarded('<svg><a href="https://x.example/" target="_top"><text>a</text></a></svg>')).toBe(
      '<svg><a href="https://x.example/"><text>a</text></a></svg>',
    );
  });

  it("keeps role img on the root", () => {
    expect(guarded('<svg role="img"></svg>')).toBe('<svg role="img"></svg>');
  });

  it("drops any other role on the root", () => {
    expect(guarded('<svg role="button"></svg>')).toBe("<svg></svg>");
  });

  it("prefixes every id with the drawing's own prefix, gv- and a digest of its source", () => {
    expect(guarded('<svg id="a"><g id="b"></g></svg>')).toBe('<svg id="§a"><g id="§b"></g></svg>');
    expect(deriveDrawingPrefix('<svg id="a"><g id="b"></g></svg>')).toMatch(/^gv-[\da-f]{32}-$/);
  });

  it("gives different prefixes to two sources searched to collide under a 53-bit digest", () => {
    const [one, two] = ['<svg><use href="#x"/></svg><!--bppdmcaa-->', '<svg><g id="x"/></svg><!--mnlkapga-->'].map(deriveDrawingPrefix);
    expect(one).not.toBe(two);
  });

  it("gives two drawings that name the same id their own ids, so each reference stays inside its own drawing", () => {
    const [one, two] = ['<svg><g id="dot"></g><use href="#dot"></use></svg>', '<svg><g id="dot" fill="red"></g><use href="#dot"></use></svg>'];
    const page = [one, two].map(writtenGuarded).join("");
    const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((found) => found[1]);
    const references = [...page.matchAll(/ href="#([^"]+)"/g)].map((found) => found[1]);

    expect(new Set(ids).size).toBe(2);
    expect(references).toEqual(ids);
  });

  for (const tag of ["use", "pattern"]) {
    it(`reduces a ${tag} reference to a same-drawing fragment, prefixed`, () => {
      expect(guarded(`<svg><${tag} xlink:href="#x"></${tag}></svg>`)).toBe(`<svg><${tag} href="#§x"></${tag}></svg>`);
    });

    it(`drops a ${tag} reference off the drawing`, () => {
      expect(guarded(`<svg><${tag} href="https://x.example/s.svg#x"></${tag}><${tag} xlink:href="javascript:x"></${tag}></svg>`)).toBe(
        `<svg><${tag}></${tag}><${tag}></${tag}></svg>`,
      );
    });
  }

  for (const attribute of ["fill", "stroke", "clip-path", "mask", "marker-start", "marker-mid", "marker-end"]) {
    it(`rewrites ${attribute}'s url(#name) to the prefixed id and drops a url off the drawing`, () => {
      expect(guarded(`<svg><path ${attribute}="url( '#x' )"></path><path ${attribute}="url(https://x.example/s.svg#x)"></path></svg>`)).toBe(
        `<svg><path ${attribute}="url(#§x)"></path><path></path></svg>`,
      );
    });
  }

  it("drops a CSS function where no paint, reference or transform takes one, since attr() reads an attribute nothing checked", () => {
    const attributes = ["font-size", "font-weight", "opacity", "stroke-width", "text-anchor", "text-decoration", "baseline-shift"];
    const values = attributes.map((name) => `${name}="attr(id type(*))"`).join(" ");
    expect(guarded(`<svg><text ${values} aria-label="a (b)">c (d)</text></svg>`)).toBe("<svg><text>c (d)</text></svg>");
    expect(guarded('<svg fill="attr(id type(*))" stroke="color(attr(id type(*)))" aria-label="a (b)"></svg>')).toBe(
      '<svg aria-label="a (b)"></svg>',
    );
  });

  it("keeps a function in no attribute but the ones whose own check admits it, on every element", () => {
    const checked = new Set(["fill", "stroke", "stop-color", "transform", "gradientTransform", "patternTransform"]);
    const references = new Set(["clip-path", "mask", "marker-start", "marker-mid", "marker-end"]);
    const free = new Set(["id", "aria-label", "xlink:title", "href", "xlink:href", "role", "target", "rel"]);
    for (const value of ["attr(d type(*))", "calc(1px*(1 attr(d type(*))))", "var(--x)", "attr/**/(d)"]) {
      for (const tag of SVG_TAGS.filter((name) => name !== "svg")) {
        const names = (SVG_ATTRIBUTES[tag] ?? []).filter((name) => !free.has(name));
        const kept = sanitizeSvg(`<svg><${tag} ${names.map((name) => `${name}="${value}"`).join(" ")}/></svg>`);
        expect(kept.ok && kept.data.children).toEqual([{ tag, attributes: [], children: [] }]);
        expect(names.filter((name) => checked.has(name) || references.has(name)).length).toBeGreaterThan(5);
      }
    }
  });

  it("keeps plain lengths, percentages and stop colors", () => {
    const kept =
      '<svg><rect width="50%" height="9" x="1.5"></rect><stop stop-color="rgb(1 2 3)" stop-opacity="50%"></stop><stop stop-color="red"></stop></svg>';
    expect(guarded(kept)).toBe(kept);
  });

  it("keeps a transform's own functions, and drops one that holds another function", () => {
    expect(guarded('<svg><g transform="translate(1 2) rotate(3)"></g></svg>')).toBe('<svg><g transform="translate(1 2) rotate(3)"></g></svg>');
    const nested = [
      "attr(id type(*))",
      "translate(attr(id type(*)))",
      "translate(1) scale(calc(1 + 1))",
      "attr(id /*)*/ type(*))",
      "rotate(3) var(--x)",
    ];
    const groups = nested.map((value) => `<g transform="${value}"></g><pattern patternTransform="${value}"></pattern>`);
    expect(guarded(`<svg>${groups.join("")}</svg>`)).toBe(`<svg>${"<g></g><pattern></pattern>".repeat(nested.length)}</svg>`);
    const every = "matrix(1 0 0 1 0 0),translate(1,2) scale(2) rotate(3 4 5) skewX(1) skewY(2)";
    expect(guarded(`<svg><g transform="${every}"></g></svg>`)).toBe(`<svg><g transform="${every}"></g></svg>`);
  });

  it("drops a paint holding a backslash, which CSS reads as an escape, and a color where only a reference or none belongs", () => {
    const resources = ["clip-path", "mask", "marker-start", "marker-mid", "marker-end"].map((name) => `${name}="red"`).join(" ");
    expect(guarded(`<svg><path fill="\\72 ed" stroke="rgb(1 2 3\\)" ${resources}></path></svg>`)).toBe("<svg><path></path></svg>");
  });

  it("keeps a color as paint and none as a resource, and drops any other resource value", () => {
    expect(guarded('<svg><path fill="rgb(1 2 3)" stroke="red" mask="none" clip-path="inset(0)"></path></svg>')).toBe(
      '<svg><path fill="rgb(1 2 3)" stroke="red" mask="none"></path></svg>',
    );
  });
});

describe("writeSvg under the README's rules, with urls on every rule", () => {
  it("drops a drawing's link the app's URL policy refuses, though isSafeUrl admits it", () => {
    const relativeOnly: HtmlSchema = { ...SVG_SCHEMA, url: (candidate) => (candidate.value.startsWith("/") ? candidate.value : null) };
    const clean = sanitizeSvg('<svg><a href="https://evil.example/"><text>a</text></a><a href="/ok"><text>b</text></a></svg>');
    if (!clean.ok) throw new Error(clean.error);
    const writer = createHtmlWriter(relativeOnly);
    writeSvg(clean.data, writer);
    expect(writer.html()).toBe('<svg><a><text>a</text></a><a href="/ok"><text>b</text></a></svg>');
  });
});
