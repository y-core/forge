import { createCursor, letterheadTop, PdfPageCeiling } from "./cursor";
import { PdfOverflow, place } from "./elements";
import { HEADED, HEADING_TRACKING, INTRO_LINE, INTRO_SIZE, LINE, SUBTITLE_SIZE, TITLE_SIZE } from "./geometry";
import { measureRun } from "./measure";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { capitals } from "./text";
import { convertToPdfElements, openPdfElement } from "./tree";
import type {
  Ink,
  PdfBand,
  PdfBox,
  PdfBreakLimits,
  PdfChannel,
  PdfCursor,
  PdfDocument,
  PdfElement,
  PdfPage,
  PdfResolvedPage,
  PdfTypesetting,
} from "./types";
import { BASE14_TYPESETTING } from "./typesetting";

function drawFrontMatter(cursor: PdfCursor, doc: PdfDocument, measure: PdfBox, bottom: number): void {
  const set = cursor.typesetting;
  const drawLines = (
    tag: "title" | "intro" | "subtitle",
    lines: readonly string[],
    advance: number,
    ink: Ink | undefined,
    draw: (line: string) => void,
  ): void => {
    const total = lines.length * advance;
    if (lines.length > 0 && advance > measure.height) throw new PdfOverflow(advance, measure.height);
    if (tag !== "intro" && total <= measure.height) cursor.reserve(total);
    let from = 0;
    do {
      if (lines.length > 0) cursor.reserve(advance);
      const to = from + Math.max(1, Math.floor((bottom - cursor.y) / advance));
      // A heading's later pages are body copy: a heading tag on each would announce, and bookmark, one section per page.
      cursor.tagged(from === 0 || tag === "intro" ? tag : "value", () => {
        // Painted a page at a time: ink does not carry onto a new page, and left open it would color the footer drawn later on this one.
        cursor.painted(ink, () => {
          for (const line of lines.slice(from, to)) {
            cursor.y += advance;
            draw(line);
          }
        });
      });
      from = to;
    } while (from < lines.length);
  };
  drawLines("title", set.wrap(capitals(doc.title), TITLE_SIZE, measure.width, HEADED), TITLE_SIZE + 4, cursor.channel.heading, (line) => {
    cursor.text(line, measure.x, cursor.y, "bold", TITLE_SIZE, HEADING_TRACKING);
  });
  if (doc.intro !== undefined) {
    cursor.y += 4;
    drawLines("intro", set.wrap(doc.intro, INTRO_SIZE, measure.width), INTRO_LINE, cursor.channel.intro, (line) => {
      cursor.text(line, measure.x, cursor.y, "regular", INTRO_SIZE);
    });
    cursor.y += 4;
  }
  if (doc.subtitle !== undefined) {
    drawLines("subtitle", set.wrap(doc.subtitle, SUBTITLE_SIZE, measure.width), LINE, undefined, (line) => {
      cursor.text(line, measure.x, cursor.y, "regular", SUBTITLE_SIZE);
    });
  }
  cursor.reserve(8);
  cursor.y += 8;
  cursor.tagged("rule", () => {
    cursor.stroked(cursor.channel.rule, () => {
      cursor.rule(cursor.y);
    });
  });
  cursor.y += 8;
}

function sections(content: readonly PdfElement[]): PdfElement[][] {
  const runs: PdfElement[][] = [];
  for (const one of content) {
    const last = runs.at(-1);
    if (openPdfElement(one).startsSection === true || last === undefined) runs.push([one]);
    else last.push(one);
  }
  return runs;
}

function bandOf(content: PdfContentOrUndefined, box: PdfBox, set?: PdfTypesetting): PdfBand | undefined {
  const elements = convertToPdfElements(content ?? null);
  if (elements.length === 0) return undefined;
  const height = elements.reduce((total, element) => total + openPdfElement(element).measure(box.width, set).height, 0);
  return { elements, height };
}

type PdfContentOrUndefined = Parameters<typeof convertToPdfElements>[0] | undefined;

function paintBand(page: PdfPage, band: PdfBand, box: PdfBox, y: number, channel: PdfChannel, paper: PdfResolvedPage, set: PdfTypesetting): void {
  // The band's room is already out of the content box, so nothing here may break: rounding would open a second page that is never copied.
  const scratch = createCursor(undefined, { channel, paper, typesetting: set, bottom: Number.POSITIVE_INFINITY });
  scratch.newPage();
  scratch.y = y;
  scratch.furniture("pagination", () => {
    for (const element of band.elements) place(scratch, element, box);
  });
  const [painted] = scratch.pages;
  const links = (page.links ??= []);
  const placed = links.length;
  links.push(...(painted?.links ?? []));
  for (const node of painted?.nodes ?? []) page.nodes.push(node.link === undefined ? node : { ...node, link: node.link + placed });
}

/** The document flowed onto pages, stopping at `ceiling` or at an element no page could hold, which `over` and `overflow` report. @internal */
export function paginateWithin(
  doc: PdfDocument,
  channel: PdfChannel = {},
  paper: PdfResolvedPage = resolvePdfPage(),
  limits: PdfBreakLimits = {},
  set: PdfTypesetting = BASE14_TYPESETTING,
  ceiling?: number,
  tagged = false,
): { pages: PdfPage[]; over: boolean; overflow?: PdfOverflow } {
  const page = computePdfContentBox(paper);
  const full: PdfBox = { x: page.x, width: page.width, height: page.bottom - page.top };
  const header = bandOf(doc.header, full, set);
  const footer = bandOf(doc.footer, full, set);

  const top = letterheadTop(doc.letterhead, paper) + (header?.height ?? 0);
  const bottom = page.bottom - (footer?.height ?? 0);
  const measure: PdfBox = { x: page.x, width: page.width, height: bottom - top };
  const cursor = createCursor(doc.letterhead, {
    channel,
    paper,
    header,
    measure,
    bottom,
    typesetting: set,
    cellLinks: tagged,
    ...(ceiling === undefined ? {} : { ceiling }),
  });
  try {
    cursor.newPage();
    drawFrontMatter(cursor, doc, measure, bottom);

    for (const elements of sections(convertToPdfElements(doc.content))) {
      if (elements[0] !== undefined && openPdfElement(elements[0]).startsSection === true && !cursor.empty) {
        const { height, fits } = measureRun(elements, measure, top, bottom, set);
        if (fits && cursor.y + height > bottom) cursor.newPage();
      }
      for (const element of elements) place(cursor, element, measure, limits);
    }
    if (footer !== undefined) {
      for (const built of cursor.pages) paintBand(built, footer, measure, bottom, channel, paper, set);
    }
  } catch (thrown) {
    if (thrown instanceof PdfOverflow) return { pages: cursor.pages, over: false, overflow: thrown };
    if (!(thrown instanceof PdfPageCeiling)) throw thrown;
    return { pages: cursor.pages, over: true };
  }
  return { pages: cursor.pages, over: false };
}
