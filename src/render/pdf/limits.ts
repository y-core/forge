import type { PdfAttachmentRelationship, PdfRendererOptions } from "./types";

/** The page ceiling a render is held to when the caller names none. */
export const DEFAULT_PDF_MAX_PAGES = 64;

/** The most pixels a PNG may declare before it is refused unread. */
export const MAX_PDF_IMAGE_PIXELS = 4_000_000;

/** The most bytes the rows of a PNG with an alpha channel may inflate to before it is refused unread. */
export const MAX_PDF_IMAGE_BYTES = 16 * 1024 * 1024;

// Frozen because `const` seals the binding, not the array, and anything sharing the isolate could push to this published guard.
/** The URI schemes a link annotation may target; every other one is refused by name. */
export const LINK_SCHEMES: readonly string[] = Object.freeze(["http", "https", "mailto"]);

/** The `/AFRelationship` names PDF/A-3 defines; an attachment naming any other is refused. @internal */
export const ATTACHMENT_RELATIONSHIPS: ReadonlySet<string> = new Set<PdfAttachmentRelationship>([
  "Source",
  "Data",
  "Alternative",
  "Supplement",
  "Unspecified",
]);

/** The fewest lines a paragraph leaves at the foot of a page before it is moved whole. */
export const DEFAULT_ORPHANS = 2;

/** The fewest lines a paragraph carries onto the next page. */
export const DEFAULT_WIDOWS = 2;

/** The language a tagged document declares when the caller names none. */
export const DEFAULT_PDF_LANG = "en";

/** Whether a render writes a structure tree: on wherever the caller supplies faces to embed. @internal */
export function pdfTaggingOn(options: PdfRendererOptions): boolean {
  return options.tagged ?? (options.fonts ?? []).length > 0;
}
