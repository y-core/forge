import { err, ok } from "../../result/result";
import type { Ink, PdfInkName, PdfPalette, PdfResult } from "./types";

const HEX = /^#([\da-f]{6})([\da-f]{2})?$/i;
const OPAQUE = 0xff;

function parse(name: string, notation: string): PdfResult<Ink> {
  const found = HEX.exec(notation);
  if (found === null) {
    return err({ kind: "color-notation", message: `${name}: expected #rrggbb or #rrggbbaa, got ${notation}` });
  }
  const digits = found[1] ?? "";
  const byte = (at: number): number => Number.parseInt(digits.slice(at, at + 2), 16) / 255;
  const alpha = found[2] === undefined ? OPAQUE : Number.parseInt(found[2], 16);
  if (alpha === OPAQUE) return ok([byte(0), byte(2), byte(4)]);
  return ok([byte(0), byte(2), byte(4), alpha / 255]);
}

const READ: Record<PdfInkName, true> = { heading: true, rule: true, letterhead: true, intro: true };

/** Every ink name a palette may carry, in the order a refusal lists them. @public */
export const pdfInkNames: readonly PdfInkName[] = Object.keys(READ) as PdfInkName[];

// A `Set`, not `in`: `in` walks the prototype chain, so a JSON key named `toString` would pass as an ink.
const PAINTED: ReadonlySet<string> = new Set(pdfInkNames);

/** Builds a document's color scheme from `#rrggbb` or `#rrggbbaa` notations, refusing every other one. @public */
export function createPdfPalette(colors: Readonly<Partial<Record<PdfInkName, string>>>): PdfResult<PdfPalette> {
  const unread = Object.keys(colors).filter((name) => !PAINTED.has(name));
  if (unread.length > 0) {
    return err({
      kind: "color-name",
      message: `createPdfPalette: ${unread.join(", ")} name no ink the engine paints with — expected ${pdfInkNames.join(", ")}`,
    });
  }
  const inks = new Map<string, Ink>();
  for (const [name, notation] of Object.entries(colors) as [PdfInkName, string][]) {
    const parsed = parse(name, notation);
    if (!parsed.ok) return parsed;
    inks.set(name, parsed.data);
  }
  return ok({ ink: (name) => inks.get(name) });
}
