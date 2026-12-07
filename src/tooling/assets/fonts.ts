import { fetchURL } from "./download";
import { joinWithinBase } from "./paths";
import type { FontDownload } from "./types";

/** Downloads each configured font into `publicDir`, skipping ones already present. @public */
export async function buildFonts(fonts: { downloads: FontDownload[] }, publicDir: string): Promise<void> {
  for (const download of fonts.downloads) {
    const dest = joinWithinBase(publicDir, download.to);
    await fetchURL(download.url, dest, { sha256: download.sha256 });
  }
}
