import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { convertSvgToMark } from "../../render/pdf/build/mark";
import { joinWithinBase } from "./paths";
import type { MarkBuild } from "./types";

/** Converts each configured SVG into the artifact a renderer draws, under the asset root. @public */
export function buildMarks(marks: readonly MarkBuild[], root: string, publicDir: string): void {
  for (const mark of marks) {
    const data = convertSvgToMark(readFileSync(resolve(root, mark.from), "utf-8"));
    const to = joinWithinBase(publicDir, mark.to);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, `${JSON.stringify(data, null, 2)}\n`);
  }
}
