import { describe, expect, it } from "bun:test";

import {
  readAttribute,
  readAttributes,
  readAttributeValues,
  readClasses,
  findElement,
  findElements,
  readInnerMarkup,
  findTag,
  findTags,
  diffClasses,
} from "./markup";

const PAGE =
  '<html><head><title>Forge &amp; Co</title><meta charset="utf-8"><meta name="robots" content="noindex"></head>' +
  '<body><p class="lead">Save &amp; Exit</p><p class="text-muted-foreground" data-ref="outcome">Done</p>' +
  '<svg viewBox="0 0 24 24"><use href="/s.svg#a"></use></svg><input name="_csrf" value="t"></body></html>';

describe("findTag", () => {
  it("reads the first opening tag when no selector is given", () => {
    expect(findTag(PAGE)).toBe("<html>");
  });

  it("reads the opening tag of the first element carrying the selector", () => {
    expect(findTag(PAGE, 'data-ref="outcome"')).toBe('<p class="text-muted-foreground" data-ref="outcome">');
  });

  it("answers nothing for a selector no element carries", () => {
    expect(findTag(PAGE, 'data-ref="missing"')).toBe("");
  });

  it("matches a whole attribute name, so a selector is never satisfied by a longer one", () => {
    expect(findTag('<span data-ref-extra="outcome"></span>', 'data-ref="outcome"')).toBe("");
  });

  it("matches a selector whose quote is left open against the start of that attribute's value", () => {
    expect(findTag('<i title="class=&quot;lead"></i><b class="lead hidden"></b>', 'class="lead')).toBe('<b class="lead hidden">');
  });

  it("never matches a bare selector against a word inside another attribute's value", () => {
    const html = '<div class="hidden md:block" title="a disabled b">x</div><div hidden>y</div>';
    expect([findTag(html, "hidden"), findTag(html, "disabled")]).toEqual(["<div hidden>", ""]);
  });
});

describe("findElement", () => {
  it("reads the whole first element of the tag, entities as rendered", () => {
    expect(findElement(PAGE, "title")).toBe("<title>Forge &amp; Co</title>");
  });

  it("reads the element the selector names rather than the first of its tag", () => {
    expect(findElement(PAGE, "p", 'data-ref="outcome"')).toBe('<p class="text-muted-foreground" data-ref="outcome">Done</p>');
  });

  it("reads a void element as its opening tag alone", () => {
    expect(findElement(PAGE, "meta", 'name="robots"')).toBe('<meta name="robots" content="noindex">');
  });

  it("does not let a tag name match a longer one", () => {
    expect(findElement("<span>x</span><spanner>y</spanner>", "spanner")).toBe("<spanner>y</spanner>");
    expect(findElement("<spanner>y</spanner>", "span")).toBe("");
  });

  it("answers nothing for a tag the page never renders", () => {
    expect(findElement(PAGE, "h1")).toBe("");
  });

  it("reads through a nested element of the same name to the close that matches the opening tag", () => {
    expect(findElement('<div id="a"><div>x</div><p>y</p></div><div>z</div>', "div", 'id="a"')).toBe('<div id="a"><div>x</div><p>y</p></div>');
  });

  it("matches the close of a list nested two deep", () => {
    const list = '<ul data-ref="top"><li><ul><li><ul><li>c</li></ul></li></ul></li><li>d</li></ul>';
    expect(findElement(`${list}<ul><li>e</li></ul>`, "ul", 'data-ref="top"')).toBe(list);
  });

  it("counts no void element among the children as an opening", () => {
    expect(findElement('<p data-ref="v">a<br>b<img src="/i.png" alt="">c</p><p>d</p>', "p", 'data-ref="v"')).toBe(
      '<p data-ref="v">a<br>b<img src="/i.png" alt="">c</p>',
    );
  });

  it("counts no self-closing tag of the same name as an opening", () => {
    expect(findElement('<div id="s"><div /><div/>x</div></div>', "div", 'id="s"')).toBe('<div id="s"><div /><div/>x</div>');
  });

  it("counts no longer tag name that begins with the same letters", () => {
    expect(findElement('<dl id="d"><dlx><dt>t</dt></dl><p>after</p>', "dl", 'id="d"')).toBe('<dl id="d"><dlx><dt>t</dt></dl>');
  });

  it("matches no longer tag name for a selector either", () => {
    expect(findElement('<spanner id="a">x</spanner><span id="a">y</span>', "span", 'id="a"')).toBe('<span id="a">y</span>');
    expect(findTag('<spanner id="a">', 'id="a"')).toBe('<spanner id="a">');
  });

  it("answers nothing for an element whose closing tag never comes", () => {
    expect(findElement('<div id="u"><div>x</div>', "div", 'id="u"')).toBe("");
  });
});

describe("findTags", () => {
  it("answers no tags for a selector no element carries", () => {
    expect(findTags(PAGE, 'data-ref="missing"')).toEqual([]);
  });

  it("answers the one opening tag carrying the selector", () => {
    expect(findTags(PAGE, 'data-ref="outcome"')).toEqual(['<p class="text-muted-foreground" data-ref="outcome">']);
  });

  it("answers every opening tag carrying the selector, in document order", () => {
    expect(findTags(PAGE, "name")).toEqual(['<meta name="robots" content="noindex">', '<input name="_csrf" value="t">']);
  });

  it("never matches a bare selector against a word inside another attribute's value", () => {
    const html = '<button class="open disabled x">a</button><button disabled class="x">b</button><br disabled />';
    expect(findTags(html, "disabled")).toEqual(['<button disabled class="x">', "<br disabled />"]);
  });
});

describe("findElements", () => {
  it("answers no elements for a tag the page never renders", () => {
    expect(findElements(PAGE, "h1")).toEqual([]);
  });

  it("answers the one element of the tag", () => {
    expect(findElements(PAGE, "title")).toEqual(["<title>Forge &amp; Co</title>"]);
  });

  it("answers every element of the tag, in document order", () => {
    expect(findElements(PAGE, "p")).toEqual([
      '<p class="lead">Save &amp; Exit</p>',
      '<p class="text-muted-foreground" data-ref="outcome">Done</p>',
    ]);
  });

  it("answers a nested element of the same name whole within the outer and again as its own entry", () => {
    expect(findElements("<ul data-x><li>a<ul data-x><li>b</li></ul></li></ul><ul data-x></ul>", "ul", "data-x")).toEqual([
      "<ul data-x><li>a<ul data-x><li>b</li></ul></li></ul>",
      "<ul data-x><li>b</li></ul>",
      "<ul data-x></ul>",
    ]);
  });

  it("answers each void element as its opening tag alone", () => {
    expect(findElements(PAGE, "meta")).toEqual(['<meta charset="utf-8">', '<meta name="robots" content="noindex">']);
  });

  it("leaves out an element whose closing tag never comes", () => {
    expect(findElements('<div id="u"><div>x</div>', "div")).toEqual(["<div>x</div>"]);
  });
});

describe("readAttributeValues", () => {
  it("answers no values when no element matches", () => {
    expect(readAttributeValues(PAGE, "value", 'name="missing"')).toEqual([]);
  });

  it("answers the one value the selected element carries", () => {
    expect(readAttributeValues(PAGE, "value", 'name="_csrf"')).toEqual(["t"]);
  });

  it("answers every value in document order, skipping a matched element that does not carry the attribute", () => {
    expect(readAttributeValues('<option value="a"><option><option value="">', "value")).toEqual(["a", ""]);
  });
});

describe("readAttribute", () => {
  it("reads one attribute off the selected element", () => {
    expect(readAttribute(PAGE, "content", 'name="robots"')).toBe("noindex");
  });

  it("reads off a whole element handed to it, so an extracted element needs no selector", () => {
    expect(readAttribute(findElement(PAGE, "input"), "value")).toBe("t");
  });

  it("answers nothing for an attribute the element does not carry", () => {
    expect(readAttribute(PAGE, "content", 'charset="utf-8"')).toBe("");
  });
});

describe("readAttributes", () => {
  it("records every attribute but class, a bare one as the empty string", () => {
    expect(readAttributes('<details open data-slot="navbar" class="static">', "")).toEqual({ open: "", "data-slot": "navbar" });
  });

  it("keeps the case of a mixed-case attribute name", () => {
    expect(readAttributes(PAGE, 'viewBox="0 0 24 24"')).toEqual({ viewBox: "0 0 24 24" });
  });
});

describe("readClasses", () => {
  it("splits the class list into its tokens in emitted order", () => {
    expect(readClasses('<a class="px-2 font-bold">x</a>')).toEqual(["px-2", "font-bold"]);
  });

  it("answers an empty list for an element carrying no class", () => {
    expect(readClasses("<a>x</a>")).toEqual([]);
  });
});

describe("diffClasses", () => {
  const BADGE = '<span data-slot="badge" class="inline-flex px-2.5 text-xs">New</span>';

  it("names what a variant added and what it evicted, so neither half can pass alone", () => {
    const variant = '<span data-slot="badge" class="inline-flex px-2 text-sm">Late</span>';
    expect(diffClasses(variant, BADGE)).toEqual({ added: ["px-2", "text-sm"], dropped: ["px-2.5", "text-xs"] });
  });

  it("reports an addition that evicted nothing as an addition alone", () => {
    const wider = '<span data-slot="badge" class="inline-flex px-2.5 text-xs uppercase">New</span>';
    expect(diffClasses(wider, BADGE)).toEqual({ added: ["uppercase"], dropped: [] });
  });

  it("answers two empty lists when a render matches its own baseline", () => {
    expect(diffClasses(BADGE, BADGE)).toEqual({ added: [], dropped: [] });
  });

  it("reads the element the selector names on both sides rather than the first one", () => {
    const wrapped = `<div data-slot="card" class="rounded-box">${BADGE}</div>`;
    expect(diffClasses(wrapped, PAGE, 'data-slot="badge"')).toEqual({ added: ["inline-flex", "px-2.5", "text-xs"], dropped: [] });
  });
});

describe("readInnerMarkup", () => {
  it("strips the element's own tags and keeps the children", () => {
    expect(readInnerMarkup(findElement(PAGE, "svg"))).toBe('<use href="/s.svg#a"></use>');
  });

  it("strips a bare tag as it strips one with attributes", () => {
    expect(readInnerMarkup("<title>Forge &amp; Co</title>")).toBe("Forge &amp; Co");
  });
});

describe("camelCase SVG elements", () => {
  const SVG =
    '<svg><defs><linearGradient id="g" style="x"><stop offset="0"></stop></linearGradient>' +
    '<clipPath id="c"></clipPath><filter><feGaussianBlur stdDeviation="2"></feGaussianBlur></filter></defs></svg>';

  it("lists a camelCase element's opening tag", () => {
    expect(findTags(SVG)).toEqual([
      "<svg>",
      "<defs>",
      '<linearGradient id="g" style="x">',
      '<stop offset="0">',
      '<clipPath id="c">',
      "<filter>",
      '<feGaussianBlur stdDeviation="2">',
    ]);
  });

  it("reads an attribute a camelCase element carries", () => {
    expect(readAttributeValues(SVG, "style")).toEqual(["x"]);
  });

  it("sees an attribute carried only by camelCase elements, so an absence check over it fails", () => {
    const styled =
      '<svg><linearGradient style="a"></linearGradient><clipPath style="b"></clipPath>' +
      '<feGaussianBlur style="c"></feGaussianBlur><rect></rect></svg>';
    expect(readAttributeValues(styled, "style")).toEqual(["a", "b", "c"]);
  });

  it("reads the opening tag of the first camelCase element carrying the selector", () => {
    expect(findTag(SVG, 'id="c"')).toBe('<clipPath id="c">');
  });

  it("reads an attribute of the first camelCase element carrying the selector", () => {
    expect(readAttribute(SVG, "id", 'style="x"')).toBe("g");
  });

  it("strips a camelCase element's own tags", () => {
    expect(readInnerMarkup(findElement(SVG, "linearGradient"))).toBe('<stop offset="0"></stop>');
  });
});
