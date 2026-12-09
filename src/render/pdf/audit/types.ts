import type { PdfConformanceRule } from "../types";

/** What a finding is about. @public */
export type PdfAuditRule =
  | "tagged"
  | "lang"
  | "lang-default"
  | "metadata"
  | "title"
  | "alt"
  | "fonts"
  | "table-header"
  | "embedded-face"
  | PdfConformanceRule;

/** One thing standing between a document and the conformance it is aiming at. @public */
export interface PdfAuditFinding {
  rule: PdfAuditRule;
  /** What is wrong, and what setting it right means. */
  message: string;
}
