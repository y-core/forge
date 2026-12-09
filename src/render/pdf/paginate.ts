import { createCursor, letterheadTop, PdfPageCeiling } from "./cursor";
import { PdfOverflow, place } from "./elements";
import { HEADED, HEADING_TRACKING, INTRO_LINE, INTRO_SIZE, LINE, SUBTITLE_SIZE, TITLE_SIZE } from "./geometry";
import { measureRun } from "./measure";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { capitals } from "./text";
import { convertToPdfElements, openPdfElement } from "./tree";
import type {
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

function drawFrontMatter(cursor: PdfCursor, doc: PdfDocument, measure: PdfBox): void {
  const set = cursor.typesetting;
  cursor.tagged("title", () => {
    cursor.painted(cursor.channel.heading, () => {
      for (const line of set.wrap(capitals(doc.title), TITLE_SIZE, measure.width, HEADED)) {
        cursor.y += TITLE_SIZE + 4;
        cursor.text(line, measure.x, cursor.y, "bold", TITLE_SIZE, HEADING_TRACKING);
      }
    });
  });
  if (doc.intro !== undefined) {
    cursor.y += 4;
    cursor.tagged("intro", () => {
      cursor.painted(cursor.channel.intro, () => {
        for (const line of set.wrap(doc.intro ?? "", INTRO_SIZE, measure.width)) {
          cursor.y += INTRO_LINE;
          cursor.text(line, measure.x, cursor.y, "regular", INTRO_SIZE);
        }
      });
    });
    cursor.y += 4;
  }
  if (doc.subtitle !== undefined) {
    cursor.tagged("subtitle", () => {
      for (const line of set.wrap(doc.subtitle ?? "", SUBTITLE_SIZE, measure.width)) {
        cursor.y += LINE;
        cursor.text(line, measure.x, cursor.y, "regular", SUBTITLE_SIZE);
      }
    });
  }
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
  const scratch = createCursor(undefined, { channel, paper, typesetting: set });
  scratch.newPage();
  scratch.y = y;
  scratch.furniture("pagination", () => {
    for (const element of band.elements) place(scratch, element, box);
  });
  page.nodes.push(...(scratch.pages[0]?.nodes ?? []));
}

/** The document flowed onto pages, stopping at `ceiling` or at an element no page could hold, which `over` and `overflow` report. @internal */
export function paginateWithin(
  doc: PdfDocument,
  channel: PdfChannel = {},
  paper: PdfResolvedPage = resolvePdfPage(),
  limits: PdfBreakLimits = {},
  set: PdfTypesetting = BASE14_TYPESETTING,
  ceiling?: number,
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
    ...(ceiling === undefined ? {} : { ceiling }),
  });
  try {
    cursor.newPage();
    drawFrontMatter(cursor, doc, measure);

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
