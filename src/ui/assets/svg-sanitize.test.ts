import { describe, expect, it } from "bun:test";

import { sanitizeSvgMarkup, serialize, tokenize } from "./svg-sanitize";
import { countSanitizeSteps, STRAY_LT_INPUTS } from "./svg-sanitize.fixture";

const XML_NAME = "[A-Za-z_:][A-Za-z0-9_.:-]*";
const XML_TAG = new RegExp(`<(/?)(${XML_NAME})((?:\\s+${XML_NAME}="[^"<]*")*)\\s*(/?)>`, "y");
const XML_ATTR = new RegExp(`\\s+(${XML_NAME})="[^"<]*"`, "g");
const XML_REF = /&(?:amp|lt|gt|quot|apos|#([0-9]+)|#x([0-9a-fA-F]+));/g;
// eslint-disable-next-line eslint/no-control-regex -- deliberately matching the C0 controls XML forbids
const XML_FORBIDDEN_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

function isXmlCharCode(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function prefixOf(name: string): string | null {
  const colon = name.indexOf(":");
  return colon === -1 ? null : name.slice(0, colon);
}

function isWellFormedXmlContent(markup: string): boolean {
  if (XML_FORBIDDEN_CHAR.test(markup) || markup.replace(XML_REF, "").includes("&")) return false;
  for (const [, decimal, hex] of markup.matchAll(XML_REF)) {
    if (decimal === undefined && hex === undefined) continue;
    if (!isXmlCharCode(hex === undefined ? Number.parseInt(decimal ?? "", 10) : Number.parseInt(hex, 16))) return false;
  }
  const open: { name: string; prefixes: ReadonlySet<string> }[] = [];
  let at = 0;
  while (at < markup.length) {
    if (markup.charAt(at) !== "<") {
      const next = markup.indexOf("<", at);
      if (markup.slice(at, next === -1 ? markup.length : next).includes(">")) return false;
      at = next === -1 ? markup.length : next;
      continue;
    }
    XML_TAG.lastIndex = at;
    const tag = XML_TAG.exec(markup);
    if (tag === null) return false;
    const [whole, close, name = "", attrs = "", selfClosing] = tag;
    const names = [...attrs.matchAll(XML_ATTR)].map((match) => match[1] ?? "");
    if (new Set(names).size !== names.length) return false;
    if (close === "/") {
      if (attrs !== "" || selfClosing === "/" || open.pop()?.name !== name) return false;
    } else {
      const declared = names.filter((attr) => prefixOf(attr) === "xmlns").map((attr) => attr.slice("xmlns:".length));
      const prefixes = new Set([...(open.at(-1)?.prefixes ?? ["xml", "xmlns"]), ...declared]);
      if (![name, ...names].every((qualified) => prefixOf(qualified) === null || prefixes.has(prefixOf(qualified) ?? ""))) return false;
      if (selfClosing !== "/") open.push({ name, prefixes });
    }
    at += whole.length;
  }
  return open.length === 0;
}

describe("sanitizeSvgMarkup()", () => {
  it("strips inline script tags", () => {
    const input = `<svg><circle/><script>alert(1)</script></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<svg><circle/></svg>`);
  });

  it("strips multi-line script tags", () => {
    const input = `<svg><script>\nconst x = 1;\n</script><path/></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<svg><path/></svg>`);
  });

  it("strips double-quoted event handlers", () => {
    const input = `<svg><circle onclick="evil()" onmouseover="bad()"/></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<svg><circle/></svg>`);
  });

  it("strips single-quoted event handlers", () => {
    const input = `<svg><circle onclick='evil()'/></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<svg><circle/></svg>`);
  });

  it("strips unquoted event handler attributes", () => {
    const input = `<circle onload=evil()/>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<circle></circle>`);
  });

  it("strips an event handler written with whitespace around its `=`", () => {
    expect(sanitizeSvgMarkup(`<circle onclick = "evil()" r="1"/>`)).toBe(`<circle r="1"/>`);
    expect(sanitizeSvgMarkup(`<circle onclick = evil() r="1"/>`)).toBe(`<circle r="1"/>`);
  });

  it("strips uppercase event handler attributes", () => {
    // Adversarial fixture: a mixed-case handler, which HTML lowercases straight back into a live one.
    const input = `<svg><path d="M0 0" ONMOUSEOVER="alert(1)"/></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<svg><path d="M0 0"/></svg>`);
  });

  it("strips mixed-case event handler attributes", () => {
    const input = `<svg><circle OnClick='evil()'/></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<svg><circle/></svg>`);
  });

  it("strips an uppercase unquoted event handler attribute", () => {
    const input = `<circle ONLOAD=evil()/>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<circle></circle>`);
  });

  it("strips foreignObject blocks (arbitrary HTML / iframe embedding)", () => {
    const input = `<rect/><foreignObject><iframe src="https://evil.com"/></foreignObject><path/>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<rect/><path/>`);
  });

  it("strips style blocks (CSS url(javascript:...) / expressions)", () => {
    const input = `<path/><style>path { background: url(javascript:alert(1)) }</style>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<path/>`);
  });

  it("strips href with javascript: scheme", () => {
    const input = `<use href="javascript:alert(1)"/>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<use/>`);
  });

  it("strips xlink:href with javascript: scheme", () => {
    const input = `<use xlink:href="javascript:alert(1)"/>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<use/>`);
  });

  it("strips href with data:text/html scheme", () => {
    const input = `<use href="data:text/html,<script>alert(1)</script>">click</use>`;
    expect(sanitizeSvgMarkup(input)).toBe(`<use>click</use>`);
  });

  it("preserves safe href values (symbol references)", () => {
    const input = `<use href="#icon-sun"/>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("strips SMIL animate elements retargeting href", () => {
    const input = `<animate attributeName="href" values="javascript:alert(1)"/>`;
    expect(sanitizeSvgMarkup(input)).toBe("");
  });

  it("strips SMIL set elements retargeting xlink:href", () => {
    const input = `<set attributeName="xlink:href" to="javascript:void(0)"/>`;
    expect(sanitizeSvgMarkup(input)).toBe("");
  });

  it("preserves safe SVG content (exact match)", () => {
    const input = `<path d="M12 12" stroke="#163030" fill="none"/>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("does not rejoin a tag that a deletion would have split apart", () => {
    // Adversarial fixture: a block a deletion pass removes splits the tag, so a sequential run would rejoin `<script>`.
    expect(sanitizeSvgMarkup(`<scr<foreignObject></foreignObject>ipt>alert(1)</script>`)).toBe("ipt&gt;alert(1)");
  });

  it("strips an href whose scheme is hidden behind a decimal character reference", () => {
    // Adversarial fixture: `&#58;` is a `:` to the parser, so the scheme is only visible after decoding.
    expect(sanitizeSvgMarkup(`<use xlink:href="javascript&#58;alert(1)">x</use>`)).toBe(`<use>x</use>`);
  });

  it("strips one hidden behind a hex reference", () => {
    expect(sanitizeSvgMarkup(`<use href="javascript&#x3A;alert(1)">x</use>`)).toBe(`<use>x</use>`);
  });

  it("strips one split by a named whitespace reference the browser ignores", () => {
    expect(sanitizeSvgMarkup(`<use href="java&Tab;script:alert(1)">x</use>`)).toBe(`<use>x</use>`);
  });

  it("strips one split by a raw control character", () => {
    expect(sanitizeSvgMarkup(`<use href="java\u0000script:alert(1)">x</use>`)).toBe(`<use>x</use>`);
  });

  it("decodes a character reference in a safe href and writes the value back plainly", () => {
    expect(sanitizeSvgMarkup(`<use href="#icon&#45;sun"/>`)).toBe(`<use href="#icon-sun"/>`);
  });

  // Adversarial fixture: each `<style>` is spelled across the one inside it, so removing a layer is
  // what reveals the next — the nesting no bounded number of deletion rounds could ever finish.
  const nested = (depth: number): string => {
    let markup = "<style></style>";
    for (let layer = 0; layer < depth; layer++) markup = `<sty${markup}le>x</style>`;
    return markup;
  };

  it("clears every layer of that nesting in one pass, at any depth", () => {
    for (const depth of [6, 9, 40]) {
      expect(sanitizeSvgMarkup(nested(depth))).toBe("le&gt;x".repeat(depth));
    }
  });

  it("drops an unterminated raw-text element and everything after it", () => {
    expect(sanitizeSvgMarkup(`<svg><script>alert(1)//</svg>`)).toBe(`<svg></svg>`);
  });

  it("drops a handler introduced with `/` as its separator, which the HTML tokenizer accepts", () => {
    expect(sanitizeSvgMarkup(`<circle r="5"/onload="alert(1)"/>`)).toBe(`<circle r="5"/>`);
  });

  it("drops a javascript: href introduced with `/` as its separator", () => {
    expect(sanitizeSvgMarkup(`<use/href="javascript:alert(1)">`)).toBe(`<use></use>`);
  });

  it("drops a SMIL retargeting whose unquoted attributeName carries the payload in `values`", () => {
    expect(sanitizeSvgMarkup(`<use href="#"><animate attributeName=href values="javascript:alert(1)" begin=0s/></use>`)).toBe(
      `<use href="#"></use>`,
    );
  });

  it("keeps a SMIL animation of an attribute that cannot navigate", () => {
    const input = `<circle r="5"><animate attributeName="opacity" values="0;1" dur="1s"/></circle>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("drops a SMIL element naming no attribute at all", () => {
    expect(sanitizeSvgMarkup(`<set to="javascript:alert(1)"/>`)).toBe("");
  });

  it("drops an element whose tag name the tokenizer read a `<` into", () => {
    expect(sanitizeSvgMarkup(`<im<script>g src=x onerror=alert(1)>`)).toBe("g src=x onerror=alert(1)&gt;");
  });

  it("drops an HTML comment rather than re-emitting what it hides", () => {
    expect(sanitizeSvgMarkup(`<path/><!--<script>alert(1)</script>--><rect/>`)).toBe(`<path/><rect/>`);
  });

  it("escapes a stray `<` so a dropped element cannot join it into a tag", () => {
    for (const { input, text } of STRAY_LT_INPUTS) {
      expect(sanitizeSvgMarkup(input)).toBe(`<svg viewBox="0 0 1 1"><text>${text}</text></svg>`);
    }
  });

  it("escapes a bare ampersand in text and writes a character reference back as escaped text", () => {
    expect(sanitizeSvgMarkup(`<text>a & b &amp; &#60;</text>`)).toBe(`<text>a &amp; b &amp; &lt;</text>`);
  });

  it("drops a nested foreignObject whole, not just to the inner closing tag", () => {
    expect(sanitizeSvgMarkup(`<foreignObject><foreignObject></foreignObject><iframe/></foreignObject><path/>`)).toBe(`<path/>`);
  });
  it("drops a script or a foreignObject whatever the case of its name", () => {
    expect(sanitizeSvgMarkup(`<SCRIPT>alert(1)</SCRIPT><path/>`)).toBe(`<path/>`);
    expect(sanitizeSvgMarkup(`<svg><ForeignObject><div>x</div></ForeignObject><path/></svg>`)).toBe(`<svg><path/></svg>`);
  });

  it("ends a tag name at a newline", () => {
    expect(sanitizeSvgMarkup(`<script\n>alert(1)</script\n><path/>`)).toBe(`<path/>`);
    expect(sanitizeSvgMarkup(`<svg\nonload=alert(1)><path/></svg>`)).toBe(`<svg><path/></svg>`);
  });

  it("emits a `<` followed by a space as text, not as a tag", () => {
    expect(sanitizeSvgMarkup(`< script>alert(1)</script>`)).toBe(`&lt; script&gt;alert(1)`);
  });

  it("strips a single-quoted handler written with whitespace around its `=`", () => {
    expect(sanitizeSvgMarkup(`<path d = 'M0 0' onclick = 'x()' />`)).toBe(`<path d="M0 0"/>`);
  });

  it("does not end a tag at a `>` inside a quoted attribute value", () => {
    expect(sanitizeSvgMarkup(`<path d="a>b" fill='c>d'/>`)).toBe(`<path d="a&gt;b" fill="c&gt;d"/>`);
  });

  it("does not end a dropped element at its closing tag inside a quoted attribute value", () => {
    expect(sanitizeSvgMarkup(`<foreignObject title="></foreignObject><script>"><iframe/></foreignObject><rect/>`)).toBe(`<rect/>`);
  });

  it("drops a CDATA section, a processing instruction and a doctype rather than re-emitting them", () => {
    expect(sanitizeSvgMarkup(`<![CDATA[<script>alert(1)</script>]]><path/>`)).toBe(`<path/>`);
    expect(sanitizeSvgMarkup(`<?xml-stylesheet href="https://evil.example/x.css"?><path/>`)).toBe(`<path/>`);
    expect(sanitizeSvgMarkup(`<!DOCTYPE svg><path/>`)).toBe(`<path/>`);
  });

  it("emits no entity declaration, so an entity reference cannot expand into a tag or a url()", () => {
    // Adversarial fixture: each internal subset holds a `>` before its own end, so the declaration closes early.
    expect(sanitizeSvgMarkup(`<!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]><svg><text>&x;</text></svg>`)).toBe(
      `alert(1)"&gt;]&gt;<svg><text>&amp;x;</text></svg>`,
    );
    expect(sanitizeSvgMarkup(`<!DOCTYPE svg [<!ENTITY u "url(https://evil.example/)">]><svg><rect fill="&u;"/></svg>`)).toBe(
      `]&gt;<svg><rect/></svg>`,
    );
  });

  it("drops a dropped element nested inside one of the same name, with the text between them", () => {
    expect(sanitizeSvgMarkup(`<a><a></a>x</a><path/>`)).toBe(`<path/>`);
  });

  it("drops an unclosed element with everything up to the end of its parent", () => {
    expect(sanitizeSvgMarkup(`<iframe><path/>`)).toBe("");
    expect(sanitizeSvgMarkup(`<g><iframe><path/></g><rect/>`)).toBe(`<g></g><rect/>`);
  });

  it("drops an unterminated style element and everything after it", () => {
    expect(sanitizeSvgMarkup(`<svg><path/><style>rect { fill: red }</svg>`)).toBe(`<svg><path/></svg>`);
  });

  it("drops a SMIL element retargeting an event handler", () => {
    expect(sanitizeSvgMarkup(`<g><animate attributeName="onclick" to="alert(1)"/><set attributeName="ONLOAD" to="alert(1)"/></g>`)).toBe(`<g></g>`);
  });
  it("closes a dropped element at a closing tag for one of its ancestors", () => {
    expect(sanitizeSvgMarkup(`<svg><foo><path/></svg><rect/>`)).toBe(`<svg></svg><rect/>`);
    expect(sanitizeSvgMarkup(`<svg><foo><bar></foo><path/></bar></svg>`)).toBe(`<svg><path/></svg>`);
  });

  it("matches a dropped element's closing tag whatever its case", () => {
    expect(sanitizeSvgMarkup(`<g><IFRAME><path/></iframe><rect/></g>`)).toBe(`<g><rect/></g>`);
  });

  it("drops a closing tag that closes nothing open", () => {
    expect(sanitizeSvgMarkup(`</g><g></foo><path/></rect></g>`)).toBe(`<g><path/></g>`);
  });

  it("drops a dropped element nested a thousand deep with everything inside it", () => {
    const depth = 1000;
    expect(sanitizeSvgMarkup(`${"<a>".repeat(depth)}<path/>${"</a>".repeat(depth)}<rect/>`)).toBe(`<rect/>`);
  });

  it("drops script and style whatever the case or whitespace of their tags", () => {
    const inputs = [
      `<ScRiPt>alert(1)</sCrIpT ><path/>`,
      `<script\t>alert(1)</script\n><path/>`,
      `<script/x>alert(1)</script><path/>`,
      `<style x="</style>">a</style><path/>`,
    ];
    for (const input of inputs) {
      expect(sanitizeSvgMarkup(input)).toBe(`<path/>`);
    }
  });

  it("ends a style element at its first closing tag, as an HTML parser does, even inside a CSS string", () => {
    expect(sanitizeSvgMarkup(`<svg><style>a{content:"</style>"}<script>alert(1)</script><path/></svg>`)).toBe(`<svg>"}<path/></svg>`);
  });

  it("keeps what follows a self-closed script, its text escaped", () => {
    expect(sanitizeSvgMarkup(`<script/><path/>alert(1)</script>`)).toBe(`<path/>alert(1)`);
  });

  it("writes a character reference in text back as escaped text, which never parses to markup", () => {
    const input = `<svg><title>&lt;/title&gt;&lt;img src=x onerror=alert(1)&gt;</title><text>&#x3c;img src=x onerror=alert(1)&#x3e;</text></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(
      `<svg><title>&lt;/title&gt;&lt;img src=x onerror=alert(1)&gt;</title><text>&lt;img src=x onerror=alert(1)&gt;</text></svg>`,
    );
  });
});

describe("sanitizeSvgMarkup() well-formed output", () => {
  const CASES: [string, string][] = [
    [`<g><rect/></G>`, `<g><rect/></g>`],
    [`<g><rect></g><path/>`, `<g><rect></rect></g><path/>`],
    [`<g><rect><circle></G>`, `<g><rect><circle></circle></rect></g>`],
    [`<svg><g><path/>`, `<svg><g><path/></g></svg>`],
    [`<text>a&nbsp;b &copy</text>`, `<text>a&amp;nbsp;b &amp;copy</text>`],
    ["<text>a\u0001b&#0;c&#xFFFE;</text>", `<text>abc</text>`],
    [`<rect fill="&#1;red"/>`, `<rect/>`],
    [`<g></x></g>`, `<g></g>`],
  ];

  it("closes in the start tag's case, closes open children with their ancestor, and closes what is left open", () => {
    for (const [input, output] of CASES) {
      expect(sanitizeSvgMarkup(input)).toBe(output);
    }
  });

  it("emits markup that parses as XML", () => {
    for (const [input] of CASES) {
      expect(isWellFormedXmlContent(sanitizeSvgMarkup(input))).toBe(true);
    }
    expect(isWellFormedXmlContent(sanitizeSvgMarkup(`<svg><g><rect></G><text>&nbsp;</text>`))).toBe(true);
  });

  it("is checked by a parser that refuses each malformed shape", () => {
    for (const markup of [
      `<g></G>`,
      `<g><rect></g>`,
      `<g>`,
      "<g>\u0001</g>",
      `<g>&nbsp;</g>`,
      `<g a="1" a="2"/>`,
      `<g a='1'/>`,
      `<g>&#0;</g>`,
      `<g a="&#xD800;"/>`,
      `<x:g/>`,
      `<g><use xlink:href="#a"/></g>`,
    ]) {
      expect(isWellFormedXmlContent(markup)).toBe(false);
    }
  });
  it("is checked by a parser that accepts a declared prefix and a reference to an allowed character", () => {
    for (const markup of [
      `<g xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></g>`,
      `<text xml:space="preserve">a&#x41;&#65;&amp;</text>`,
      `<rect style="a=b" a="1"/>`,
    ]) {
      expect(isWellFormedXmlContent(markup)).toBe(true);
    }
  });
});

describe("sanitizeSvgMarkup() element allowlist", () => {
  const KEPT_ELEMENTS = [
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "title",
    "desc",
    "linearGradient",
    "radialGradient",
    "stop",
    "clipPath",
    "mask",
    "pattern",
    "marker",
    "filter",
    "feBlend",
    "feColorMatrix",
    "feComponentTransfer",
    "feComposite",
    "feConvolveMatrix",
    "feDiffuseLighting",
    "feDisplacementMap",
    "feDistantLight",
    "feDropShadow",
    "feFlood",
    "feFuncA",
    "feFuncB",
    "feFuncG",
    "feFuncR",
    "feGaussianBlur",
    "feImage",
    "feMerge",
    "feMergeNode",
    "feMorphology",
    "feOffset",
    "fePointLight",
    "feSpecularLighting",
    "feSpotLight",
    "feTile",
    "feTurbulence",
  ];

  it("keeps every allowlisted graphics element with its content", () => {
    for (const name of KEPT_ELEMENTS) {
      const input = `<${name} id="k">d</${name}>`;
      expect(sanitizeSvgMarkup(input)).toBe(input);
    }
  });
  it("keeps an element child inside every allowlisted element but title and desc", () => {
    for (const name of KEPT_ELEMENTS.filter((kept) => kept !== "title" && kept !== "desc")) {
      const input = `<${name} id="k"><path d="M0 0"/></${name}>`;
      expect(sanitizeSvgMarkup(input)).toBe(input);
    }
  });

  it("compares element names case-insensitively", () => {
    expect(sanitizeSvgMarkup(`<CLIPPATH id="c"><RECT/></CLIPPATH>`)).toBe(`<CLIPPATH id="c"><RECT/></CLIPPATH>`);
    expect(sanitizeSvgMarkup(`<path/><IFRAME src="https://evil.example"><path/></IFRAME>`)).toBe(`<path/>`);
  });

  it("keeps a SMIL animation of a presentation attribute", () => {
    const input = `<rect><set attributeName="fill" to="red"/><animateTransform attributeName="transform" type="rotate"/></rect>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("drops a namespace-prefixed script with its content", () => {
    expect(sanitizeSvgMarkup(`<svg><x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script><path/></svg>`)).toBe(`<svg><path/></svg>`);
  });

  it("drops a namespace-prefixed foreignObject with everything inside it", () => {
    expect(sanitizeSvgMarkup(`<svg><x:foreignObject><div>hi</div><x:foreignObject/></x:foreignObject><path/></svg>`)).toBe(`<svg><path/></svg>`);
  });

  it("drops an iframe, an embed and an object with their content", () => {
    expect(
      sanitizeSvgMarkup(`<g><iframe src="https://evil.example"><path/></iframe><embed src="x.swf"/><object data="x"><rect/></object></g>`),
    ).toBe(`<g></g>`);
  });

  it("drops an image element even when its href is a fragment", () => {
    expect(sanitizeSvgMarkup(`<g><image href="https://evil.example/x.png"/><image href="#a"></image></g>`)).toBe(`<g></g>`);
  });

  it("drops an anchor with the shapes it wraps", () => {
    expect(sanitizeSvgMarkup(`<g><a href="#a"><path/><animate attributeName="opacity"/></a><rect/></g>`)).toBe(`<g><rect/></g>`);
  });

  it("drops an element outside the allowlist", () => {
    expect(sanitizeSvgMarkup(`<g><textPath href="#p">t</textPath><animateMotion path="M0 0"/><switch><rect/></switch></g>`)).toBe(`<g></g>`);
  });
  it("drops a SMIL element whose attributeName retargets href behind a differently cased decoy", () => {
    // Adversarial fixture: XML names are case-sensitive, so `attributeName` is the one an SVG viewer obeys and `ATTRIBUTENAME` is a decoy.
    expect(sanitizeSvgMarkup(`<use href="#a"><set ATTRIBUTENAME="fill" attributeName="href" to="https://evil.example/x.svg#a"/></use>`)).toBe(
      `<use href="#a"></use>`,
    );
  });

  it("emits no tag an HTML parser can read out of an attribute value inside a title", () => {
    // Adversarial fixture: inline in HTML, a title inside desc or title parses as an HTML title, whose raw text the `</title>` in `d` closes.
    expect(sanitizeSvgMarkup(`<svg><desc><title><path d="</title><img src=x onerror=alert(1)>"/></title></desc></svg>`)).toBe(
      "<svg><desc></desc></svg>",
    );
    expect(sanitizeSvgMarkup(`<svg><title><title><path d="</title><img src=x onerror=alert(1)>"/></title></title></svg>`)).toBe(
      "<svg><title></title></svg>",
    );
  });

  it("keeps the text of a title or desc", () => {
    const input = `<svg><title>Close &amp; exit</title><desc>An x</desc></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("drops every element inside a title or desc, keeping its text", () => {
    expect(sanitizeSvgMarkup(`<svg><title>a<title>b</title>c<rect/></title><desc>d<path d="M0 0"/></desc></svg>`)).toBe(
      `<svg><title>ac</title><desc>d</desc></svg>`,
    );
  });
});

describe("sanitizeSvgMarkup() attribute allowlist", () => {
  it.each([
    ["hx-on", "load -> alert(1)"],
    ["hx-on:load", "alert(1)"],
    ["hx-get", "/side-effect"],
    ["hx-vals", "js:{a: alert(1)}"],
    ["data-hx-get", "/side-effect"],
    ["data-scope", "menu"],
    ["data-on-click", "remove"],
    ["data-testid", "glyph"],
    ["onload", "alert(1)"],
    ["src", "#a"],
    ["action", "/side-effect"],
    ["only-child", "1"],
  ])("drops %s, which SVG does not define", (name, value) => {
    expect(sanitizeSvgMarkup(`<svg><path ${name}="${value}" d="M0 0"/></svg>`)).toBe(`<svg><path d="M0 0"/></svg>`);
  });

  it.each([
    ["the ones every element carries", `<g id="a" class="b" style="fill: red" lang="en" role="img" tabindex="0"/>`],
    ["aria-*", `<g aria-hidden="true" aria-labelledby="t"/>`],
    ["presentation", `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`],
    ["geometry", `<rect x="1" y="1" width="2" height="2" rx="1" ry="1" pathLength="1" transform="rotate(1)"/>`],
    ["gradients", `<linearGradient x1="0" gradientUnits="userSpaceOnUse" gradientTransform="scale(1)" spreadMethod="pad"/>`],
    ["markers and patterns", `<marker markerWidth="1" refX="1" orient="auto"><pattern patternUnits="userSpaceOnUse"/></marker>`],
    ["filter primitives", `<feColorMatrix in="SourceGraphic" type="matrix" values="1 0" result="r"/>`],
    ["SMIL", `<animate attributeName="opacity" from="0" to="1" begin="a.end" dur="1s" repeatCount="indefinite" keyTimes="0;1"/>`],
    ["the cursor build's own", `<svg viewBox="0 0 8 8" data-cursor-token="--foreground" data-cursor-hotspot="1 1"/>`],
  ])("keeps %s", (_group, markup) => {
    expect(sanitizeSvgMarkup(markup)).toBe(markup);
  });

  it("keeps the prefixed attributes it allows", () => {
    const input = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><text xml:space="preserve" xml:lang="en">a</text><use xlink:href="#a"/></svg>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("drops an aliased xlink prefix and the javascript: href it carries", () => {
    expect(sanitizeSvgMarkup(`<svg><g xmlns:x="http://www.w3.org/1999/xlink"><use x:href="javascript:alert(1)"/></g></svg>`)).toBe(
      `<svg><g><use/></g></svg>`,
    );
  });

  it("drops a namespace declaration below the root, the default one included", () => {
    expect(sanitizeSvgMarkup(`<svg><g xmlns:xlink="http://www.w3.org/1999/xlink" xmlns="http://www.w3.org/1999/xhtml"/></svg>`)).toBe(
      `<svg><g/></svg>`,
    );
  });

  it("drops a prefixed attribute it does not allow", () => {
    expect(sanitizeSvgMarkup(`<rect xml:base="https://evil.example/" ev:event="click" XLINK:ROLE="x" r="1"/>`)).toBe(`<rect r="1"/>`);
  });

  it("keeps a use href naming a fragment of the document", () => {
    for (const input of [`<use href="#icon"/>`, `<use xlink:href="#icon"/>`, `<use href=" #icon"/>`]) {
      expect(sanitizeSvgMarkup(input)).toBe(input);
    }
    expect(sanitizeSvgMarkup(`<use href="&#35;icon"/>`)).toBe(`<use href="#icon"/>`);
  });

  it("drops a use href that reaches outside the document", () => {
    for (const href of ["https://evil.example/s.svg#icon", "//evil.example/s.svg#icon", "s.svg#icon", "/s.svg", "\u00a0#icon", "&amp;#35;icon"]) {
      expect(sanitizeSvgMarkup(`<use href="${href}"/>`)).toBe(`<use/>`);
      expect(sanitizeSvgMarkup(`<use xlink:href="${href}"/>`)).toBe(`<use/>`);
    }
  });

  it("keeps a style whose every url() names a fragment", () => {
    for (const style of [`fill: url(#g)`, `fill:URL( '#g' )`, `fill: url("#g"); stroke: url(#h)`, `opacity: .5`]) {
      const input = `<rect style="${style.replaceAll('"', "&quot;")}"/>`;
      expect(sanitizeSvgMarkup(input)).toBe(input);
    }
  });

  it("drops a style that fetches from outside the document", () => {
    const styles = [
      `fill: url(https://evil.example/p.svg#g)`,
      `fill: URL( "https://evil.example/p.svg#g" )`,
      `fill: url(#g); stroke: url('//evil.example/x')`,
      `fill: url(  \n'x.svg#g')`,
      `fill: u&#114;l(https://evil.example/)`,
      `fill: \\75rl(https://evil.example/)`,
      `fill: url(/**/https://evil.example/)`,
      `background: image-set("https://evil.example/x.png" 1x)`,
      `background: -webkit-image-set("x.png" 1x)`,
      `background: image("https://evil.example/x.png")`,
      `background: src("https://evil.example/x.png")`,
    ];
    for (const style of styles) {
      expect(sanitizeSvgMarkup(`<rect r="1" style="${style.replaceAll('"', "&quot;")}"/>`)).toBe(`<rect r="1"/>`);
    }
  });

  const URL_VALUED_PRESENTATION_ATTRS = ["fill", "filter", "mask", "clip-path", "marker-end", "cursor"];

  it("keeps a presentation attribute whose url() names a fragment", () => {
    for (const name of URL_VALUED_PRESENTATION_ATTRS) {
      for (const value of [`url(#g)`, `URL( '#g' )`, `url(&quot;#g&quot;) none`]) {
        const input = `<path ${name}="${value}"/>`;
        expect(sanitizeSvgMarkup(input)).toBe(input);
      }
    }
  });

  it("drops a presentation attribute whose url() reaches outside the document", () => {
    for (const name of URL_VALUED_PRESENTATION_ATTRS) {
      for (const value of [`url(https://evil.example/p.svg#g)`, `URL( '//evil.example/p.svg#g' )`, `u&#114;l(x.svg#g)`, `\\75rl(x.svg#g)`]) {
        expect(sanitizeSvgMarkup(`<path d="M0 0" ${name}="${value}"/>`)).toBe(`<path d="M0 0"/>`);
      }
    }
  });
  it("drops a style whose url( is spelled with a named character reference", () => {
    // Adversarial fixture: `&lpar;` is a named reference HTML decodes to `(`, so inline the value reads `url(`.
    expect(sanitizeSvgMarkup(`<rect r="1" style="fill:url&lpar;https://evil.example/x)"/>`)).toBe(`<rect r="1"/>`);
  });

  it("decodes a known character reference and writes the value back escaped and double-quoted", () => {
    expect(sanitizeSvgMarkup(`<text aria-label='a &amp; "b" &lt;c&gt;&colon;'>t</text>`)).toBe(
      `<text aria-label="a &amp; &quot;b&quot; &lt;c&gt;:">t</text>`,
    );
    expect(sanitizeSvgMarkup(`<path d='a"b<c'/>`)).toBe(`<path d="a&quot;b&lt;c"/>`);
  });

  it("drops any attribute holding a named reference the decoder does not know", () => {
    expect(sanitizeSvgMarkup(`<path d="M0 0" fill="r&bogus;ed" aria-label="&lpar;x"/>`)).toBe(`<path d="M0 0"/>`);
  });

  it("keeps an element whose attribute names all differ", () => {
    const input = `<rect fill="red" stroke="blue"><set attributeName="fill" to="lime"/></rect>`;
    expect(sanitizeSvgMarkup(input)).toBe(input);
  });

  it("drops an element carrying two attributes whose names differ only in case, with its content", () => {
    expect(sanitizeSvgMarkup(`<g><rect fill="red" FILL="url(#g)"><title>t</title></rect><path/></g>`)).toBe(`<g><path/></g>`);
    expect(sanitizeSvgMarkup(`<g><set attributeName="fill" attributeName="href" to="#a"/></g>`)).toBe(`<g></g>`);
  });
  it("decodes a numeric reference written without its semicolon", () => {
    expect(sanitizeSvgMarkup(`<path d="a&#60b&#x3cz"/>`)).toBe(`<path d="a&lt;b&lt;z"/>`);
  });

  it("drops an href led by a NUL", () => {
    // Adversarial fixture: a NUL, raw or referenced, becomes U+FFFD in an HTML parser, so the href no longer starts with `#`.
    for (const href of ["&#0;#icon", "&#x0;#icon", "\u0000#icon"]) {
      expect(sanitizeSvgMarkup(`<use href="${href}"/>`)).toBe(`<use/>`);
    }
  });

  it("keeps an href led by ASCII whitespace", () => {
    expect(sanitizeSvgMarkup(`<use href=" &#10;#icon"/>`)).toBe(`<use href=" ` + "\n" + `#icon"/>`);
  });

  it("keeps a value carrying a tab, a line feed or a carriage return", () => {
    expect(sanitizeSvgMarkup(`<text aria-label="a&#9;b&#10;c&#13;d">t</text>`)).toBe(`<text aria-label="a\tb\nc\rd">t</text>`);
  });

  it("drops any attribute whose decoded value holds a character XML forbids", () => {
    for (const value of ["a&#1;b", "&#xFFFE;", "&#xFFFF;", "&#xD800;", "\u0001", "&#x1;#icon"]) {
      expect(sanitizeSvgMarkup(`<rect r="1" fill="${value}" href="${value}"/>`)).toBe(`<rect r="1"/>`);
    }
  });

  it("decodes a named reference spelled exactly as HTML spells it, with its semicolon", () => {
    expect(sanitizeSvgMarkup(`<text aria-label="a&colon;b &AMP; &Tab;c">t</text>`)).toBe(`<text aria-label="a:b &amp; ` + "\t" + `c">t</text>`);
  });

  it("drops an attribute whose named reference is miscased or has no semicolon", () => {
    for (const value of ["a&Colon;b", "&COLON;", "Tom&Jerry", "a &amp b", "&lt"]) {
      expect(sanitizeSvgMarkup(`<text r="1" aria-label="${value}">t</text>`)).toBe(`<text r="1">t</text>`);
    }
  });
});

const MARKUP_SIZES = [1024, 8 * 1024, 64 * 1024];
const MAX_STEPS_PER_TOKEN = 7;

const NESTING_SHAPES = [
  { name: "unclosed kept elements", markup: (bytes: number) => `<svg>${"<g>".repeat(Math.ceil(bytes / 3))}` },
  {
    name: "kept elements then closes naming none of them",
    markup: (bytes: number) => `<svg>${"<g>".repeat(Math.ceil(bytes / 6))}${"</zz>".repeat(Math.ceil(bytes / 10))}`,
  },
  {
    name: "elements kept then closed",
    markup: (bytes: number) => `<svg>${"<g>".repeat(Math.ceil(bytes / 7))}${"</g>".repeat(Math.ceil(bytes / 7))}`,
  },
];

describe("sanitizeSvgMarkup() grows linearly with nesting depth", () => {
  for (const shape of NESTING_SHAPES) {
    it(`${shape.name}: admitting costs at most ${MAX_STEPS_PER_TOKEN} steps per token at every size`, () => {
      for (const bytes of MARKUP_SIZES) {
        const counter = { tokens: 0, steps: 0 };
        expect(serialize(tokenize(shape.markup(bytes), countSanitizeSteps(counter)))).toBe(sanitizeSvgMarkup(shape.markup(bytes)));
        expect(counter.tokens).toBeGreaterThan(bytes / 10);
        expect(counter.steps).toBeLessThanOrEqual(MAX_STEPS_PER_TOKEN * counter.tokens);
      }
    });
  }
});
