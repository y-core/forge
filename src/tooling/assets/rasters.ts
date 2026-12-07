import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { joinWithinBase } from "./paths";
import { rasterizer } from "./peers";
import type { RasterEntry } from "./types";

/** Rasterizes each configured SVG to PNG under `publicDir`, deriving the unset dimension from the source ratio. @public */
export async function buildRasters(rasters: RasterEntry[], publicDir: string): Promise<void> {
  if (rasters.length === 0) return;
  const sharp = await rasterizer("rasters");
  for (const entry of rasters) {
    const dest = joinWithinBase(publicDir, entry.to);
    mkdirSync(dirname(dest), { recursive: true });
    const resize = {
      ...(entry.width !== undefined ? { width: entry.width } : {}),
      ...(entry.height !== undefined ? { height: entry.height } : {}),
    };
    await sharp(readFileSync(entry.from), { density: 300 }).resize(resize).png().toFile(dest);
    console.log(`✓ raster: ${entry.to}`);
  }
}
