import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { svgToMark } from "../../render/pdf/build/mark";
import { safeJoin } from "./paths";
import type { MarkBuild } from "./types";

/** Converts each configured SVG into the artifact a renderer draws, under the asset root. @public */
export function buildMarks(marks: readonly MarkBuild[], root: string, publicDir: string): void {
  for (const mark of marks) {
    const data = svgToMark(readFileSync(safeJoin(root, mark.from), "utf-8"));
    const to = safeJoin(publicDir, mark.to);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, `${JSON.stringify(data, null, 2)}\n`);
  }
}
