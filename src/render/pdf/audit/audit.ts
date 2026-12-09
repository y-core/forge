import { conformanceViolations } from "../conformance";
import { DEFAULT_ORPHANS, DEFAULT_PDF_LANG, DEFAULT_PDF_MAX_PAGES, DEFAULT_WIDOWS, pdfTaggingOn } from "../limits";
import { pdfWritableInfo } from "../metadata";
import { resolvePdfPage } from "../page";
import { paginateWithin } from "../paginate";
import { attachmentFaults } from "../prepare";
import { convertToPdfElements, openPdfElement } from "../tree";
import type { PdfBlock, PdfDocument, PdfElement, PdfRendererOptions } from "../types";
import { resolveTypesetting } from "../typesetting";
import type { PdfAuditFinding } from "./types";

// RFC 5646 §2.1's langtag and privateuse, case-blind as §2.1.1 says; no language subtag of 4 to 8 letters is registered.
const LANGUAGE =
  /^(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?(?:-(?:[a-z\d]{5,8}|\d[a-z\d]{3}))*(?:-[a-wyz\d](?:-[a-z\d]{2,8})+)*(?:-x(?:-[a-z\d]{1,8})+)?|x(?:-[a-z\d]{1,8})+)$/i;

/** Every way a render's options and front matter fall short of a conformant document. @public */
export function auditPdf(document: PdfDocument, options: PdfRendererOptions = {}): readonly PdfAuditFinding[] {
  const findings: PdfAuditFinding[] = [];
  const title = pdfWritableInfo(options.info ?? {}).title;

  if (!pdfTaggingOn(options)) {
    findings.push({
      rule: "tagged",
      message: "the document carries no structure tree, so a screen reader has only the drawing order to read; set tagged: true",
    });
  }
  if (pdfTaggingOn(options) && options.lang === undefined) {
    findings.push({
      rule: "lang-default",
      message: `lang is unset, so the document will declare ${DEFAULT_PDF_LANG}; name its language as a BCP 47 tag, or set lang to ${DEFAULT_PDF_LANG} to mean it`,
    });
  } else if (options.lang !== undefined && options.lang.trim() === "") {
    findings.push({ rule: "lang", message: "lang is blank; name the document's language as a BCP 47 tag or leave it unset for the default" });
  } else if (options.lang !== undefined && !LANGUAGE.test(options.lang)) {
    findings.push({
      rule: "lang",
      message: `lang is ${options.lang}, which is not a BCP 47 tag; write it as a language and optional region, such as en-ZA`,
    });
  }
  if (options.metadata !== "standard") {
    findings.push({
      rule: "metadata",
      message: 'metadata is not "standard", so the file carries neither an information dictionary nor an XMP packet; set metadata to "standard"',
    });
  } else if (title === undefined || title.trim() === "") {
    findings.push({ rule: "title", message: "info.title is empty, so a viewer asked to show the title has none to show" });
  } else if (title !== document.title) {
    findings.push({ rule: "title", message: `info.title is ${title} but the document is titled ${document.title}; a checker reads both` });
  }
  if (document.letterhead?.mark !== undefined && document.letterhead.mark.alt === undefined) {
    findings.push({ rule: "alt", message: "the letterhead's mark carries no alt, so it is drawn as decoration rather than announced" });
  }
  if (pdfTaggingOn(options) && (options.fonts ?? []).length === 0) {
    findings.push({ rule: "fonts", message: "a tagged document set in the base-14 faces relies on a font the file does not carry; embed one" });
  }
  const hollow = (options.fonts ?? []).filter((face) => face.sfnt.length === 0).map((face) => face.name);
  if (pdfTaggingOn(options) && hollow.length > 0) {
    findings.push({
      rule: "embedded-face",
      message: `the face ${hollow.join(", ")} carries no sfnt bytes, so nothing is embedded; load the face's file into sfnt`,
    });
  }
  findings.push(...attachmentFaults(options.attachments ?? []).map((message) => ({ rule: "attachment" as const, message })));
  findings.push(...structuralFindings(document, options));
  findings.push(...archivalFindings(document, options));
  return findings;
}

function archivalFindings(document: PdfDocument, options: PdfRendererOptions): PdfAuditFinding[] {
  if (options.archival === undefined) return [];
  const { pages } = paginateWithin(
    document,
    {},
    resolvePdfPage(options.page),
    { orphans: options.orphans ?? DEFAULT_ORPHANS, widows: options.widows ?? DEFAULT_WIDOWS },
    resolveTypesetting(options.fonts, options.defaultFont),
    options.maxPages ?? DEFAULT_PDF_MAX_PAGES,
  );
  return conformanceViolations(pages, options, options.archival).map((broken) => ({ rule: broken.rule, message: broken.message }));
}

function* walk(of: readonly PdfElement[]): Generator<PdfBlock> {
  for (const element of of) {
    const block = openPdfElement(element);
    yield block;
    yield* walk(block.children ?? []);
  }
}

function structuralFindings(document: PdfDocument, options: PdfRendererOptions): PdfAuditFinding[] {
  if (!pdfTaggingOn(options)) return [];
  const findings: PdfAuditFinding[] = [];
  const elements = [...walk(convertToPdfElements(document.content))];

  if (elements.some((element) => element.audit?.table?.header === false)) {
    findings.push({
      rule: "table-header",
      message: "a Table has no header row, so a reader cannot be told which column a cell is in; give it a header",
    });
  }
  if (elements.some((element) => element.audit?.drawing?.alt === false)) {
    findings.push({
      rule: "alt",
      message: "a drawing in the reading order carries no alt, so it is announced as nothing; describe it or leave it decoration",
    });
  }
  return findings;
}
