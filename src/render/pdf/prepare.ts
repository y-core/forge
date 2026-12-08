import { err, ok } from "../../result/result";
import { checkArtwork } from "./artwork";
import { conformanceViolations } from "./conformance";
import { ATTACHMENT_RELATIONSHIPS, DEFAULT_ORPHANS, DEFAULT_PDF_MAX_PAGES, DEFAULT_WIDOWS, LINK_SCHEMES } from "./limits";
import { resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { PDF_INK_NAMES } from "./palette";
import { uncovered, winAnsiByte } from "./text";
import type {
  Ink,
  PdfAttachment,
  PdfChannel,
  PdfDocument,
  PdfDocumentFonts,
  PdfInkName,
  PdfLetterhead,
  PdfPage,
  PdfPalette,
  PdfPrepared,
  PdfRenderError,
  PdfRendererOptions,
  PdfResult,
} from "./types";
import { resolveTypesetting } from "./typesetting";
import { substitutedRun } from "./writer/content-stream";

function channelFor(palette: PdfPalette | undefined): PdfChannel {
  if (palette === undefined) return {};
  const channel: { -readonly [name in PdfInkName]?: Ink | undefined } = {};
  for (const name of PDF_INK_NAMES) channel[name] = palette.ink(name);
  return channel;
}

// Every run is checked before a byte is written, so a character the face setting it cannot carry is
// named rather than printed as something else — a substitution the file gives a reader no sign of.
function refuse(code: number, face?: string): PdfRenderError {
  const point = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
  const set = face === undefined ? "the base-14 faces" : `\`${face}\``;
  return { kind: "encoding", message: `${point} is not in ${set} — embed a font that covers it` };
}

// A default naming a face the document does not carry writes a resource name no dictionary holds,
// and the writer's lookup and its resource name then disagree.
function unresolved(options: PdfRendererOptions): PdfRenderError | undefined {
  const { defaultFont, fonts } = options;
  if (defaultFont === undefined) return undefined;
  const missing = (["regular", "bold"] as const).filter((face) => !(fonts ?? []).some((font) => font.name === defaultFont[face]));
  if (missing.length === 0) return undefined;
  const named = missing.map((face) => `${face}: \`${defaultFont[face]}\``).join(", ");
  return { kind: "font", message: `defaultFont names a face \`fonts\` does not carry — ${named}` };
}

// A URI may not hold a control character (RFC 3986 §2), and a lone surrogate has no UTF-8 form for
// the writer to percent-encode — either can only be a corrupted address.
// oxlint-disable-next-line eslint/no-control-regex -- matching C0 controls and DEL is the point: they are what a URI action cannot carry
const UNENCODABLE_URI = /[\u0000-\u001f\u007f]|\p{Cs}/u;

function unlaidPage(target: number, pages: readonly PdfPage[], over: boolean): PdfRenderError | undefined {
  if (Number.isInteger(target) && target >= 0 && (over || target < pages.length)) return undefined;
  const last = pages.length - 1;
  return { kind: "link", message: `a page link target is a 0-based page index from 0 to ${last} — \`${target}\` names no page` };
}

// A PDF annotation opens what a reader hands the operating system, and no same-origin fetch turns a
// refusal here into a silent wrong request — so the scheme is judged rather than passed through.
function unreachable(pages: readonly PdfPage[], over: boolean): PdfRenderError | undefined {
  for (const page of pages) {
    for (const link of page.links ?? []) {
      if (!("uri" in link.target)) {
        const unlaid = unlaidPage(link.target.page, pages, over);
        if (unlaid !== undefined) return unlaid;
        continue;
      }
      const { uri } = link.target;
      if (UNENCODABLE_URI.test(uri)) {
        return { kind: "link", message: `a link target must hold no control character or lone surrogate — \`${JSON.stringify(uri)}\` does` };
      }
      const scheme = /^([A-Za-z][\w+.-]*):/.exec(uri)?.[1]?.toLowerCase();
      if (scheme !== undefined && LINK_SCHEMES.includes(scheme)) continue;
      return { kind: "link", message: `a link target must be one of ${LINK_SCHEMES.join(", ")} — \`${uri}\` is not` };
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
      const written = node.placeholder === undefined ? node.run : node.run + substitutedRun(node, { index, count: pages.length });
      const missing = [...written].map((character) => character.codePointAt(0) ?? 0).find((code) => face?.glyphs.has(code) !== true);
      if (missing !== undefined) return refuse(missing, node.embedded);
    }
  }
  // Only page runs are held to WinAnsi: a text string outside it is written as UTF-16BE, so a title
  // carrying a character the base-14 faces cannot set is still a title the file can hold.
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

// `/Lang` is a literal string, and a BCP 47 tag is ASCII, so a code point WinAnsi cannot carry names
// no language a reader could select.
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

function overCeiling(maxPages: number): PdfRenderError {
  return {
    kind: "max-pages",
    message: `document runs past the ${maxPages}-page ceiling — pagination stopped there rather than laying out the rest`,
  };
}

// Every refusal a render answers with lives here and nowhere else, so the caller that writes bytes
// and the caller that describes the layout cannot come to disagree about which documents are legal.
/** A document and a set of options as the pages they lay out to, or the first refusal they meet. @internal */
export function preparePdfRender(doc: PdfDocument, options: PdfRendererOptions): PdfResult<PdfPrepared> {
  const refused = unresolved(options);
  if (refused !== undefined) return err(refused);
  const fault = attachmentFaults(options.attachments ?? [])[0];
  if (fault !== undefined) return err({ kind: "attachment", message: fault });
  const unlabelled = unspoken(options.lang);
  if (unlabelled !== undefined) return err(unlabelled);
  const unmarked = unmarkable(doc.letterhead);
  if (unmarked !== undefined) return err(unmarked);
  const paper = resolvePdfPage(options.page);
  const maxPages = options.maxPages ?? DEFAULT_PDF_MAX_PAGES;
  const { pages, over } = paginateWithin(
    doc,
    channelFor(options.palette),
    paper,
    { orphans: options.orphans ?? DEFAULT_ORPHANS, widows: options.widows ?? DEFAULT_WIDOWS },
    resolveTypesetting(options.fonts, options.defaultFont),
    maxPages,
  );
  const unreached = unreachable(pages, over);
  if (unreached !== undefined) return err(unreached);
  const unset = unsettable(pages, options.fonts);
  if (unset !== undefined) return err(unset);
  // Read from the table `auditPdf` reports the same prohibitions out of, so the two cannot come to
  // disagree about which documents may declare a level.
  const broken = options.archival === undefined ? [] : conformanceViolations(pages, options, options.archival);
  const first = broken[0];
  if (first !== undefined) return err({ kind: "pdfa", message: first.message });
  if (over) return err(overCeiling(maxPages));
  return ok({ pages, paper });
}
