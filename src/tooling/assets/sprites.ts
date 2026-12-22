import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { extractViewBoxes, convertSvgToSymbol } from "../../ui/assets/build/svg-symbols";
import { fetchURL } from "./download";
import { hashFile, isHashedOutput, isOwnOutput } from "./hash";
import { joinWithinBase } from "./paths";
import { isRemoteSource } from "./remote-source";
import type { SpriteGroup, Sprites } from "./types";
import type { SpriteBuildResult, SpriteGroupResult } from "./types";

/** Where upstream SVG bytes are cached. @public */
export const spriteCacheDir = join("node_modules", ".cache", "forge-assets", "sprites");

/** Builds every sprite group into `publicDir`, content-hashing the emitted sheets when `opts.hash` is set and fetching remote sources with `opts.fetch`. @public */
export async function buildSprites(
  sprites: Sprites,
  publicDir: string,
  opts?: { hash?: boolean; cacheDir?: string; fetch?: typeof fetch },
): Promise<SpriteBuildResult> {
  const mapping: Record<string, string> = {};
  const groups: Record<string, SpriteGroupResult> = {};
  for (const [key, group] of Object.entries(sprites)) {
    const result = await buildSpriteGroup(group, publicDir, opts?.hash ?? false, opts?.cacheDir ?? spriteCacheDir, opts?.fetch ?? fetch);
    Object.assign(mapping, result.mapping);
    groups[key] = { spriteKey: result.spriteKey, meta: result.meta, prefix: result.prefix };
  }
  return { mapping, groups };
}

async function buildSpriteGroup(
  group: SpriteGroup,
  publicDir: string,
  shouldHash: boolean,
  cacheDir: string,
  fetchFn: typeof fetch,
): Promise<{ mapping: Record<string, string>; spriteKey: string; meta: Record<string, string>; prefix: string }> {
  if (!group.target.endsWith(".svg")) throw new Error(`[forge-assets] sprite target ${group.target} is not an \`.svg\` file`);
  const target = joinWithinBase(publicDir, group.target);
  const spriteDir = dirname(target);
  mkdirSync(spriteDir, { recursive: true });

  const prefix = group.prefix ?? "icon-";
  const symbolMap = new Map<string, string>();

  for (const source of group.sources) {
    const isRemote = isRemoteSource(source.path);

    for (const rawEntry of source.files) {
      const entry = typeof rawEntry === "string" ? { key: basename(rawEntry, ".svg"), file: rawEntry, sha256: undefined } : rawEntry;
      let content: string;

      if (isRemote) {
        if (entry.sha256 === undefined) {
          throw new Error(`[forge-assets] remote sprite source ${source.path}${entry.file} needs a sha256`);
        }
        // Named by digest, so two sources cannot collide on a filename and a changed pin is a new file.
        const cachePath = joinWithinBase(cacheDir, `${entry.sha256}.svg`);
        await fetchURL(`${source.path}${entry.file}`, cachePath, { sha256: entry.sha256, fetch: fetchFn });
        content = readFileSync(cachePath, "utf-8");
      } else {
        const filePath = join(source.path, entry.file);
        // The generated icon-name union is derived from the config, so a skipped source is a name
        // that typechecks and renders a blank `<use>` in production.
        if (!existsSync(filePath)) {
          throw new Error(`[forge-assets] sprite source not found: ${filePath} (group ${group.target}, symbol ${entry.key})`);
        }
        content = readFileSync(filePath, "utf-8");
      }

      const result = convertSvgToSymbol(content, entry.key, prefix);
      if (result === null) {
        throw new Error(
          `[forge-assets] sprite source ${entry.file} parsed to no symbol (group ${group.target}, symbol ${entry.key}) — it holds no \`<svg>\` root`,
        );
      }
      symbolMap.set(result.id, result.symbol);
    }
  }

  if (symbolMap.size === 0) {
    throw new Error(`[forge-assets] no symbols produced for ${group.target} — every source file parsed to nothing`);
  }

  const sprite = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="display:none">\n${[...symbolMap.values()].join("\n")}\n</svg>`;

  const targetStem = basename(group.target, ".svg");
  for (const entry of readdirSync(spriteDir, { withFileTypes: true })) {
    if (entry.isFile() && isOwnOutput(entry.name, targetStem, ".svg")) {
      rmSync(join(spriteDir, entry.name));
    }
  }

  writeFileSync(target, sprite);

  const viewBoxMeta = extractViewBoxes(sprite);

  if (!shouldHash) {
    return { mapping: { [group.target]: group.target }, spriteKey: group.target, meta: viewBoxMeta, prefix };
  }

  const hashedRelative = `${group.target.slice(0, -".svg".length)}.${hashFile(target)}.svg`;

  renameSync(target, joinWithinBase(publicDir, hashedRelative));

  return { mapping: { [group.target]: hashedRelative }, spriteKey: group.target, meta: viewBoxMeta, prefix };
}

/** The content-hashed copies of each sprite in `publicDir`, each a file a rebuild would delete. @internal */
export function hashedSpriteOutputs(sprites: Sprites, publicDir: string): string[] {
  return Object.values(sprites).flatMap((group) => {
    const spriteDir = dirname(joinWithinBase(publicDir, group.target));
    if (!existsSync(spriteDir)) return [];
    const stem = basename(group.target, ".svg");
    return readdirSync(spriteDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isHashedOutput(entry.name, stem, ".svg"))
      .map((entry) => join(spriteDir, entry.name));
  });
}
