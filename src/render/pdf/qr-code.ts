import { encodeQr } from "../qr/encode";
import { QR_QUIET_ZONE } from "../qr/tables";
import type { QrMatrix } from "../qr/types";
import { Path } from "./graphics";
import { createPdfPen } from "./path";
import type { Ink, PdfElement, PdfPathCommand, QrCodeProps } from "./types";

const DARK: Ink = [0, 0, 0];

function moduleCommands(matrix: QrMatrix, module: number): readonly PdfPathCommand[] {
  const pen = createPdfPen();
  matrix.modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) pen.rect((x + QR_QUIET_ZONE) * module, (y + QR_QUIET_ZONE) * module, module, module);
    });
  });
  return pen.commands();
}

/** Draws a QR Code symbol with its quiet zone as one filled path, announced by its alt. @public */
export function QrCode(props: QrCodeProps): PdfElement {
  const ecc = props.ecc ?? "M";
  const encoded = encodeQr(props.value, { ecc });
  if (!encoded.ok) {
    throw new RangeError(`QrCode: value is ${encoded.error.bytes} UTF-8 bytes; level ${ecc} holds at most ${encoded.error.maxBytes}`);
  }
  const span = encoded.data.size + QR_QUIET_ZONE * 2;
  const [prop, dimension] = props.size !== undefined ? ["size", props.size] : ["moduleSize", props.moduleSize];
  if (!(Number.isFinite(dimension) && dimension > 0)) throw new RangeError(`QrCode: ${prop} is ${dimension}; give a finite number above 0`);
  const module = prop === "size" ? dimension / span : dimension;
  return Path({ commands: moduleCommands(encoded.data, module), height: span * module, alt: props.alt, fill: DARK });
}
