import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import type { IconLink } from "../../assets/types";
import { joinWithinBase } from "./paths";
import { rasterizer } from "./peers";
import type { IconOutput, IconsConfig } from "./types";

function normalizePrefix(prefix: string | undefined): string {
  if (prefix === undefined || prefix === "" || prefix === "/") return "";
  const leading = prefix.startsWith("/") ? prefix : `/${prefix}`;
  return leading.endsWith("/") ? leading.slice(0, -1) : leading;
}

/** Where an icon output is written and the URL path it is served from, given the config's prefix; an icons config as written or as parsed serves. @public */
export function resolveIconTarget(config: Pick<IconsConfig, "publicPrefix" | "outDir">, output: IconOutput): { dir: string; path: string } {
  const prefix = output.root ? "" : normalizePrefix(config.publicPrefix);
  return { dir: joinWithinBase(config.outDir, prefix.slice(1)), path: `${prefix}/${output.file}` };
}

/** The head links a configured icon set needs. @public */
export function listIconLinks(config: IconsConfig): IconLink[] {
  const links: IconLink[] = [];
  for (const output of config.outputs) {
    const { path: href } = resolveIconTarget(config, output);
    switch (output.kind) {
      case "svg":
        links.push({ rel: "icon", href, type: "image/svg+xml" });
        break;
      case "ico":
        links.push({ rel: "icon", href, sizes: output.sizes.map((size) => `${size}x${size}`).join(" ") });
        break;
      // A manifest png is declared by the manifest, so only an explicit `rel` earns a link of its own.
      case "png":
        if (output.rel) links.push({ rel: output.rel, href });
        break;
      case "manifest":
        links.push({ rel: "manifest", href });
        break;
    }
  }
  return links;
}

/** Writes every configured icon output, loading the optional `sharp` dependency only when a `png` or `ico` output is configured. @public */
export async function buildIcons(config: IconsConfig): Promise<void> {
  await buildIconsWith(config, rasterizer);
}

/** {@link buildIcons} with the `sharp` loader given, so a run that must not load it can be held to that. @internal */
export async function buildIconsWith(config: IconsConfig, loadRasterizer: typeof rasterizer): Promise<void> {
  const src = readFileSync(config.src, "utf-8");
  const faviconSvg = withIconColors(src, config);
  for (const dir of new Set(config.outputs.map((output) => resolveIconTarget(config, output).dir))) {
    mkdirSync(dir, { recursive: true });
  }

  const sizes = [...new Set(config.outputs.flatMap((o) => (o.kind === "png" ? [o.size] : o.kind === "ico" ? o.sizes : [])))];
  const rasters = new Map<number, Uint8Array>();
  if (sizes.length > 0) {
    const sharp = await loadRasterizer("icons.outputs");
    // sharp doesn't resolve currentColor — replace with the explicit light fill
    const rasterSvg = new TextEncoder().encode(src.replaceAll("currentColor", config.lightColor));
    for (const [size, png] of await Promise.all(
      sizes.map(async (s) => [s, await sharp(rasterSvg, { density: 300 }).resize(s, s).png().toBuffer()] as const),
    )) {
      rasters.set(size, png);
    }
  }
  const getPixels = (size: number): Uint8Array => {
    const buf = rasters.get(size);
    if (!buf) throw new Error(`no raster for size ${size}`);
    return buf;
  };

  const manifestPngs = config.outputs.filter((o): o is Extract<IconOutput, { kind: "png" }> => o.kind === "png" && !!o.manifest);

  for (const o of config.outputs) {
    const dest = joinWithinBase(resolveIconTarget(config, o).dir, o.file);
    switch (o.kind) {
      case "svg":
        writeFileSync(dest, faviconSvg);
        break;
      case "png":
        writeFileSync(dest, getPixels(o.size));
        break;
      case "ico":
        writeFileSync(dest, buildIco(o.sizes, o.sizes.map(getPixels)));
        break;
      case "manifest":
        writeFileSync(dest, renderManifest(config, manifestPngs));
        break;
    }
    console.log(`✓ icons: ${o.file}`);
  }
}

const SHAPES = "path,circle,ellipse,polygon,polyline,rect";

function withIconColors(src: string, config: IconsConfig): string {
  const root = /<svg\b[^>]*>/.exec(src);
  if (root === null || root[0].endsWith("/>")) {
    throw new Error(`[forge-assets] icons.src ${config.src} holds no \`<svg>\` root with content, so lightColor has nothing to color`);
  }
  const darkRule = config.darkColor ? `@media(prefers-color-scheme:dark){${SHAPES}{fill:${config.darkColor}}}` : "";
  const at = root.index + root[0].length;
  return `${src.slice(0, at)}<style>${SHAPES}{fill:${config.lightColor}}${darkRule}</style>${src.slice(at)}`;
}

function renderManifest(config: IconsConfig, pngs: Array<Extract<IconOutput, { kind: "png" }>>): string {
  const target = config.app?.shareTarget;
  return JSON.stringify(
    {
      name: config.app?.name ?? "",
      short_name: config.app?.shortName ?? "",
      theme_color: config.lightColor,
      background_color: config.app?.backgroundColor ?? "",
      display: "standalone",
      // Both default to the manifest's own directory, so a manifest served under a prefix would
      // otherwise launch an installed app into that prefix rather than the site root.
      start_url: "/",
      scope: "/",
      icons: pngs.map((png) => ({ src: resolveIconTarget(config, png).path, sizes: `${png.size}x${png.size}`, type: "image/png" })),
      ...(target ? { share_target: { action: target.action, method: target.method, enctype: target.enctype, params: target.params } } : {}),
    },
    null,
    2,
  );
}

function buildIco(sizes: number[], pngs: Uint8Array[]): Uint8Array {
  const count = sizes.length;
  const headerSize = 6 + count * 16;
  let cursor = headerSize;
  const offsets = pngs.map((png) => {
    const off = cursor;
    cursor += png.length;
    return off;
  });

  const out = new Uint8Array(cursor);
  const view = new DataView(out.buffer);

  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, count, true);

  let pos = 6;
  for (let i = 0; i < count; i++) {
    const size = sizes[i] ?? 0;
    const png = pngs[i];
    const offset = offsets[i] ?? 0;
    const sz = size < 256 ? size : 0;
    out[pos] = sz;
    out[pos + 1] = sz;
    out[pos + 2] = 0;
    out[pos + 3] = 0;
    view.setUint16(pos + 4, 1, true);
    view.setUint16(pos + 6, 32, true);
    view.setUint32(pos + 8, png ? png.length : 0, true);
    view.setUint32(pos + 12, offset, true);
    pos += 16;
  }

  for (const png of pngs) {
    out.set(png, pos);
    pos += png.length;
  }

  return out;
}
