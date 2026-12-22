/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import { encodeQr } from "../../render/qr/encode";
import { QR_QUIET_ZONE } from "../../render/qr/tables";
import type { QrMatrix } from "../../render/qr/types";
import type { QrCodeProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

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
      commands.push(`M${start + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h${x - start}v1h-${x - start}z`);
    }
  });
  return commands.join("");
}

/** A QR Code drawn on the server as one SVG path, dark on a light plate in either theme, with its quiet zone. @public */
export const QrCode: FC<QrCodeProps> = ({ value, label, ecc = "M", fallback, class: cls, "data-slot": inherited, ...rest }) => {
  const encoded = encodeQr(value, { ecc });
  if (!encoded.ok) {
    if (fallback !== undefined) return <>{fallback}</>;
    throw new RangeError(`<QrCode> value is ${encoded.error.bytes} UTF-8 bytes; level ${ecc} holds at most ${encoded.error.maxBytes}.`);
  }
  const side = encoded.data.size + QR_QUIET_ZONE * 2;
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
