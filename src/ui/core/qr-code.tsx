/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import { encodeQr } from "../../render/qr/encode";
import type { QrMatrix } from "../../render/qr/types";
import type { QrCodeProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

// ISO/IEC 18004:2015 §6.3.8: four light modules on every side.
const QUIET_ZONE = 4;

function formatModulePath(matrix: QrMatrix): string {
  const commands: string[] = [];
  matrix.modules.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      commands.push(`M${start + QUIET_ZONE} ${y + QUIET_ZONE}h${x - start}v1h-${x - start}z`);
    }
  });
  return commands.join("");
}

/** A QR Code drawn on the server as one SVG path, dark on a light plate in either theme, with its quiet zone. @public */
export const QrCode: FC<QrCodeProps> = ({ value, label, ecc = "M", class: cls, "data-slot": inherited, ...rest }) => {
  const encoded = encodeQr(value, { ecc });
  // An oversize value is the caller's own constant, so it is a programming error (ERROR_HANDLING.md §5a).
  if (!encoded.ok) {
    throw new RangeError(`<QrCode> value is ${encoded.error.bytes} UTF-8 bytes; level ${ecc} holds at most ${encoded.error.maxBytes}.`);
  }
  const side = encoded.data.size + QUIET_ZONE * 2;
  return (
    <svg
      data-slot={slotToken("qr-code", inherited)}
      role='img'
      aria-label={label}
      viewBox={`0 0 ${side} ${side}`}
      class={cn("block size-48 bg-background text-foreground scheme-light [shape-rendering:crispEdges]", cls)}
      {...rest}>
      <path fill='currentColor' d={formatModulePath(encoded.data)} />
    </svg>
  );
};
