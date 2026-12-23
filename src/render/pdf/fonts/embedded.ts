import { err, ok } from "../../../result/result";
import type { PdfEmbeddedFont, PdfResult } from "../types";
import { checkPdfFontPack, readPdfFontMetrics } from "./pack";
import type { PdfFontPackData } from "./types";

/** A parsed pack as the faces a document embeds, or a refusal naming the malformed field or the name two faces share; call it once per load, at module scope. @public */
export function readPdfEmbeddedFonts(
  data: unknown,
  sfnt: (path: string) => Uint8Array,
  name: (face: PdfFontPackData["faces"][number]) => string,
): PdfResult<readonly PdfEmbeddedFont[]> {
  const checked = checkPdfFontPack(data);
  if (!checked.ok) return checked;
  const { faces } = checked.data;
  const names = faces.map(name);
  const twice = names.find((one, index) => names.indexOf(one) < index);
  if (twice !== undefined) {
    return err({ kind: "font", message: `two faces of the pack are named \`${twice}\` — return a different name for each face` });
  }
  return ok(
    faces.map((face, index) => {
      const metrics = readPdfFontMetrics(face.metrics);
      return { name: names[index] ?? "", postScriptName: face.postScriptName, sfnt: sfnt(face.sfnt), glyphs: metrics.glyphs, metrics };
    }),
  );
}
