import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { joinWithinBase } from "./paths";
import type { CopyEntry } from "./types";

/** Copies each entry's file into `publicDir`, creating parent directories as needed, and throws on a directory. @public */
export function copyAssets(copies: CopyEntry[], publicDir: string): void {
  for (const entry of copies) {
    if (statSync(entry.from).isDirectory()) {
      throw new Error(`[forge-assets] copy entry "${entry.from}" is a directory — a copy entry names one file; list each file it should copy`);
    }
    const dest = joinWithinBase(publicDir, entry.to);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(entry.from, dest);
  }
}
