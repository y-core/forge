import { describe, expect, it } from "bun:test";

import { STRAY_LT_INPUTS } from "../svg-sanitize.fixture";
import { extractRootAttrs, extractViewBoxes, sanitizeSpriteSvg, splitSvgRoot, convertSvgToSymbol, wrapRootAttrs } from "./svg-symbols";

describe("sanitizeSpriteSvg()", () => {
  it("applies the runtime sprite allowlist, dropping a script and a handler attribute", () => {
    expect(sanitizeSpriteSvg(`<script>alert(1)</script><path onclick="alert(2)" d="M0 0"/>`)).toBe(`<path d="M0 0"/>`);
  });
});

describe("extractViewBoxes()", () => {
  it("extracts viewBox from each symbol by id", () => {
    const sprite = `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">
  <symbol id="icon-sun" viewBox="0 0 24 24"><circle/></symbol>
  <symbol id="icon-logo" viewBox="147.9 43 583.1 313"><path/></symbol>
</svg>`;
    const meta = extractViewBoxes(sprite);
    expect(meta["icon-sun"]).toBe("0 0 24 24");
    expect(meta["icon-logo"]).toBe("147.9 43 583.1 313");
  });

  it("returns empty object for sprite with no symbols", () => {
    expect(extractViewBoxes(`<svg></svg>`)).toEqual({});
  });

  it("handles symbols with id before viewBox and viewBox before id", () => {
    const sprite = `<svg>
  <symbol viewBox="0 0 22 22" id="icon-hamburger"><path/></symbol>
</svg>`;
    const meta = extractViewBoxes(sprite);
    expect(meta["icon-hamburger"]).toBe("0 0 22 22");
  });
});

describe("convertSvgToSymbol()", () => {
  it("wraps inner content in a symbol with the given key and prefix", () => {
    const svg = `<svg viewBox="0 0 24 24"><path d="M12 12"/></svg>`;
    const result = convertSvgToSymbol(svg, "sun", "icon-");
    expect(result?.id).toBe("icon-sun");
    expect(result?.symbol).toBe(`  <symbol id="icon-sun" viewBox="0 0 24 24"><path d="M12 12"/></symbol>`);
  });

  it("uses the key directly — no basename stripping", () => {
    const svg = `<svg viewBox="0 0 24 24"><circle r="10"/></svg>`;
    const result = convertSvgToSymbol(svg, "mouse-pointer-2", "icon-");
    expect(result?.id).toBe("icon-mouse-pointer-2");
    expect(result?.symbol).toBe(`  <symbol id="icon-mouse-pointer-2" viewBox="0 0 24 24"><circle r="10"/></symbol>`);
  });

  it("escapes the symbol id, so a key carrying a quote cannot close the attribute", () => {
    const result = convertSvgToSymbol(`<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`, `a"onload="x`, "icon-");
    expect(result?.symbol).toBe(`  <symbol id="icon-a&quot;onload=&quot;x" viewBox="0 0 24 24"><path d="M0 0"/></symbol>`);
  });

  it("uses a custom prefix in the symbol id", () => {
    const svg = `<svg viewBox="0 0 32 32"><path d="M0 0"/></svg>`;
    const result = convertSvgToSymbol(svg, "orbit", "cursor-");
    expect(result?.id).toBe("cursor-orbit");
    expect(result?.symbol).toBe(`  <symbol id="cursor-orbit" viewBox="0 0 32 32"><path d="M0 0"/></symbol>`);
  });

  it("uses default viewBox when missing", () => {
    const svg = `<svg><circle r="10"/></svg>`;
    expect(convertSvgToSymbol(svg, "circle", "icon-")?.symbol).toBe(`  <symbol id="icon-circle" viewBox="0 0 24 24"><circle r="10"/></symbol>`);
  });

  it("throws, naming the symbol, on a root viewBox that is not four numbers with a positive size", () => {
    for (const viewBox of ["0 0 abc 24", "0 0 24", "0 0 24 24 1", "0 0 0 24", "0 0 24 -1"]) {
      expect(() => convertSvgToSymbol(`<svg viewBox="${viewBox}"><path d="M0 0"/></svg>`, "bad", "icon-")).toThrow(
        `[forge-assets] symbol "icon-bad" has an invalid viewBox "${viewBox}": expected "<min-x> <min-y> <width> <height>" with a positive size`,
      );
    }
  });

  it("returns null for malformed SVG", () => {
    expect(convertSvgToSymbol("not svg at all", "bad", "icon-")).toBeNull();
  });

  it("strips event handlers from symbol content", () => {
    const svg = `<svg viewBox="0 0 24 24"><path onclick="evil()"/></svg>`;
    expect(convertSvgToSymbol(svg, "bad", "icon-")?.symbol).toBe(`  <symbol id="icon-bad" viewBox="0 0 24 24"><path/></symbol>`);
  });

  it("carries root presentation attributes on a wrapping group", () => {
    const svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/></svg>`;
    expect(convertSvgToSymbol(svg, "sun", "icon-")?.symbol).toBe(
      `  <symbol id="icon-sun" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/></g></symbol>`,
    );
  });

  it("carries every inherited presentation attribute and opacity, and drops the rest of the root's", () => {
    const kept = `fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" stroke-miterlimit="2" stroke-dasharray="4 2" paint-order="stroke" color="red" opacity=".5"`;
    const svg = `<svg viewBox="0 0 24 24" ${kept} width="24" class="icon" role="img"><path d="M1 1"/></svg>`;
    const symbol = convertSvgToSymbol(svg, "holes", "icon-")?.symbol ?? "";

    const group = /<g ([^>]*)>/.exec(symbol)?.[1] ?? "";
    expect((group.match(/[\w-]+="[^"]*"/g) ?? []).toSorted()).toEqual((kept.match(/[\w-]+="[^"]*"/g) ?? []).toSorted());
  });

  it("rewrites a root marker reference to the symbol's own prefixed id", () => {
    const svg = `<svg viewBox="0 0 24 24" marker-end="url(#tip)"><defs><marker id="tip"/></defs><path d="M1 1"/></svg>`;

    expect(convertSvgToSymbol(svg, "arrow", "icon-")?.symbol).toContain(`<g marker-end="url(#icon-arrow__tip)">`);
  });

  it("lets a child's own fill win over the root fill by inheritance", () => {
    const svg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 12" fill="red"/></svg>`;
    expect(convertSvgToSymbol(svg, "icon", "icon-")?.symbol).toBe(
      `  <symbol id="icon-icon" viewBox="0 0 24 24"><g fill="none" stroke="currentColor"><path d="M12 12" fill="red"/></g></symbol>`,
    );
  });

  it("lets a nested group's fill win over the root fill", () => {
    const svg = `<svg viewBox="0 0 24 24" fill="none"><g fill="red"><path d="M12 12"/></g></svg>`;
    expect(convertSvgToSymbol(svg, "group", "icon-")?.symbol).toBe(
      `  <symbol id="icon-group" viewBox="0 0 24 24"><g fill="none"><g fill="red"><path d="M12 12"/></g></g></symbol>`,
    );
  });

  it("does not read a data- attribute as a root presentation attribute", () => {
    const svg = `<svg viewBox="0 0 24 24" data-stroke="red"><path d="M1 1"/></svg>`;
    expect(convertSvgToSymbol(svg, "ds", "icon-")?.symbol).toBe(`  <symbol id="icon-ds" viewBox="0 0 24 24"><path d="M1 1"/></symbol>`);
  });

  it("leaves an element whose name merely starts with a shape name untouched", () => {
    const svg = `<svg viewBox="0 0 24 24" stroke="currentColor"><linearGradient id="g"><stop/></linearGradient><path d="M1 1"/></svg>`;
    expect(convertSvgToSymbol(svg, "grad", "icon-")?.symbol).toBe(
      `  <symbol id="icon-grad" viewBox="0 0 24 24"><g stroke="currentColor"><linearGradient id="icon-grad__g"><stop/></linearGradient><path d="M1 1"/></g></symbol>`,
    );
  });

  it("emits no wrapper when the root has no presentational attributes", () => {
    const svg = `<svg viewBox="0 0 314 95"><path d="M70 217" fill="#366" fill-rule="nonzero"/></svg>`;
    expect(convertSvgToSymbol(svg, "logo", "icon-")?.symbol).toBe(
      `  <symbol id="icon-logo" viewBox="0 0 314 95"><path d="M70 217" fill="#366" fill-rule="nonzero"/></symbol>`,
    );
  });

  it("normalizes non-zero-origin viewBox to '0 0 w h' and wraps content in translate", () => {
    const svg = `<svg viewBox="147.9 43 583.1 313"><path d="M577.1 43"/></svg>`;
    expect(convertSvgToSymbol(svg, "logo", "icon-")?.symbol).toBe(
      `  <symbol id="icon-logo" viewBox="0 0 583.1 313"><g transform="translate(-147.9 -43)"><path d="M577.1 43"/></g></symbol>`,
    );
  });

  it("carries the translate and the root attributes on one wrapper", () => {
    const svg = `<svg viewBox="147.9 43 583.1 313" fill="none" stroke="currentColor"><path d="M577.1 43"/></svg>`;
    expect(convertSvgToSymbol(svg, "both", "icon-")?.symbol).toBe(
      `  <symbol id="icon-both" viewBox="0 0 583.1 313"><g transform="translate(-147.9 -43)" fill="none" stroke="currentColor"><path d="M577.1 43"/></g></symbol>`,
    );
  });

  it("does not add translate wrapper for zero-origin viewBox", () => {
    const svg = `<svg viewBox="0 0 24 24"><path d="M12 12"/></svg>`;
    expect(convertSvgToSymbol(svg, "icon", "icon-")?.symbol).toBe(`  <symbol id="icon-icon" viewBox="0 0 24 24"><path d="M12 12"/></symbol>`);
  });

  it("reads the root viewBox, not one on a nested element", () => {
    const svg = `<svg fill="none" viewBox="0 0 16 16"><svg viewBox="0 0 99 99"><path d="M1 1"/></svg></svg>`;
    expect(convertSvgToSymbol(svg, "nest", "icon-")?.symbol).toBe(
      `  <symbol id="icon-nest" viewBox="0 0 16 16"><g fill="none"><svg viewBox="0 0 99 99"><path d="M1 1"/></svg></g></symbol>`,
    );
  });

  it("reads single-quoted root attributes", () => {
    const svg = `<svg viewBox='0 0 16 16' fill='red'><path d="M1 1"/></svg>`;
    expect(convertSvgToSymbol(svg, "sq", "icon-")?.symbol).toBe(
      `  <symbol id="icon-sq" viewBox="0 0 16 16"><g fill="red"><path d="M1 1"/></g></symbol>`,
    );
  });

  it("keeps the content after a nested svg closes", () => {
    const symbol = convertSvgToSymbol(`<svg><svg></svg><path id="tail"/></svg>`, "nest", "icon-")?.symbol;
    expect(symbol).toBe(`  <symbol id="icon-nest" viewBox="0 0 24 24"><svg></svg><path id="icon-nest__tail"/></symbol>`);
  });

  it("gives two icons sharing a gradient id distinct ids that their own fills reference", () => {
    const icon = (color: string): string =>
      `<svg viewBox="0 0 2 2"><linearGradient id="g"><stop stop-color="${color}"/></linearGradient><rect width="2" height="2" fill="url(#g)"/></svg>`;
    expect(convertSvgToSymbol(icon("red"), "red", "icon-")?.symbol).toBe(
      `  <symbol id="icon-red" viewBox="0 0 2 2"><linearGradient id="icon-red__g"><stop stop-color="red"/></linearGradient><rect width="2" height="2" fill="url(#icon-red__g)"/></symbol>`,
    );
    expect(convertSvgToSymbol(icon("lime"), "lime", "icon-")?.symbol).toBe(
      `  <symbol id="icon-lime" viewBox="0 0 2 2"><linearGradient id="icon-lime__g"><stop stop-color="lime"/></linearGradient><rect width="2" height="2" fill="url(#icon-lime__g)"/></symbol>`,
    );
  });

  it("rewrites href, xlink:href, aria-labelledby and a root fill that reference a declared id", () => {
    const svg = `<svg fill="url(#g)" aria-labelledby="t"><title id="t">T</title><linearGradient id="g"/><use href="#g"/><use xlink:href='#g'/><g aria-labelledby="t x"/></svg>`;
    expect(convertSvgToSymbol(svg, "ref", "icon-")?.symbol).toBe(
      `  <symbol id="icon-ref" viewBox="0 0 24 24"><g fill="url(#icon-ref__g)"><title id="icon-ref__t">T</title><linearGradient id="icon-ref__g"/><use href="#icon-ref__g"/><use xlink:href="#icon-ref__g"/><g aria-labelledby="icon-ref__t x"/></g></symbol>`,
    );
  });

  it("rewrites a url() reference inside a style attribute and a SMIL begin naming a declared id", () => {
    const svg = `<svg><rect id="a" style="fill: url('#a')"/><animate attributeName="opacity" begin="a.click; 2s"/></svg>`;
    expect(convertSvgToSymbol(svg, "smil", "icon-")?.symbol).toBe(
      `  <symbol id="icon-smil" viewBox="0 0 24 24"><rect id="icon-smil__a" style="fill: url('#icon-smil__a')"/><animate attributeName="opacity" begin="icon-smil__a.click; 2s"/></symbol>`,
    );
  });

  it("rewrites an upper-case URL() and an href whose fragment follows a space", () => {
    // CSS function names are ASCII case-insensitive, and the URL parser strips the space before `#`.
    const svg = `<svg><linearGradient id="g"/><rect fill="URL(#g)"/><use href=" #g"/><use xlink:href="&#x20;#g"/></svg>`;
    expect(convertSvgToSymbol(svg, "case", "icon-")?.symbol).toBe(
      `  <symbol id="icon-case" viewBox="0 0 24 24"><linearGradient id="icon-case__g"/><rect fill="url(#icon-case__g)"/><use href="#icon-case__g"/><use xlink:href="#icon-case__g"/></symbol>`,
    );
  });

  it("leaves a reference to an id the icon does not declare untouched", () => {
    const svg = `<svg><path id="p"/><use href="#other"/></svg>`;
    expect(convertSvgToSymbol(svg, "ext", "icon-")?.symbol).toBe(
      `  <symbol id="icon-ext" viewBox="0 0 24 24"><path id="icon-ext__p"/><use href="#other"/></symbol>`,
    );
  });

  it("escapes a double quote carried in a single-quoted root value", () => {
    const svg = `<svg fill='a"b'><path/></svg>`;
    expect(convertSvgToSymbol(svg, "q", "icon-")?.symbol).toBe(`  <symbol id="icon-q" viewBox="0 0 24 24"><g fill="a&quot;b"><path/></g></symbol>`);
  });

  it("refuses a nested <symbol>, which would end the glyph early when the sprite is parsed", () => {
    expect(() => convertSvgToSymbol(`<svg viewBox="0 0 24 24"><symbol id="s"><path/></symbol><rect/></svg>`, "nest", "icon-")).toThrow(
      '[forge-assets] symbol "icon-nest" holds a nested <symbol>; parseSpriteGlyphs ends a glyph at its first </symbol>',
    );
  });

  it("returns null when the markup has no root svg", () => {
    expect(convertSvgToSymbol(`<g><path/></g>`, "none", "icon-")).toBeNull();
  });

  it("closes a mis-cased end tag's element and escapes an unknown entity, so the symbol parses as XML", () => {
    expect(convertSvgToSymbol(`<svg><g><rect></G><text>&nbsp;</text>`, "wf", "icon-")?.symbol).toBe(
      `  <symbol id="icon-wf" viewBox="0 0 24 24"><g><rect></rect></g><text>&amp;nbsp;</text></symbol>`,
    );
  });

  it("escapes a stray `<` so a dropped element cannot join it into a tag", () => {
    for (const { input, text } of STRAY_LT_INPUTS) {
      expect(convertSvgToSymbol(input, "lt", "icon-")?.symbol).toBe(`  <symbol id="icon-lt" viewBox="0 0 1 1"><text>${text}</text></symbol>`);
    }
  });
  it("drops a namespace-prefixed script and a namespace declaration from the symbol", () => {
    const svg = `<svg viewBox="0 0 24 24"><g xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script><path/></g></svg>`;
    expect(convertSvgToSymbol(svg, "ns", "icon-")?.symbol).toBe(`  <symbol id="icon-ns" viewBox="0 0 24 24"><g><path/></g></symbol>`);
  });

  it("drops a root presentation attribute that fetches from outside the document and keeps the rest", () => {
    const svg = `<svg fill="url(https://evil.example/p.svg#g)" stroke="currentColor"><path/></svg>`;
    expect(convertSvgToSymbol(svg, "root", "icon-")?.symbol).toBe(
      `  <symbol id="icon-root" viewBox="0 0 24 24"><g stroke="currentColor"><path/></g></symbol>`,
    );
  });
  it("drops a root presentation attribute holding a named reference the decoder does not know", () => {
    expect(convertSvgToSymbol(`<svg fill="red" stroke="&bogus;"><path/></svg>`, "u", "icon-")?.symbol).toBe(
      `  <symbol id="icon-u" viewBox="0 0 24 24"><g fill="red"><path/></g></symbol>`,
    );
  });
});

describe("splitSvgRoot()", () => {
  it("returns the root's attributes and what it encloses", () => {
    expect(splitSvgRoot(`<?xml version="1.0"?><svg viewBox='0 0 8 8' fill="red"><path d="M1 1"/></svg>`)).toEqual({
      rootTag: `viewBox="0 0 8 8" fill="red"`,
      inner: `<path d="M1 1"/>`,
    });
  });

  it("closes the root at its matching tag, past a nested svg", () => {
    expect(splitSvgRoot(`<svg><svg><circle/></svg><path/></svg><rect/>`)?.inner).toBe(`<svg><circle/></svg><path/>`);
  });

  it("does not count a self-closing nested svg as opening one", () => {
    expect(splitSvgRoot(`<svg><svg/><path/></svg><rect/>`)?.inner).toBe(`<svg/><path/>`);
  });

  it("runs to the end when the root never closes", () => {
    expect(splitSvgRoot(`<svg><path/>`)?.inner).toBe(`<path/>`);
  });

  it("returns empty inner markup for a self-closing root", () => {
    expect(splitSvgRoot(`<svg viewBox="0 0 1 1"/>`)).toEqual({ rootTag: `viewBox="0 0 1 1"`, inner: "" });
  });

  it("sanitizes the inner markup", () => {
    expect(splitSvgRoot(`<svg><path onclick="evil()"/><script>x</script></svg>`)?.inner).toBe(`<path/>`);
  });

  it("returns null when there is no svg element", () => {
    expect(splitSvgRoot("not svg at all")).toBeNull();
  });

  it("keeps the root's own svg and xlink namespace declarations", () => {
    expect(
      splitSvgRoot(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" data-cursor-hotspot="1 1"/>`)?.rootTag,
    ).toBe(`xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" data-cursor-hotspot="1 1"`);
  });

  it("drops a root namespace declaration bound anywhere else, and every prefixed attribute it does not allow", () => {
    const svg = `<svg xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" x:href="javascript:alert(1)" style="fill:url(https://evil.example/)" onload="alert(1)" viewBox="0 0 8 8"/>`;
    expect(splitSvgRoot(svg)?.rootTag).toBe(`viewBox="0 0 8 8"`);
  });
  it("writes the root's values escaped and double-quoted for the cursor bake to read", () => {
    expect(splitSvgRoot(`<svg data-cursor-token='a"b<c' viewBox='0 0 8 8'/>`)?.rootTag).toBe(`data-cursor-token="a&quot;b&lt;c" viewBox="0 0 8 8"`);
  });

  it("returns null when the root carries two attributes whose names differ only in case", () => {
    expect(splitSvgRoot(`<svg fill="red" FILL="url(https://evil.example/)"><path/></svg>`)).toBeNull();
  });
});

describe("extractRootAttrs()", () => {
  it("reads single-quoted and mixed-case attribute names", () => {
    expect(extractRootAttrs(` viewBox="0 0 1 1" FILL='none' stroke=red`)).toEqual({ fill: "none", stroke: "red" });
  });

  it("does not read a data- attribute as a presentation attribute", () => {
    expect(extractRootAttrs(` data-stroke="red"`)).toEqual({});
  });
});

describe("wrapRootAttrs()", () => {
  it("escapes a double quote in a value", () => {
    expect(wrapRootAttrs("<path/>", { fill: 'a"b' })).toBe(`<g fill="a&quot;b"><path/></g>`);
  });
});
