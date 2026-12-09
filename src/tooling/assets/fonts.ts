import { fetchURL } from "./download";
import { joinWithinBase } from "./paths";
import type { FontDownload } from "./types";

/** Downloads each configured font into `publicDir` with `opts.fetch`, the global `fetch` by default, fetching none whose bytes on disk already match its pinned digest. @public */
export async function buildFonts(fonts: { downloads: FontDownload[] }, publicDir: string, opts?: { fetch?: typeof fetch }): Promise<void> {
  for (const download of fonts.downloads) {
    const dest = joinWithinBase(publicDir, download.to);
    await fetchURL(download.url, dest, { sha256: download.sha256, ...(opts?.fetch === undefined ? {} : { fetch: opts.fetch }) });
  }
}
