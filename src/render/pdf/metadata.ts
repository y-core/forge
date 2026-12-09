import { sha256 } from "../../crypto/primitives/digest";
import { pdfTextString } from "./text";
import type { PdfInfo } from "./types";

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** A date as PDF's own `D:YYYYMMDDHHmmSSZ` literal, in UTC. @internal */
export function pdfDate(at: Date): string {
  const parts = [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()];
  return `D:${parts.map((part, index) => (index === 0 ? String(part).padStart(4, "0") : twoDigits(part))).join("")}Z`;
}

// XML 1.0's `Char` production excludes these, and no entity can write one, so they are stripped rather than escaped.
const NOT_XML_CHAR = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

/** The one `info` both metadata blocks are written from, holding only what XML can carry. @internal */
export function pdfWritableInfo(info: PdfInfo): PdfInfo {
  const carried = (value: string | undefined): string | undefined => value?.replace(NOT_XML_CHAR, "");
  return {
    ...info,
    title: carried(info.title),
    author: carried(info.author),
    subject: carried(info.subject),
    keywords: carried(info.keywords),
    creator: carried(info.creator),
    producer: carried(info.producer),
  };
}

/** The document information dictionary, or nothing where the document carries no metadata. @internal */
export function infoDictionary(info: PdfInfo | undefined): string | undefined {
  if (info === undefined) return undefined;
  const created = info.created ?? info.modified;
  const modified = info.modified ?? info.created;
  const entries: [string, string | undefined][] = [
    ["Title", info.title],
    ["Author", info.author],
    ["Subject", info.subject],
    ["Keywords", info.keywords],
    ["Creator", info.creator],
    ["Producer", info.producer],
    ["CreationDate", created === undefined ? undefined : pdfDate(created)],
    ["ModDate", modified === undefined ? undefined : pdfDate(modified)],
  ];
  const written = entries.filter((entry): entry is [string, string] => entry[1] !== undefined);
  if (written.length === 0) return undefined;
  return `<< ${written.map(([key, value]) => `/${key} ${pdfTextString(value)}`).join(" ")} >>`;
}

const ID_BYTES = 16;

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The file identifier, derived from the content. @internal */
export async function fileIdentifier(material: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await sha256(material);
  // The second half of `/ID` differs only after an incremental update, which this writer never writes.
  const half = `<${hex(digest.slice(0, ID_BYTES))}>`;
  return `[${half} ${half}]`;
}
