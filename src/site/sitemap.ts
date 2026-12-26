import { isDynamicRoute } from "./dynamic-route";
import type { ResolvedSiteConfig, ResolveSitemapOptions, SitemapEntry } from "./types";

const XML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

function normalizePath(path: string): string {
  const withSlash = path.startsWith("/") ? path : `/${path}`;
  return withSlash.length > 1 && withSlash.endsWith("/") ? withSlash.replace(/\/+$/, "") : withSlash;
}

function matchesExclude(path: string, pattern: string): boolean {
  const normalized = normalizePath(pattern);
  if (!normalized.includes("*")) return normalized === path;
  const source = normalized.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${source}$`).test(path);
}

function formatPriority(priority: number): string {
  return Number.isInteger(priority * 10) ? priority.toFixed(1) : priority.toFixed(2);
}

/** Filters a route-path list down to the URLs a sitemap can carry — deduped and sorted — and decorates each with its configured metadata. @public */
export function resolveSitemapEntries(paths: readonly string[], options: ResolveSitemapOptions): SitemapEntry[] {
  const { origin, exclude = [], entries = {} } = options;
  const seen = new Set<string>();
  const resolved: SitemapEntry[] = [];

  for (const raw of paths) {
    if (isDynamicRoute(raw)) continue;
    const path = normalizePath(raw);
    const loc = new URL(`${origin}${path}`).href;
    if (seen.has(loc)) continue;
    if (exclude.some((pattern) => matchesExclude(path, pattern))) continue;
    seen.add(loc);
    resolved.push({ ...entries[path], path, loc });
  }

  return resolved.sort((a, b) => a.path.localeCompare(b.path));
}

/** Renders a sitemap XML document from a resolved site config. @public */
export function renderSitemapXml(config: ResolvedSiteConfig): string {
  const entries = resolveSitemapEntries(config.pages, { origin: config.origin, exclude: config.sitemap.exclude, entries: config.sitemap.entries });

  const urls = entries.map((entry) => {
    const lines = [`    <loc>${escapeXml(entry.loc)}</loc>`];
    if (entry.lastmod) lines.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
    if (entry.changefreq) lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    if (entry.priority !== undefined) lines.push(`    <priority>${formatPriority(entry.priority)}</priority>`);
    return `  <url>\n${lines.join("\n")}\n  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}
