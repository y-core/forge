import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { resolveSiteConfig } from "../../site/config";
import { renderRobotsTxt, SITE_FILES, SITEMAP_PATH } from "../../site/robots";
import { renderSitemapXml } from "../../site/sitemap";
import type { ResolvedSiteConfig } from "../../site/types";
import type { SiteBuildConfig } from "./types";

const RENDERERS: Readonly<Record<string, (config: ResolvedSiteConfig) => string>> = {
  "/robots.txt": renderRobotsTxt,
  [SITEMAP_PATH]: renderSitemapXml,
};

/** Renders each of the site's root files, `robots.txt` and `sitemap.xml`, into the asset-tree root at the path it is served from. @public */
export function buildSite(config: SiteBuildConfig): void {
  const resolved = resolveSiteConfig(config.config);
  const rendered = SITE_FILES.map((path) => {
    const render = RENDERERS[path];
    if (render === undefined) throw new Error(`[forge-assets] no renderer writes the site file ${path}`);
    return { file: path.slice(1), body: render(resolved) };
  });
  mkdirSync(config.outDir, { recursive: true });

  for (const { file, body } of rendered) {
    writeFileSync(join(config.outDir, file), body);
    console.log(`✓ site: ${file}`);
  }
}
