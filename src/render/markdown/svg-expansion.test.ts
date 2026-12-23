import { describe, expect, it } from "bun:test";

import { sanitizeSvg } from "./svg";

const accepted = (body: string): boolean => sanitizeSvg(`<svg>${body}</svg>`).ok;

const repeat = (count: number, body: (at: number) => string): string => Array.from({ length: count }, (_unused, at) => body(at)).join("");
const shapes = (count: number, attributes = ""): string => repeat(count, () => `<circle r="1" ${attributes}/>`);
const uses = (count: number, id: string): string => repeat(count, () => `<use href="#${id}"/>`);
const points = (count: number): string => repeat(count, (at) => `${at},${at} `);

// Each reference adds 100 elements, 30 of them for the surface a pattern or a mask paints on, so 20 references add the 2,000 a drawing may add.
const HUNDRED = {
  group: `<g id="d">${shapes(99)}</g>`,
  pattern: `<pattern id="d">${shapes(69)}</pattern>`,
  marker: `<marker id="d">${shapes(99)}</marker>`,
  // One outline, since a clip of several weighs more: 91 for its 728 vertices, 7 for the length of its data and 2 for the elements.
  clip: `<clipPath id="d"><path d="M0 0${repeat(727, () => "h1")}"/></clipPath>`,
  mask: `<mask id="d">${shapes(69)}</mask>`,
};

describe("sanitizeSvg — the elements a drawing's references add", () => {
  it.each([
    ["<use>", (count: number) => HUNDRED.group + uses(count, "d")],
    ["<use> ahead of what it names", (count: number) => uses(count, "d") + HUNDRED.group],
    ["a fill", (count: number) => HUNDRED.pattern + shapes(count, 'fill="url(#d)"')],
    ["a stroke", (count: number) => HUNDRED.pattern + shapes(count, 'stroke="url(#d)"')],
    ["a fill each shape inherits", (count: number) => `${HUNDRED.pattern}<g fill="url(#d)">${shapes(count)}</g>`],
    ["a clip path", (count: number) => HUNDRED.clip + shapes(count, 'clip-path="url(#d)"')],
    ["a mask", (count: number) => HUNDRED.mask + shapes(count, 'mask="url(#d)"')],
    ["a marker at a line's end", (count: number) => HUNDRED.marker + repeat(count, () => '<line x2="1" marker-end="url(#d)"/>')],
    ["a marker at each point of a polyline", (count: number) => `${HUNDRED.marker}<polyline points="${points(count)}" marker-mid="url(#d)"/>`],
    [
      "a marker at each vertex of a path",
      (count: number) => `${HUNDRED.marker}<path d="M0 0${repeat(count - 1, () => "h1")}" marker-mid="url(#d)"/>`,
    ],
    ["an inherited marker", (count: number) => `${HUNDRED.marker}<g marker-mid="url(#d)"><polyline points="${points(count)}"/></g>`],
  ])("accepts 2,000 added through %s, and answers unparseable past it", (_label, drawing) => {
    expect([accepted(drawing(20)), accepted(drawing(21))]).toEqual([true, false]);
  });

  it.each([
    ["two characters of a text", 2, (count: number) => `<text id="t">${"b".repeat(count)}</text>`],
    ["eight vertices of a path", 8, (count: number) => `<path id="t" d="M0 0${repeat(count - 1, () => "h1")}"/>`],
    ["eight points of a polyline", 8, (count: number) => `<polyline id="t" points="${points(count)}"/>`],
  ])("counts one element more for every %s a reference repeats, and none for them written once", (_label, size, content) => {
    expect([accepted(content(14 * size) + uses(100, "t")), accepted(content(20 * size) + uses(100, "t"))]).toEqual([true, false]);
    expect(accepted(content(100_000))).toBe(true);
  });

  it.each([
    ...["x", "y", "dx", "dy"].map((name) => [name, `<text id="t" ${name}="${"1 ".repeat(40_000)}">b</text>`]),
    ["rotate", `<text id="t"><tspan rotate="${"1 ".repeat(40_000)}">b</tspan></text>`],
    ["font-family", `<text id="t" font-family="${"a".repeat(40_000)}">b</text>`],
    ["transform", `<path id="t" d="M0 0h9" transform="${"rotate(1)".repeat(10_000)}"/>`],
  ])("weighs a long %s by its length where references repeat it, and not where it is written once", (_label, content) => {
    expect([accepted(content), accepted(`${content}<g id="g">${uses(40, "t")}</g>${uses(22, "g")}`)]).toEqual([true, false]);
  });

  it("accepts 880 uses of a text with one position", () => {
    expect(accepted(`<text id="t" x="1" y="1">b</text><g id="g">${uses(40, "t")}</g>${uses(22, "g")}`)).toBe(true);
  });

  it("answers unparseable for 880 uses of a 40,000-character text, and accepts 880 of a plain line", () => {
    const drawing = (content: string) => `${content}<g id="g">${uses(40, "t")}</g>${uses(22, "g")}`;
    const drawings = [`<text id="t">${"b".repeat(40_000)}</text>`, '<path id="t" stroke="red" d="M0 0L600 600"/>'].map(drawing);
    expect(drawings.map(accepted)).toEqual([false, true]);
  });

  it.each([
    ["on the shape", '<rect id="t" fill="url(#g)"/>'],
    ["on a group a reference repeats", '<g id="t" fill="url(#g)"><rect/></g>'],
    ["inherited through the references", '<rect id="t"/>'],
  ])("counts sixteen elements for each gradient paint, and one for every hundred stops, %s", (_label, content) => {
    const drawing = (stops: number, count: number) =>
      `<linearGradient id="g">${repeat(stops, () => '<stop offset="0"/>')}</linearGradient>${content}<g fill="url(#g)">${uses(count, "t")}</g>`;
    expect([accepted(drawing(2, 100)), accepted(drawing(2, 120))]).toEqual([true, false]);
    expect([accepted(drawing(1_000, 65)), accepted(drawing(1_000, 80))]).toEqual([true, false]);
  });

  it("counts a gradient at each shape that is written with it too", () => {
    const drawing = (count: number) => `<linearGradient id="g"><stop offset="0"/></linearGradient>${shapes(count, 'fill="url(#g)"')}`;
    expect([accepted(drawing(125)), accepted(drawing(126))]).toEqual([true, false]);
  });

  it.each([
    ["a group with opacity", '<g opacity=".9"><rect/><circle r="1"/></g>'],
    ["a link with opacity in percent", '<a opacity="90%"><rect/></a>'],
    ["a text with opacity", '<text opacity=".9">b</text>'],
    ["an opacity a browser may read otherwise", '<g opacity="1x"><rect/></g>'],
    ["a shape clipped by a text", '<rect clip-path="url(#text)"/>'],
    ["a shape clipped by a clipped shape", '<rect clip-path="url(#clipped)"/>'],
    ["a shape clipped by a <use>", '<rect clip-path="url(#used)"/>'],
  ])("counts twelve elements for the layer of %s, written once or repeated", (_label, layered) => {
    const clips =
      '<circle id="c" r="9"/><clipPath id="round"><circle r="9"/></clipPath><clipPath id="text"><text>b</text></clipPath>' +
      '<clipPath id="clipped"><rect clip-path="url(#round)"/></clipPath><clipPath id="used"><use href="#c"/></clipPath>';
    const drawing = (count: number) => clips + layered.repeat(count);
    expect([accepted(drawing(100)), accepted(drawing(170))]).toEqual([true, false]);
    expect(accepted(`${clips}<g id="t">${layered.repeat(20)}</g>${uses(20, "t")}`)).toBe(false);
  });

  it("answers unparseable for nested layers a reference repeats, and for 60 written copies of them", () => {
    const nested = (depth: number, attributes: string, body: string) => `${`<g ${attributes}>`.repeat(depth)}${body}${"</g>".repeat(depth)}`;
    const reused = (content: string, inner: number, outer: number) =>
      `<g id="t">${content}</g><g id="g">${uses(inner, "t")}</g>${uses(outer, "g")}`;
    const faded = nested(20, 'opacity=".9"', '<rect/><circle r="1"/>');
    const clipped = `<clipPath id="c"><text>b</text></clipPath>${nested(8, 'clip-path="url(#c)"', "<rect/>")}`;
    const drawings = [reused(faded, 8, 8), reused(clipped, 7, 9), nested(58, 'opacity=".9"', "<rect/>").repeat(60), faded];
    expect(drawings.map(accepted)).toEqual([false, false, false, true]);
  });

  const curves = (count: number, id = "") => `<path id="${id}" d="M0 0Q9 9 50 50${"T12 34".repeat(count)}"/>`;
  const lines = (count: number) => `<path d="M0 0${"L12 34".repeat(count)}"/>`;
  const polygon = `<polygon points="${points(4_000)}"/>`;
  const clipped = (inner: string, id = "c") => `<clipPath id="${id}">${inner}</clipPath><rect clip-path="url(#${id})"/>`;

  it.each([
    ["a path of 1,000 curves and a small rect", clipped(`${curves(1_000)}<rect width="1" height="1"/>`)],
    ["two paths of 1,000 curves", clipped(curves(1_000) + curves(1_000))],
    ["two paths of 4,000 lines", clipped(lines(4_000) + lines(4_000))],
    ["two polygons of 4,000 points", clipped(polygon + polygon)],
    ["two paths each, in ten clips", repeat(10, (at) => clipped(curves(150) + curves(150), `c${at}`))],
    ["paths a <use> brings in", `<defs>${curves(200, "p")}</defs>${clipped(uses(10, "p"))}`],
  ])("answers unparseable for a clip whose outlines cost too much to unite: %s", (_label, drawing) => {
    expect(accepted(drawing)).toBe(false);
  });

  it("accepts a clip of one long path, a clip of a few shapes, and long paths no clip unites", () => {
    const drawings = [
      clipped(curves(1_000)),
      clipped(`${curves(1_000)}<title>b</title>`),
      clipped(shapes(2)),
      clipped(shapes(100)),
      clipped(curves(100) + curves(100)),
      curves(1_000) + curves(1_000),
    ];
    expect(drawings.map(accepted)).toEqual(drawings.map(() => true));
  });

  it("counts the layer of a marker with opacity at every vertex", () => {
    const drawing = (vertices: number, opacity: string) =>
      `<marker id="m" ${opacity}><rect stroke="red"/></marker><path d="M0 0${"h0".repeat(vertices - 1)}" marker-mid="url(#m)"/>`;
    expect([drawing(999, 'opacity=".9"'), drawing(999, ""), drawing(50, 'opacity=".9"')].map(accepted)).toEqual([false, true, true]);
  });

  it("adds nothing for an opacity of 1, one on a shape painted once, or a clip by plain shapes", () => {
    const round = '<clipPath id="c"><circle r="9"/></clipPath><rect id="t" clip-path="url(#c)"/>';
    const drawings = ['<g opacity="1"><rect/></g>'.repeat(500), '<rect opacity=".5"/>'.repeat(500), round + uses(400, "t")];
    expect(drawings.map(accepted)).toEqual([true, true, true]);
  });

  it("counts one element past the bound", () => {
    const full = `${HUNDRED.group}${uses(20, "d")}<circle id="one" r="1"/>`;
    expect([accepted(full), accepted(`${full}<use href="#one"/>`)]).toEqual([true, false]);
  });

  it("multiplies through nested references", () => {
    const nested = (count: number) => `<g id="a">${shapes(9)}</g><g id="b">${uses(10, "a")}</g>${uses(count, "b")}`;
    expect([accepted(nested(17)), accepted(nested(18))]).toEqual([true, false]);
  });

  it.each(["", 'fill="red"', 'marker-mid="none"'])(
    "answers unparseable where nested references overflow a number, in a group with '%s'",
    (attributes) => {
      const levels = repeat(400, (at) => `<g id="a${at + 1}">${uses(10, `a${at}`)}</g>`);
      expect(accepted(`<g id="a0"><path d="M0 0h1"/></g>${levels}<g ${attributes}><use href="#a400"/></g>`)).toBe(false);
    },
  );

  it("counts a pattern inherited through <use>", () => {
    const drawing = (count: number) => `${HUNDRED.pattern}<rect id="r"/><g fill="url(#d)">${uses(count, "r")}</g>`;
    expect([accepted(drawing(19)), accepted(drawing(20))]).toEqual([true, false]);
  });

  it("counts a pattern's content through another pattern's href", () => {
    const drawing = (count: number) => `${HUNDRED.pattern}<pattern id="e" href="#d"/>${shapes(count, 'fill="url(#e)"')}`;
    expect([accepted(drawing(14)), accepted(drawing(15))]).toEqual([true, false]);
  });

  it.each(["red", " Red ", "none", "currentColor", "#abc", "#aabbcc80"])(
    "adds nothing for a shape whose own paint '%s' replaces the inherited one",
    (paint) => {
      const drawings = ["fill", "stroke"].map((name) => `${HUNDRED.pattern}<g ${name}="url(#d)">${shapes(500, `${name}="${paint}"`)}</g>`);
      expect(drawings.map(accepted)).toEqual([true, true]);
    },
  );

  it.each(["inherit", "unset", "", "bogus", "rgb(bogus)", "#12345"])(
    "counts the inherited pattern under a paint '%s', which a browser reads as inherited",
    (paint) => {
      const onShapes = ["fill", "stroke"].map((name) => `${HUNDRED.pattern}<g ${name}="url(#d)">${shapes(500, `${name}="${paint}"`)}</g>`);
      const throughContent = ["fill", "stroke"].map(
        (name) =>
          `${HUNDRED.pattern}<g ${name}="url(#d)"><g ${name}="${paint}"><pattern id="outer"><rect/><rect/></pattern></g></g>${shapes(12, 'fill="url(#outer)"')}`,
      );
      expect([...onShapes, ...throughContent].map(accepted)).toEqual([false, false, false, false]);
    },
  );

  it.each(["&#160;", "&#xfeff;", "&#11;"])("writes the paint and marker it judged, without the %s a browser would not skip", (space) => {
    const clean = sanitizeSvg(`<svg><path fill="${space}red" stroke="${space}#abc" marker-mid="${space}none"/></svg>`);
    expect(clean.ok && clean.data.children[0]).toEqual({
      tag: "path",
      attributes: [
        ["fill", "red"],
        ["stroke", "#abc"],
        ["marker-mid", "none"],
      ],
      children: [],
    });
  });

  it("counts a pattern once for each run of a text's own strings", () => {
    const runs = (count: number) => `${HUNDRED.pattern}<text fill="url(#d)">${repeat(count, () => 'b<tspan fill="red">c</tspan>')}</text>`;
    expect([runs(20), runs(21)].map(accepted)).toEqual([true, false]);
  });

  it("answers unparseable for a pattern beside a link, which the page's stylesheet may underline", () => {
    const texts = ["fill", "stroke"].flatMap((name) => [
      `<text ${name}="url(#d)">${repeat(100, () => '<a><tspan fill="red">b</tspan></a>')}</text>`,
      `<text><a ${name}="url(#d)">b</a></text>`,
      `<text ${name}="url(#d)"><a text-decoration="none">b</a></text>`,
    ]);
    expect(texts.map((text) => accepted(HUNDRED.pattern + text))).toEqual([false, false, false, false, false, false]);
    expect(texts.map(accepted)).toEqual([true, true, true, true, true, true]);
  });

  it("counts a pattern once for each character a rotated tspan holds, nested ones included, and once for a text without rotation", () => {
    const rotated = (count: number) =>
      `${HUNDRED.pattern}<text><tspan rotate="5"><tspan fill="url(#d)">${"b".repeat(count)}</tspan></tspan></text>`;
    const plain = `${HUNDRED.pattern}<text fill="url(#d)">${"b".repeat(500)}</text>`;
    expect([rotated(20), rotated(21), plain].map(accepted)).toEqual([true, false, true]);
  });

  it.each(["overline", "line-through", "underline", "overline underline"])(
    "answers unparseable for a pattern beside a text decorated with %s",
    (line) => {
      const texts = ["fill", "stroke"].flatMap((name) => [
        `<text ${name}="url(#d)" text-decoration="${line}">b</text>`,
        `<text ${name}="url(#d)" text-decoration="${line}"><tspan fill="red">b</tspan></text>`,
      ]);
      expect(texts.map((text) => accepted(HUNDRED.pattern + text))).toEqual([false, false, false, false]);
      expect(texts.map(accepted)).toEqual([true, true, true, true]);
    },
  );

  it("accepts a pattern beside a text whose decoration is none", () => {
    expect(accepted(`${HUNDRED.pattern}<text fill="url(#d)" text-decoration="none">b</text>`)).toBe(true);
  });

  it.each([
    ["markers", "marker", "marker-end", (at: number) => `<marker id="n${at + 1}"><line marker-end="url(#n${at})"/></marker>`],
    ["masks", "mask", "mask", (at: number) => `<mask id="n${at + 1}"><rect mask="url(#n${at})"/></mask>`],
    ["clip paths", "clipPath", "clip-path", (at: number) => `<clipPath id="n${at + 1}" clip-path="url(#n${at})"><rect/></clipPath>`],
    ["patterns by href", "pattern", "fill", (at: number) => `<pattern id="n${at + 1}" href="#n${at}"/>`],
  ])("accepts %s nested two deep and answers unparseable for three", (_label, tag, attribute, level) => {
    const drawing = (depth: number) => `<${tag} id="n0"><rect/></${tag}>${repeat(depth - 1, level)}<line ${attribute}="url(#n${depth - 1})"/>`;
    expect([2, 3].map((depth) => accepted(drawing(depth)))).toEqual([true, false]);
  });

  it.each([
    ["on a shape", '<pattern id="q"><rect fill="url(#p)"/></pattern>'],
    ["through <use>", '<g id="g"><rect fill="url(#p)"/></g><pattern id="q"><use href="#g"/></pattern>'],
    ["through a mask", '<mask id="m"><rect fill="url(#p)"/></mask><pattern id="q"><rect mask="url(#m)"/></pattern>'],
    ["inherited where it is written", '<g fill="url(#p)"><pattern id="q"><rect/></pattern></g>'],
  ])("answers unparseable for a pattern painted inside another, %s", (_label, outer) => {
    const inner = '<pattern id="p"><rect/></pattern>';
    expect([accepted(`${inner}${outer}<rect fill="url(#q)"/>`), accepted(`${outer}<rect fill="url(#q)"/>`)]).toEqual([false, true]);
  });

  it("accepts a pattern inside a mask", () => {
    expect(accepted('<pattern id="p"><rect/></pattern><mask id="m"><rect fill="url(#p)"/></mask><rect mask="url(#m)"/>')).toBe(true);
  });

  it("answers unparseable for a pattern beside a context paint, which paints the pattern again at each marker", () => {
    const drawing = (paint: string, definition: string) =>
      `${definition}<marker id="m"><rect fill="${paint}"/></marker><polyline points="0,0 1,1" fill="url(#d)" marker-mid="url(#m)"/>`;
    const drawings = [
      drawing("context-fill", HUNDRED.pattern),
      drawing("Context-Stroke", HUNDRED.pattern),
      drawing("context-fill", ""),
      drawing("red", HUNDRED.pattern),
    ];
    expect(drawings.map(accepted)).toEqual([false, false, true, true]);
  });

  it("adds nothing for the elements a drawing writes out, a gradient nothing takes or a reference to nothing", () => {
    const gradient = '<linearGradient id="g"><stop offset="0"/><stop offset="1"/></linearGradient>';
    const drawings = [shapes(5_000), gradient + shapes(5_000), uses(3_000, "missing"), shapes(3_000, 'fill="url(#missing)"')];
    expect(drawings.map(accepted)).toEqual([true, true, true, true]);
  });

  it("adds nothing for a reference to what holds it", () => {
    const patternInItsOwnGroup = '<g fill="url(#p)"><pattern id="p"><rect/></pattern><rect/></g>';
    expect(['<g id="a"><use href="#a"/></g>', patternInItsOwnGroup].map(accepted)).toEqual([true, true]);
  });

  it("answers unparseable for a cycle through a second id, whose own count the cycle would hide", () => {
    const drawing = `<g id="a">${shapes(1_500)}<use href="#b"/></g><g id="b"><use href="#a"/></g>${uses(100, "b")}`;
    expect(accepted(drawing)).toBe(false);
  });

  it("answers unparseable for a chain of 20,000 references rather than running out of stack", () => {
    expect(accepted(repeat(20_000, (at) => `<g id="n${at}"><use href="#n${at + 1}"/></g>`))).toBe(false);
  });

  it("answers unparseable for the 1,204-character fence whose nested references paint 1,000,000 shapes", () => {
    const levels = repeat(6, (at) => `<g id="a${at + 1}">${uses(10, `a${at}`)}</g>`);
    expect(accepted(`<defs><g id="a0"><path d="M0 0h1"/></g>${levels}</defs><use href="#a6"/>`)).toBe(false);
  });
});
