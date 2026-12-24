import {
  BLACK_INK,
  CONTACT_SIZE,
  LETTERHEAD_GAP,
  LETTERHEAD_LINE_GAP,
  LETTERHEAD_MARK_GAP,
  LETTERHEAD_MARK_WIDTH,
  LETTERHEAD_NAME_SIZE,
  LETTERHEAD_TAGLINE_SIZE,
  OPAQUE_INK,
  RULE_WEIGHT,
} from "./geometry";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { createPdfPen, roundedBoxCommands, transformCommands } from "./path";
import { openPdfElement } from "./tree";
import type {
  Ink,
  PdfArtifact,
  PdfArtwork,
  PdfArtworkPath,
  PdfCursor,
  PdfCursorOptions,
  PdfDestination,
  PdfLetterhead,
  PdfLink,
  PdfPage,
  PdfResolvedPage,
  PdfScopeFrame,
  PdfTag,
} from "./types";
import { BASE14_TYPESETTING } from "./typesetting";

function closing(ink: Ink): Ink {
  return ink[3] === undefined ? BLACK_INK : OPAQUE_INK;
}

function markWidthOf(letterhead: PdfLetterhead): number {
  return letterhead.mark === undefined ? 0 : (letterhead.markWidth ?? LETTERHEAD_MARK_WIDTH);
}

function letterheadHeight(letterhead: PdfLetterhead): number {
  const mark = letterhead.mark;
  const artwork = mark === undefined ? 0 : (markWidthOf(letterhead) * mark.height) / mark.width;
  const wording = LETTERHEAD_NAME_SIZE + LETTERHEAD_LINE_GAP + LETTERHEAD_TAGLINE_SIZE;
  return Math.max(artwork, wording);
}

/** Where the first line of a page sits, once a letterhead has taken the room it needs. @internal */
export function letterheadTop(letterhead: PdfLetterhead | undefined, paper: PdfResolvedPage = resolvePdfPage()): number {
  const top = paper.margin.top;
  return letterhead === undefined ? top : top + letterheadHeight(letterhead) + LETTERHEAD_GAP * 2;
}

/** What `newPage` raises at a cursor's ceiling; `paginateWithin` is the only thing that catches it. @internal */
export class PdfPageCeiling extends Error {}

interface LinkArea {
  owner: symbol;
  target: PdfDestination;
  box: { x: number; width: number };
  link: PdfLink;
  at: number;
  low: number;
}

/** A cursor over a fresh document, repeating `letterhead` at the head of every page it opens. @internal */
export function createCursor(letterhead: PdfLetterhead | undefined, options: PdfCursorOptions = {}): PdfCursor {
  const { channel = {}, paper = resolvePdfPage(), header, measure, typesetting = BASE14_TYPESETTING, ceiling, cellLinks = false } = options;
  const bottom = options.bottom ?? computePdfContentBox(paper).bottom;
  const content = computePdfContentBox(paper);
  const pages: PdfPage[] = [];
  let top = content.top;
  let page: PdfPage = { nodes: [], links: [], y: content.top, letterheadNodes: 0 };
  let tag: PdfTag = "value";
  let alt: string | undefined;
  let areas: readonly LinkArea[] = [];
  let backing = false;
  let scope: readonly PdfScopeFrame[] = [];
  let artifact: PdfArtifact | undefined;
  const marked = (): { tag: PdfTag; alt?: string; scope?: readonly PdfScopeFrame[]; artifact?: PdfArtifact; link?: number; decoration?: true } => {
    const linking = areas.at(-1)?.at;
    return {
      tag: linking === undefined ? tag : "link",
      ...(alt === undefined ? {} : { alt }),
      ...(scope.length === 0 ? {} : { scope }),
      ...(artifact === undefined ? {} : { artifact }),
      ...(linking === undefined ? {} : { link: linking }),
      ...(linking !== undefined && (backing || tag === "rule") ? { decoration: true } : {}),
    };
  };
  const linkHere = (owner: symbol, target: PdfDestination, box: { x: number; width: number }): LinkArea => {
    const link: PdfLink = { owner, target, x: box.x, y: page.y, width: box.width, height: 0 };
    const links = (page.links ??= []);
    links.push(link);
    return { owner, target, box, link, at: links.length - 1, low: page.y };
  };

  const cursor: PdfCursor = {
    pages,
    channel,
    paper,
    typesetting,
    get pageTop() {
      return top;
    },
    get y() {
      return page.y;
    },
    set y(value: number) {
      page.y = value;
      // A row moves back up between its children, so an area ends at the lowest baseline it reached.
      for (const area of areas) area.low = Math.max(area.low, value);
    },
    get empty() {
      return page.nodes.length === page.letterheadNodes;
    },
    tagged(next, draw, describe) {
      const [wasTag, wasAlt] = [tag, alt];
      [tag, alt] = [next, describe];
      draw();
      [tag, alt] = [wasTag, wasAlt];
    },
    backdrop(draw) {
      const was = backing;
      backing = true;
      draw();
      backing = was;
    },
    grouped(frame, draw) {
      const was = scope;
      scope = [...scope, frame];
      draw();
      scope = was;
    },
    furniture(kind, draw) {
      const was = artifact;
      artifact = kind;
      draw();
      artifact = was;
    },
    text(run, x, y, face, size, tracking = 0, placeholder, embedded) {
      const set = embedded === undefined ? typesetting.embedded(face)?.name : (embedded ?? undefined);
      page.nodes.push({
        kind: "text",
        ...marked(),
        x,
        y,
        run,
        face,
        size,
        tracking,
        ...(placeholder === undefined ? {} : { placeholder }),
        ...(set === undefined ? {} : { embedded: set }),
      });
    },
    linked(owner, target, box, draw) {
      const depth = areas.length;
      areas = [...areas, linkHere(owner, target, box)];
      draw();
      // Read back rather than held: a page opened inside `draw` moves every open area onto it.
      const link = areas[depth]?.link;
      if (link !== undefined) link.height = page.y - link.y;
      areas = areas.slice(0, depth);
    },
    cell(box, draw) {
      const around = areas.at(-1);
      if (!cellLinks || around === undefined) draw();
      else cursor.linked(around.owner, around.target, box, draw);
    },
    path(commands, paint = {}) {
      page.nodes.push({ kind: "path", ...marked(), commands, ...paint });
    },
    image(of, x, y, width, height, alpha) {
      page.nodes.push({ kind: "image", ...marked(), x, y, width, height, image: of, ...(alpha === undefined ? {} : { alpha }) });
    },
    rule(y) {
      cursor.segment(content.x, y, content.width, RULE_WEIGHT);
    },
    segment(x, y, width, weight) {
      cursor.path(
        createPdfPen()
          .move(x, y)
          .line(x + width, y)
          .commands(),
        { paint: "stroke", weight },
      );
    },
    polyline(points, weight) {
      const pen = createPdfPen();
      for (const [index, [x, y]] of points.entries()) (index === 0 ? pen.move : pen.line).call(pen, x, y);
      cursor.path(pen.commands(), { paint: "stroke", weight });
    },
    roundedRect(x, y, size, radius, weight) {
      cursor.path(roundedBoxCommands(x, y, size, size, radius), { paint: "stroke", weight });
    },
    ink(color, onto = "fill") {
      page.nodes.push({ kind: "ink", ...marked(), channel: onto, ink: color });
    },
    painted(ink, draw) {
      if (ink === undefined) {
        draw();
        return;
      }
      cursor.ink(ink);
      draw();
      cursor.ink(closing(ink));
    },
    stroked(ink, draw) {
      if (ink === undefined) {
        draw();
        return;
      }
      cursor.ink(ink, "stroke");
      draw();
      cursor.ink(closing(ink), "stroke");
    },
    newPage() {
      if (ceiling !== undefined && !(pages.length < ceiling)) throw new PdfPageCeiling();
      const open = areas;
      for (const area of open) area.link.height = area.low - area.link.y;
      // A letterhead or header drawn here is no part of a link whose content broke the page.
      areas = [];
      page = { nodes: [], links: [], y: content.top, letterheadNodes: 0 };
      pages.push(page);
      if (letterhead !== undefined) {
        const masthead = (): void => {
          drawLetterhead(cursor, letterhead, content);
          page.y = letterheadTop(letterhead, paper);
        };
        if (pages.length > 1) cursor.furniture("pagination", masthead);
        else masthead();
      }
      if (header !== undefined && measure !== undefined) {
        cursor.furniture("pagination", () => {
          for (const element of header.elements)
            for (const fragment of openPdfElement(element).fragments(measure, typesetting)) fragment.paint(cursor);
        });
      }
      top = page.y;
      page.letterheadNodes = page.nodes.length;
      areas = open.map(({ owner, target, box }) => linkHere(owner, target, box));
    },
    reserve(height) {
      if (page.y + height > bottom) cursor.newPage();
    },
  };

  return cursor;
}

function sameInk(one: Ink | undefined, other: Ink | undefined): boolean {
  return one !== undefined && other !== undefined && one.length === other.length && one.every((channel, index) => channel === other[index]);
}

function colorOf(ink: Ink): Ink {
  return [ink[0], ink[1], ink[2]];
}

function paintOf(drawn: PdfArtworkPath): "fill" | "stroke" | "fill-stroke" {
  return drawn.stroke === undefined ? "fill" : drawn.fill === undefined ? "stroke" : "fill-stroke";
}

function splitByAlpha(drawn: PdfArtworkPath): readonly PdfArtworkPath[] {
  const { fill, stroke } = drawn;
  if (fill === undefined || stroke === undefined || fill[3] === stroke[3]) return [drawn];
  return [
    { commands: drawn.commands, fill },
    { commands: drawn.commands, stroke, weight: drawn.weight },
  ];
}

function drawArtwork(cursor: PdfCursor, artwork: PdfArtwork, x: number, y: number, width: number): void {
  const scale = width / artwork.width;
  let fill: Ink | undefined;
  let stroke: Ink | undefined;
  for (const drawn of artwork.paths.flatMap(splitByAlpha)) {
    const nextFill = drawn.fill === undefined ? undefined : colorOf(drawn.fill);
    const nextStroke = drawn.stroke === undefined ? undefined : colorOf(drawn.stroke);
    if (nextFill !== undefined && !sameInk(nextFill, fill)) cursor.ink(nextFill);
    if (nextStroke !== undefined && !sameInk(nextStroke, stroke)) cursor.ink(nextStroke, "stroke");
    fill = nextFill ?? fill;
    stroke = nextStroke ?? stroke;
    const alpha = drawn.fill?.[3] ?? drawn.stroke?.[3];
    cursor.path(transformCommands(drawn.commands, x, y, scale), {
      paint: paintOf(drawn),
      ...(drawn.weight === undefined ? {} : { weight: drawn.weight * scale }),
      ...(alpha === undefined ? {} : { alpha }),
    });
  }
  if (fill !== undefined) cursor.ink(BLACK_INK);
  if (stroke !== undefined) cursor.ink(BLACK_INK, "stroke");
}

function drawLetterhead(cursor: PdfCursor, letterhead: PdfLetterhead, content: { x: number; width: number; top: number }): void {
  const right = content.x + content.width;
  const markWidth = markWidthOf(letterhead);
  const wordingX = content.x + (markWidth === 0 ? 0 : markWidth + LETTERHEAD_MARK_GAP);
  const nameY = content.top + LETTERHEAD_NAME_SIZE;
  const taglineY = nameY + LETTERHEAD_LINE_GAP + LETTERHEAD_TAGLINE_SIZE;

  const mark = letterhead.mark;
  if (mark !== undefined) {
    cursor.tagged(
      "artwork",
      () => {
        drawArtwork(cursor, mark, content.x, content.top, markWidth);
      },
      mark.alt,
    );
  }

  cursor.tagged("letterhead", () => {
    cursor.painted(cursor.channel.letterhead, () => {
      cursor.text(letterhead.name, wordingX, nameY, "regular", LETTERHEAD_NAME_SIZE);
      cursor.text(letterhead.tagline, wordingX, taglineY, "regular", LETTERHEAD_TAGLINE_SIZE);
      for (const [line, at] of [
        [letterhead.email, nameY],
        [letterhead.phone, taglineY],
      ] as const) {
        cursor.text(line, right - cursor.typesetting.width(line, CONTACT_SIZE), at, "regular", CONTACT_SIZE);
      }
    });
  });

  cursor.tagged("rule", () => {
    cursor.stroked(cursor.channel.rule, () => {
      cursor.rule(content.top + letterheadHeight(letterhead) + LETTERHEAD_GAP);
    });
  });
}
