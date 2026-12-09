import { err, ok } from "../../result/result";
import { DEFAULT_PDF_LANG, pdfTaggingOn } from "./limits";
import { fileIdentifier, infoDictionary, pdfWritableInfo } from "./metadata";
import { preparePdfRender } from "./prepare";
import type { PdfPage, PdfRenderer, PdfRendererOptions, PdfResolvedPage } from "./types";
import { composePdf } from "./writer/content-stream";
import { deflate } from "./writer/deflate";
import type { PdfFileMetadata } from "./writer/types";
import { writePdf } from "./writer/writer";
import { xmpPacket } from "./xmp";

async function assemble(pages: readonly PdfPage[], paper: PdfResolvedPage, options: PdfRendererOptions): Promise<Uint8Array<ArrayBuffer>> {
  const tagging = pdfTaggingOn(options) ? { lang: options.lang ?? DEFAULT_PDF_LANG } : undefined;
  const composed = composePdf(pages, paper, options.fonts, tagging, options.archival, options.attachments);
  const standard = options.metadata === "standard";
  const info = pdfWritableInfo(options.info ?? {});
  const dictionary = infoDictionary(info);
  const filtered = options.compress === false ? undefined : await Promise.all(composed.streams.map(deflate));
  if (!standard) return await writePdf(composed, filtered);
  const unidentified: PdfFileMetadata = { info: dictionary, xmp: xmpPacket(info, tagging !== undefined, options.archival) };
  const id = await fileIdentifier(await writePdf(composed, undefined, unidentified));
  return await writePdf(composed, filtered, { ...unidentified, id });
}

/** Builds a renderer that draws every document it is given on the same options and palette. @public */
export function createPdfRenderer(options: PdfRendererOptions = {}): PdfRenderer {
  return {
    async render(doc) {
      const prepared = preparePdfRender(doc, options);
      if (!prepared.ok) return err(prepared.error);
      return ok(await assemble(prepared.data.pages, prepared.data.paper, options));
    },
  };
}
