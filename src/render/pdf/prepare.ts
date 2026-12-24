import { err, ok } from "../../result/result";
import { checkArtwork } from "./artwork";
import { conformanceViolations } from "./conformance";
import { collectPdfImages, unwrittenImageField } from "./image";
import { ATTACHMENT_RELATIONSHIPS, DEFAULT_ORPHANS, DEFAULT_PDF_MAX_PAGES, DEFAULT_WIDOWS, LINK_SCHEMES, pdfTaggingOn } from "./limits";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { pdfInkNames } from "./palette";
import { markedRuns } from "./structure";
import { uncovered, winAnsiByte } from "./text";
import { convertToPdfElements, walkPdfBlocks } from "./tree";
import type {
  Ink,
  PdfAttachment,
  PdfChannel,
  PdfDocument,
  PdfDocumentFonts,
  PdfInfo,
  PdfInkName,
  PdfLetterhead,
  PdfLink,
  PdfNode,
  PdfPage,
  PdfPalette,
  PdfPrepared,
  PdfRenderError,
  PdfRendererOptions,
  PdfResolvedPage,
  PdfResult,
  PdfTag,
} from "./types";
import { resolveTypesetting } from "./typesetting";
import { substitutedRun } from "./writer/content-stream";

function channelFor(palette: PdfPalette | undefined): PdfChannel {
  if (palette === undefined) return {};
  const channel: { -readonly [name in PdfInkName]?: Ink | undefined } = {};
  for (const name of pdfInkNames) channel[name] = palette.ink(name);
  return channel;
}

function refuse(code: number, face?: string): PdfRenderError {
  const point = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
  const set = face === undefined ? "the base-14 faces" : `\`${face}\``;
  return { kind: "encoding", message: `${point} is not in ${set} — embed a font that covers it` };
}

function unresolved(options: PdfRendererOptions): PdfRenderError | undefined {
  const { defaultFont, fonts } = options;
  if (defaultFont === undefined) return undefined;
  const missing = (["regular", "bold"] as const).filter((face) => !(fonts ?? []).some((font) => font.name === defaultFont[face]));
  if (missing.length === 0) return undefined;
  const named = missing.map((face) => `${face}: \`${defaultFont[face]}\``).join(", ");
  return { kind: "font", message: `defaultFont names a face \`fonts\` does not carry — ${named}` };
}

function ambiguousFont(fonts: PdfDocumentFonts = []): PdfRenderError | undefined {
  const names = fonts.map((font) => font.name);
  const twice = names.find((name, index) => names.indexOf(name) < index);
  if (twice === undefined) return undefined;
  return { kind: "font", message: `\`fonts\` carries two faces named \`${twice}\` — give each face a name of its own` };
}

// RFC 3986 §2 admits no control character in a URI, and a lone surrogate has no UTF-8 form to percent-encode.
// eslint-disable-next-line eslint/no-control-regex -- matching C0 controls and DEL is the point: they are what a URI action cannot carry
const UNENCODABLE_URI = /[\u0000-\u001f\u007f]|\p{Cs}/u;

function unlaidPage(target: number, pages: readonly PdfPage[], over: boolean): PdfRenderError | undefined {
  if (Number.isInteger(target) && target >= 0 && (over || target < pages.length)) return undefined;
  const last = pages.length - 1;
  return { kind: "link", message: `a page link target is a 0-based page index from 0 to ${last} — \`${target}\` names no page` };
}

function unreachable(pages: readonly PdfPage[], over: boolean): PdfRenderError | undefined {
  for (const [pageIndex, page] of pages.entries()) {
    for (const [linkIndex, link] of (page.links ?? []).entries()) {
      const named = `link ${linkIndex + 1} on page ${pageIndex + 1}`;
      if (!("uri" in link.target)) {
        const unlaid = unlaidPage(link.target.page, pages, over);
        if (unlaid !== undefined) return unlaid;
        continue;
      }
      const { uri } = link.target;
      if (UNENCODABLE_URI.test(uri)) {
        return { kind: "link", message: `${named} targets a URI holding a control character or lone surrogate — remove it from the target` };
      }
      const scheme = /^([A-Za-z][\w+.-]*):/.exec(uri)?.[1]?.toLowerCase();
      if (scheme !== undefined && LINK_SCHEMES.includes(scheme)) continue;
      return {
        kind: "link",
        message: `${named} targets a URI outside the ${LINK_SCHEMES.join(", ")} schemes — rewrite it to one of them or drop it`,
      };
    }
  }
  return undefined;
}

/** Every way a render's attachments fall short of an embedded file entry, said with its remedy. @internal */
export function attachmentFaults(attachments: readonly PdfAttachment[]): readonly string[] {
  return attachments.flatMap((attachment, index) => {
    const faults: string[] = [];
    const blank = attachment.name.trim() === "";
    const named = blank ? `attachment ${index + 1}` : `\`${attachment.name}\``;
    if (blank) faults.push(`${named} has no name — give it the file name a reader saves it under`);
    else if (attachments.findIndex((other) => other.name === attachment.name) < index) {
      faults.push(`${named} names a file another attachment already names — give each a unique name`);
    }
    if (attachment.mime.trim() === "") faults.push(`${named} has no MIME type — set mime, such as application/xml`);
    if (!ATTACHMENT_RELATIONSHIPS.has(attachment.relationship)) {
      const allowed = [...ATTACHMENT_RELATIONSHIPS].join(", ");
      faults.push(`${named} has relationship \`${String(attachment.relationship)}\` — set it to one of ${allowed}`);
    }
    if (!(attachment.modified instanceof Date) || Number.isNaN(attachment.modified.getTime())) {
      faults.push(`${named} has no valid modification date — set modified to the date the file was last changed`);
    }
    return faults;
  });
}

function unsettable(pages: readonly PdfPage[], fonts: PdfDocumentFonts | undefined): PdfRenderError | undefined {
  for (const [index, page] of pages.entries()) {
    for (const node of page.nodes) {
      if (node.kind !== "text" || node.embedded === undefined) continue;
      const face = fonts?.find((font) => font.name === node.embedded);
      if (face === undefined) {
        return {
          kind: "font",
          message: `a run is set in \`${node.embedded}\`, which \`fonts\` does not carry — pass that face in createPdfRenderer's fonts`,
        };
      }
      const written = node.placeholder === undefined ? node.run : node.run + substitutedRun(node, { index, count: pages.length });
      const missing = [...written].map((character) => character.codePointAt(0) ?? 0).find((code) => !face.glyphs.has(code));
      if (missing !== undefined) return refuse(missing, node.embedded);
    }
  }
  // Only page runs are held to WinAnsi: a text string outside it is written as UTF-16BE.
  const runs = pages.flatMap((page) =>
    page.nodes
      .filter((node) => node.kind === "text")
      .filter((node) => node.embedded === undefined)
      .map((node) => node.run),
  );
  for (const run of runs) {
    const code = uncovered(run);
    if (code !== undefined) return refuse(code);
  }
  return undefined;
}

function unspoken(lang: string | undefined): PdfRenderError | undefined {
  const code =
    lang === undefined ? undefined : [...lang].map((character) => character.codePointAt(0) ?? 0).find((point) => winAnsiByte(point) === undefined);
  if (code === undefined) return undefined;
  const point = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
  return { kind: "tagged", message: `lang carries ${point}, which a document language cannot hold — set a BCP 47 tag such as en-ZA` };
}

function unmarkable(letterhead: PdfLetterhead | undefined): PdfRenderError | undefined {
  const markWidth = letterhead?.markWidth;
  if (markWidth !== undefined && !(Number.isFinite(markWidth) && markWidth > 0)) {
    return { kind: "artwork", message: "the letterhead's markWidth must be a finite number above 0" };
  }
  if (letterhead?.mark === undefined) return undefined;
  const checked = checkArtwork(letterhead.mark, "the letterhead's mark");
  return checked.ok ? undefined : checked.error;
}

function undated(info: PdfInfo | undefined): PdfRenderError | undefined {
  for (const field of ["created", "modified"] as const) {
    const at = info?.[field];
    if (at !== undefined && !(at instanceof Date && Number.isFinite(at.getTime()))) {
      return { kind: "metadata", message: `info.${field} is not a valid date — pass a Date that holds a time, or leave it unset` };
    }
  }
  return undefined;
}

function overflowing(height: number, room: number): PdfRenderError {
  return {
    kind: "overflow",
    message: `an element that cannot break is ${Math.round(height)} pt tall, and a page holds ${Math.round(room)} pt — make it shorter or split it into several`,
  };
}

function nonFiniteField(value: unknown, path: string): string | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? undefined : `${path} is ${value}`;
  if (value === null || typeof value !== "object") return undefined;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  for (const [key, item] of Object.entries(value)) {
    const found = nonFiniteField(item, `${path}.${key}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

function unmeasurable(field: string | undefined): PdfRenderError | undefined {
  if (field === undefined) return undefined;
  return { kind: "geometry", message: `${field}, not a finite number — pass finite widths, offsets and sizes in the document's props` };
}

function unlaidGeometry(pages: readonly PdfPage[]): PdfRenderError | undefined {
  for (const [index, page] of pages.entries()) {
    const field =
      nonFiniteField(page.nodes, `page ${index + 1}'s nodes`) ??
      nonFiniteField(
        (page.links ?? []).map(({ owner: _owner, target: _target, ...rect }) => rect),
        `page ${index + 1}'s links`,
      );
    if (field !== undefined) return unmeasurable(field);
  }
  return undefined;
}

function unrampable(pages: readonly PdfPage[]): PdfRenderError | undefined {
  for (const [index, page] of pages.entries()) {
    for (const node of page.nodes) {
      if (node.kind !== "path" || node.shading === undefined) continue;
      const at = node.shading.stops.map((stop) => stop.at).toSorted((one, other) => one - other);
      if (at.every((point, stop) => point >= 0 && point <= 1 && point !== at[stop - 1])) continue;
      return {
        kind: "geometry",
        message: `a gradient on page ${index + 1} has stops at ${at.join(", ")} — place each stop at its own point from 0 to 1`,
      };
    }
  }
  return undefined;
}

function unwrittenImage(pages: readonly PdfPage[]): PdfRenderError | undefined {
  for (const image of collectPdfImages(pages)) {
    const field = unwrittenImageField(image);
    if (field !== undefined) {
      return { kind: "image", message: `an image's ${field} is not one createPdfImage writes — build every PdfImage through createPdfImage` };
    }
  }
  return undefined;
}

function undrawable(doc: PdfDocument): PdfRenderError | undefined {
  const elements = [doc.header, doc.content, doc.footer].flatMap((content) => convertToPdfElements(content));
  for (const block of walkPdfBlocks(elements)) if (block.refusal !== undefined) return block.refusal;
  return undefined;
}

function furnitureLink(doc: PdfDocument, tagged: boolean): PdfRenderError | undefined {
  if (!tagged) return undefined;
  const furniture = [doc.header, doc.footer].flatMap((content) => convertToPdfElements(content));
  for (const block of walkPdfBlocks(furniture)) {
    if (block.audit?.link !== true) continue;
    return {
      kind: "link",
      message: "a Link in the header or footer of a tagged document has no structure element — move it into content, or set tagged: false",
    };
  }
  return undefined;
}

function mismatchedFace(doc: PdfDocument, fonts: PdfDocumentFonts = []): PdfRenderError | undefined {
  const held = new Map(fonts.map((font) => [font.name, font.sfnt]));
  // A copy of a face is compared once per name, not once per Text: a face is hundreds of kilobytes.
  const matched = new Map<Uint8Array, string>();
  const elements = [doc.header, doc.content, doc.footer].flatMap((content) => convertToPdfElements(content));
  for (const block of walkPdfBlocks(elements)) {
    for (const face of block.audit?.faces ?? []) {
      const sfnt = held.get(face.name);
      if (sfnt === undefined || matched.get(face.sfnt) === face.name) continue;
      if (sameBytes(sfnt, face.sfnt)) {
        matched.set(face.sfnt, face.name);
        continue;
      }
      return {
        kind: "font",
        message: `a Text is set in a face named \`${face.name}\`, and \`fonts\` holds another face under that name — pass the same face to both, or rename one`,
      };
    }
  }
  return undefined;
}

function sameBytes(one: Uint8Array, other: Uint8Array): boolean {
  return one === other || (one.length === other.length && one.every((byte, at) => byte === other[at]));
}

function isAnnounced(node: PdfNode): boolean {
  return node.kind === "text" ? node.run.trim() !== "" : node.kind !== "ink" && node.decoration !== true;
}

function unlinkedTag(node: PdfNode): PdfTag {
  if (node.kind === "text") return "value";
  // A list's marks have an alternate text, and any other bare drawing is decoration.
  return node.alt === undefined ? "rule" : "mark";
}

function settledPage(page: PdfPage): PdfPage {
  const links = page.links ?? [];
  if (links.length === 0) return page;
  const answering = new Set<PdfNode>();
  const named = new Set<number>();
  for (const run of markedRuns(page)) {
    if (run.type !== "Link" || run.link === undefined || (links[run.link]?.height ?? 0) <= 0) continue;
    const nodes = page.nodes.slice(run.from, run.to + 1);
    if (!nodes.some(isAnnounced)) continue;
    named.add(run.link);
    for (const node of nodes) answering.add(node);
  }
  const kept = [...links.keys()].filter((at) => named.has(at));
  const renumbered = new Map(kept.map((at, index) => [at, index]));
  const nodes = page.nodes.map((node): PdfNode => {
    if (node.link === undefined) return node;
    const { link, ...rest } = node;
    const at = answering.has(node) ? renumbered.get(link) : undefined;
    return at === undefined ? { ...rest, tag: unlinkedTag(node) } : { ...rest, link: at };
  });
  return { ...page, nodes, links: links.filter((_link, at) => named.has(at)) };
}

function settleLinks(pages: readonly PdfPage[]): PdfResult<PdfPage[]> {
  const settled = pages.map(settledPage);
  const linksOf = (of: readonly PdfPage[]): PdfLink[] => of.flatMap((page) => page.links ?? []);
  const kept = new Set(linksOf(settled).map((link) => link.owner));
  const bare = linksOf(pages).find((link) => !kept.has(link.owner));
  if (bare === undefined) return ok(settled);
  const to = "uri" in bare.target ? bare.target.uri : `page ${bare.target.page}`;
  return err({
    kind: "link",
    message: `the Link to \`${to}\` wraps nothing a tagged document can mark as a link — wrap text or a drawing outside any list or inner Link, or set tagged: false`,
  });
}

function uncountable(maxPages: number): PdfRenderError | undefined {
  if (maxPages >= 1) return undefined;
  return { kind: "max-pages", message: `maxPages is ${maxPages} — pass a page count of 1 or more, or leave it unset` };
}

function roomless(paper: PdfResolvedPage): PdfRenderError | undefined {
  const box = computePdfContentBox(paper);
  const height = box.bottom - box.top;
  if (box.width >= 0 && height >= 0) return undefined;
  return {
    kind: "overflow",
    message: `the page's margins leave a ${Math.round(box.width)} × ${Math.round(height)} pt content box — make each pair of opposite margins narrower than the page`,
  };
}

function overCeiling(maxPages: number): PdfRenderError {
  return {
    kind: "max-pages",
    message: `document runs past the ${maxPages}-page ceiling — pagination stopped there rather than laying out the rest`,
  };
}

/** A document and a set of options as the pages they lay out to, or the first refusal they meet. @internal */
export function preparePdfRender(doc: PdfDocument, options: PdfRendererOptions): PdfResult<PdfPrepared> {
  const maxPages = options.maxPages ?? DEFAULT_PDF_MAX_PAGES;
  const refused = uncountable(maxPages) ?? ambiguousFont(options.fonts) ?? unresolved(options);
  if (refused !== undefined) return err(refused);
  const fault = attachmentFaults(options.attachments ?? [])[0];
  if (fault !== undefined) return err({ kind: "attachment", message: fault });
  const unlabeled = unspoken(options.lang);
  if (unlabeled !== undefined) return err(unlabeled);
  const unmarked = unmarkable(doc.letterhead);
  if (unmarked !== undefined) return err(unmarked);
  const misdated = undated(options.info);
  if (misdated !== undefined) return err(misdated);
  const tagged = pdfTaggingOn(options);
  const refusedElement = undrawable(doc) ?? furnitureLink(doc, tagged) ?? mismatchedFace(doc, options.fonts);
  if (refusedElement !== undefined) return err(refusedElement);
  const paper = resolvePdfPage(options.page);
  const unmeasured = unmeasurable(nonFiniteField(paper, "the page"));
  if (unmeasured !== undefined) return err(unmeasured);
  const cramped = roomless(paper);
  if (cramped !== undefined) return err(cramped);
  const {
    pages: laid,
    over,
    overflow,
  } = paginateWithin(
    doc,
    channelFor(options.palette),
    paper,
    { orphans: options.orphans ?? DEFAULT_ORPHANS, widows: options.widows ?? DEFAULT_WIDOWS },
    resolveTypesetting(options.fonts, options.defaultFont),
    maxPages,
    tagged,
  );
  const misplaced = unlaidGeometry(laid);
  if (misplaced !== undefined) return err(misplaced);
  if (overflow !== undefined) return err(overflowing(overflow.height, overflow.room));
  const unramped = unrampable(laid);
  if (unramped !== undefined) return err(unramped);
  const misdrawn = unwrittenImage(laid);
  if (misdrawn !== undefined) return err(misdrawn);
  const unreached = unreachable(laid, over);
  if (unreached !== undefined) return err(unreached);
  // Past the ceiling a Link's words may be on a page never laid out, and the render is refused for the ceiling anyway.
  const linked = tagged && !over ? settleLinks(laid) : ok(laid);
  if (!linked.ok) return linked;
  const pages = linked.data;
  const unset = unsettable(pages, options.fonts);
  if (unset !== undefined) return err(unset);
  const broken = options.archival === undefined ? [] : conformanceViolations(pages, options, options.archival);
  const first = broken[0];
  if (first !== undefined) return err({ kind: "pdfa", message: first.message });
  if (over) return err(overCeiling(maxPages));
  return ok({ pages, paper });
}
