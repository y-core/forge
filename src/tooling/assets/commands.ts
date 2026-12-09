import { join, resolve } from "node:path";

import { resolveAppRoot } from "../cli/app-root";
import { addCommand, createCommand } from "../cli/command";
import { CliError } from "../cli/errors";
import type { CommandBase } from "../cli/types";
import { loadConfig } from "./config";
import { buildCSS, hashedCssOutputs } from "./css";
import { buildFonts } from "./fonts";
import { buildIcons } from "./icons";
import { buildJS, hashedJsOutputs } from "./js";
import { buildAll, DEFAULT_ASSETS_PATH, generateAssetsTypes } from "./pipeline";
import { buildRasters } from "./rasters";
import { buildSprites, hashedSpriteOutputs, spriteCacheDir } from "./sprites";

const CONFIG_FLAG = { type: "string", description: "Path to assets.config.ts" } as const;
const ROOT_FLAG = { type: "string", description: "Application root (default: derived from forge's install path)" } as const;

function statedRoot(flag: string | undefined): string | undefined {
  return flag || process.env.FORGE_APP_ROOT || undefined;
}

async function loadAssetsConfig(flags: { config: string | undefined; root: string | undefined }) {
  return loadConfig({
    root: resolveAppRoot(statedRoot(flags.root)),
    ...(flags.config !== undefined ? { configPath: flags.config } : {}),
    env: process.env,
  });
}

function refuseOverHashedBuild(stage: string, hashed: readonly string[]): void {
  if (hashed.length === 0) return;
  throw new CliError(
    "invalid-args",
    `[forge-assets] \`forge assets ${stage}\` would delete ${hashed.join(", ")}, which the generated assets module and \`_headers\` name — rerun \`forge assets build --minify\` to rebuild every stage hashed, or \`forge assets build\` to go unhashed`,
  );
}

/** Builds the `forge assets` CLI command tree. @public */
export function createAssetsCommands(): CommandBase {
  const root = createCommand({ name: "assets", description: "Asset pipeline for @y-core/forge consumer projects" });

  const buildAllFlags = {
    minify: { type: "boolean", description: "Minify CSS and JS output; also enables content-hashed filenames" },
    config: CONFIG_FLAG,
    root: ROOT_FLAG,
    out: { type: "string", description: "Output path for the generated assets module (default: .forge/assets.ts)" },
  } as const;

  const runBuildAll = async (
    _args: string[],
    flags: { minify: boolean | undefined; config: string | undefined; root: string | undefined; out: string | undefined },
  ) => {
    const config = await loadAssetsConfig(flags);
    await buildAll(config, {
      ...(flags.minify !== undefined ? { minify: flags.minify } : {}),
      assetsPath: resolve(config.root, flags.out ?? DEFAULT_ASSETS_PATH),
    });
  };

  const buildCmd = createCommand({
    name: "build",
    description: "Build assets. Defaults to every step; name one to build it alone",
    flags: buildAllFlags,
    run: runBuildAll,
  });

  addCommand(
    buildCmd,
    createCommand({ name: "all", description: "Build all assets and generate the typed assets module", flags: buildAllFlags, run: runBuildAll }),
  );

  addCommand(
    buildCmd,
    createCommand({
      name: "css",
      description: "Build CSS only",
      flags: { minify: { type: "boolean", description: "Minify output" }, config: CONFIG_FLAG, root: ROOT_FLAG },
      run: async (_args, flags) => {
        const config = await loadAssetsConfig(flags);
        refuseOverHashedBuild(
          "build css",
          config.css.flatMap((css) => hashedCssOutputs(css, config.paths.publicDir)),
        );
        for (const css of config.css) {
          buildCSS(css, { outDir: config.paths.publicDir, minify: flags.minify });
        }
      },
    }),
  );

  addCommand(
    buildCmd,
    createCommand({
      name: "js",
      description: "Build JavaScript bundles only",
      flags: { minify: { type: "boolean", description: "Minify output" }, config: CONFIG_FLAG, root: ROOT_FLAG },
      run: async (_args, flags) => {
        const config = await loadAssetsConfig(flags);
        refuseOverHashedBuild("build js", hashedJsOutputs(config.js.bundles, config.paths.publicDir));
        await buildJS(config.js.bundles, { outDir: config.paths.publicDir, minify: flags.minify });
      },
    }),
  );

  addCommand(
    buildCmd,
    createCommand({
      name: "fonts",
      description: "Download fonts",
      flags: { config: CONFIG_FLAG, root: ROOT_FLAG },
      run: async (_args, flags) => {
        const config = await loadAssetsConfig(flags);
        await buildFonts(config.fonts, config.paths.publicDir);
      },
    }),
  );

  addCommand(
    buildCmd,
    createCommand({
      name: "icons",
      description: "Build icon outputs (SVG, PNG, ICO, web app manifest)",
      flags: { config: CONFIG_FLAG, root: ROOT_FLAG },
      run: async (_args, flags) => {
        const config = await loadAssetsConfig(flags);
        if (config.icons) await buildIcons(config.icons);
      },
    }),
  );

  addCommand(
    buildCmd,
    createCommand({
      name: "rasters",
      description: "Rasterize configured SVGs to PNG",
      flags: { config: CONFIG_FLAG, root: ROOT_FLAG },
      run: async (_args, flags) => {
        const config = await loadAssetsConfig(flags);
        await buildRasters(config.rasters, config.paths.publicDir);
      },
    }),
  );

  addCommand(root, buildCmd);

  addCommand(
    root,
    createCommand({
      name: "sprites",
      description: "Build SVG sprite sheets",
      flags: {
        minify: { type: "boolean", description: "Refused: only `forge assets build --minify` hashes, since it re-emits what names the hash" },
        config: CONFIG_FLAG,
        root: ROOT_FLAG,
      },
      run: async (_args, flags) => {
        if (flags.minify === true) {
          throw new CliError(
            "invalid-args",
            "[forge-assets] `forge assets sprites --minify` would hash the sprite without re-emitting the assets module and `_headers` that name it — run `forge assets build --minify`",
          );
        }
        const config = await loadAssetsConfig(flags);
        refuseOverHashedBuild("sprites", hashedSpriteOutputs(config.sprites, config.paths.publicDir));
        await buildSprites(config.sprites, config.paths.publicDir, { cacheDir: join(config.root, spriteCacheDir) });
      },
    }),
  );

  const genCmd = createCommand({ name: "gen", description: "Generate a typed module from the assets config" });

  addCommand(
    genCmd,
    createCommand({
      name: "types",
      description: "Generate the typed assets module from config alone — no CSS, JS, sprite or icon build",
      flags: {
        config: CONFIG_FLAG,
        root: ROOT_FLAG,
        out: { type: "string", description: "Output path for the generated assets module (default: .forge/assets.ts)" },
      },
      run: async (_args, flags) => {
        const config = await loadAssetsConfig(flags);
        const path = resolve(config.root, flags.out ?? DEFAULT_ASSETS_PATH);
        const outcome = await generateAssetsTypes(config, { assetsPath: path });
        console.log(
          outcome === "written"
            ? `✓ assets: wrote ${path} (types only)`
            : `✓ assets: kept ${path} — an existing build artifact already fits the config`,
        );
      },
    }),
  );

  addCommand(root, genCmd);

  return root;
}
