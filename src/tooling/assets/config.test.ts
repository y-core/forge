import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nonceKey } from "../../security/nonce";
import { v } from "../../validation/validation";
import { DEFAULT_ASSETS_CONFIG, defineAssetsConfig, loadConfig } from "./config";
import type { AssetsConfig } from "./types";
import { AssetsConfigSchema } from "./types";

describe("defineAssetsConfig()", () => {
  it("returns config as-is (identity function)", () => {
    const config: AssetsConfig = { css: [{ tool: "tailwindcss", input: "src/styles/main.css", output: "css/main.css" }] };
    expect(defineAssetsConfig(config)).toBe(config);
  });

  it("accepts minimal empty config", () => {
    const config: AssetsConfig = {};
    expect(defineAssetsConfig(config)).toBe(config);
  });

  it("accepts full config shape", () => {
    const config: AssetsConfig = {
      paths: { publicDir: "public/assets", publicPrefix: "/assets" },
      css: [{ tool: "tailwindcss", input: "src/styles/main.css", output: "css/main.css" }],
      js: { bundles: [{ entry: "src/client/main.ts", outdir: "js", format: "esm" }] },
      copy: [{ from: "vendor/lib.css", to: "css/lib.css" }],
    };
    expect(defineAssetsConfig(config)).toBe(config);
  });
});

describe("AssetsConfigSchema", () => {
  it("preserves bundle define containing a flag ref through v.parse (regression: valibot strip)", () => {
    const raw = { js: { bundles: [{ entry: "src/main.ts", outdir: "js", define: { __E2E__: { __flag: "E2E" } } }] } };
    const parsed = v.parse(AssetsConfigSchema, raw);
    expect(parsed.js?.bundles?.[0]?.define?.__E2E__).toEqual({ __flag: "E2E" });
  });

  it("preserves bundle define containing an env ref through v.parse", () => {
    const raw = { js: { bundles: [{ entry: "src/main.ts", outdir: "js", define: { APP_VERSION: { __env: "VERSION" } } }] } };
    const parsed = v.parse(AssetsConfigSchema, raw);
    expect(parsed.js?.bundles?.[0]?.define?.APP_VERSION).toEqual({ __env: "VERSION" });
  });

  it("preserves bundle define containing literal primitives through v.parse", () => {
    const raw = { js: { bundles: [{ entry: "src/main.ts", outdir: "js", define: { DEBUG: false, RETRIES: 3, NAME: "app" } }] } };
    const parsed = v.parse(AssetsConfigSchema, raw);
    expect(parsed.js?.bundles?.[0]?.define?.DEBUG).toBe(false);
    expect(parsed.js?.bundles?.[0]?.define?.RETRIES).toBe(3);
    expect(parsed.js?.bundles?.[0]?.define?.NAME).toBe("app");
  });

  it("preserves per-source cursor templates through v.parse", () => {
    const raw = {
      cursors: {
        themes: { light: ":root", dark: ".dark" },
        sources: [
          { path: "src/svg/cursors", files: ["select.svg"], template: { path: "src/svg", file: "template.svg" } },
          { path: "src/svg/snaps", files: ["snap.svg"], template: { path: "src/svg", file: "snap-template.svg" } },
        ],
      },
    };
    const parsed = v.parse(AssetsConfigSchema, raw);
    const sources = parsed.cursors?.sources;
    expect(sources?.[0]?.template).toEqual({ path: "src/svg", file: "template.svg" });
    expect(sources?.[1]?.template).toEqual({ path: "src/svg", file: "snap-template.svg" });
  });

  it("rejects a cursor source without a template", () => {
    const raw = { cursors: { themes: { light: ":root" }, sources: [{ path: "src/svg/cursors", files: ["select.svg"] }] } };
    expect(() => v.parse(AssetsConfigSchema, raw)).toThrow();
  });

  it("keeps a bundle's precache scope through v.parse, each of false, shell and all", () => {
    const parsed = v.parse(AssetsConfigSchema, {
      js: {
        bundles: [
          { entry: "src/admin.ts", outdir: "js", precache: false },
          { entry: "src/main.ts", outdir: "js", precache: "shell" },
          { entry: "src/app.ts", outdir: "js", precache: "all" },
        ],
      },
    });
    expect(parsed.js?.bundles?.map((bundle) => bundle.precache)).toEqual([false, "shell", "all"]);
  });

  const notScopes: unknown[] = [true, "false", "lazy", 0, null];
  for (const precache of notScopes) {
    it(`rejects a bundle whose precache is ${JSON.stringify(precache)}`, () => {
      expect(() => v.parse(AssetsConfigSchema, { js: { bundles: [{ entry: "src/main.ts", outdir: "js", precache }] } })).toThrow();
    });
  }

  it("rejects a raster entry with neither width nor height", () => {
    expect(() => v.parse(AssetsConfigSchema, { rasters: [{ from: "a.svg", to: "a.png" }] })).toThrow();
  });

  it("accepts a width-only raster entry", () => {
    const parsed = v.parse(AssetsConfigSchema, { rasters: [{ from: "a.svg", to: "a.png", width: 360 }] });
    expect(parsed.rasters?.[0]).toEqual({ from: "a.svg", to: "a.png", width: 360 });
  });

  it("preserves cursors vars (flat and per-theme) through v.parse", () => {
    const raw = {
      cursors: {
        themes: { light: ":root", dark: ".dark" },
        sources: [{ path: "src/svg/cursors", files: ["select.svg"], template: { path: "src/svg", file: "template.svg" } }],
        vars: { "--cursor-shadow": "#000000", "--cursor-accent": { light: "#0000ff", dark: "#00ff00" } },
      },
    };
    const parsed = v.parse(AssetsConfigSchema, raw);
    expect(parsed.cursors?.vars?.["--cursor-shadow"]).toBe("#000000");
    expect(parsed.cursors?.vars?.["--cursor-accent"]).toEqual({ light: "#0000ff", dark: "#00ff00" });
  });
});

describe("loadConfig()", () => {
  const roots: string[] = [];

  function appRoot(source: string): string {
    const root = mkdtempSync(join(tmpdir(), "forge-assets-config-"));
    roots.push(root);
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config", "assets.config.ts"), source, "utf-8");
    return root;
  }

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it("refuses a config module that still exports its value as a default", async () => {
    const root = appRoot("export default {};");

    await expect(loadConfig({ root })).rejects.toThrow("has no `assetsConfig` export");
  });

  it("reads `DEFAULT_ASSETS_CONFIG` when no `configPath` is given", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-assets-config-"));
    roots.push(root);
    mkdirSync(join(root, DEFAULT_ASSETS_CONFIG, ".."), { recursive: true });
    writeFileSync(join(root, DEFAULT_ASSETS_CONFIG), 'export const assetsConfig = { paths: { publicDir: "from-default" } };', "utf-8");

    expect((await loadConfig({ root })).paths.publicDir).toBe(join(root, "from-default"));
  });

  it("names the default path when no asset config is there", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-assets-config-"));
    roots.push(root);

    await expect(loadConfig({ root })).rejects.toThrow("No asset config at `config/assets.config.ts`");
  });

  it("defaults every path under the root rather than the working directory", async () => {
    const root = appRoot("export const assetsConfig = {};");
    const config = await loadConfig({ root });

    expect(config.root).toBe(root);
    expect(config.paths.publicDir).toBe(join(root, "public", "assets"));
    expect(config.paths.sourceDir).toBe(join(root, "src", "static"));
  });

  it("resolves a stated output path against the root too, for the asset tree, the icons and the site", async () => {
    const root = appRoot(
      `export const assetsConfig = { paths: { publicDir: "dist/assets" }, icons: { src: "brand/icon.svg", outDir: "dist/assets", lightColor: "#000", outputs: [] }, site: { outDir: "dist", config: { origin: "https://example.com", pages: ["/"], robots: { rules: [{ userAgent: "*" }] } } } };`,
    );
    const config = await loadConfig({ root });

    expect(config.paths.publicDir).toBe(join(root, "dist", "assets"));
    expect(config.icons?.outDir).toBe(join(root, "dist", "assets"));
    expect(config.icons?.src).toBe(join(root, "brand", "icon.svg"));
    expect(config.site?.outDir).toBe(join(root, "dist"));
  });

  it("resolves every read path against the root — css input, js entry, copy, raster, font subset and mark sources", async () => {
    const root = appRoot(
      `export const assetsConfig = {
        css: [{ tool: "tailwindcss", input: "src/styles/main.css", output: "css/main.css" }],
        js: { bundles: [{ entry: "src/client/main.ts", outdir: "js" }] },
        copy: [{ from: "vendor/lib.css", to: "css/lib.css" }],
        rasters: [{ from: "brand/logo.svg", to: "img/logo.png", width: 360 }],
        fonts: { subsets: [{ family: "Inter", from: "fonts/inter.ttf", to: "fonts/inter.woff2", covering: "abc" }] },
        marks: [{ from: "src/svg/logo.svg", to: "marks/logo.json" }],
      };`,
    );
    const config = await loadConfig({ root });

    expect(config.marks).toEqual([{ from: join(root, "src", "svg", "logo.svg"), to: "marks/logo.json" }]);
    expect(config.css[0]?.input).toBe(join(root, "src", "styles", "main.css"));
    expect(config.js.bundles[0]?.entry).toBe(join(root, "src", "client", "main.ts"));
    expect(config.copy[0]?.from).toBe(join(root, "vendor", "lib.css"));
    expect(config.rasters[0]?.from).toBe(join(root, "brand", "logo.svg"));
    expect(config.fonts.subsets[0]?.from).toBe(join(root, "fonts", "inter.ttf"));
  });

  it("carries a bundle's precache: false through to the resolved bundle", async () => {
    const config = await loadConfig({
      root: appRoot('export const assetsConfig = { js: { bundles: [{ entry: "src/admin.ts", outdir: "js", precache: false }] } };'),
    });

    expect(config.js.bundles).toEqual([{ entry: join(config.root, "src", "admin.ts"), outdir: "js", precache: false }]);
  });

  it("resolves a bundle entry alongside its defines rather than instead of them", async () => {
    const root = appRoot(
      `import { createBuildFlagRef } from "${join(import.meta.dir, "config.ts")}";
       export const assetsConfig = { js: { bundles: [{ entry: "src/client/main.ts", outdir: "js", define: { __E2E__: createBuildFlagRef("E2E") } }] } };`,
    );
    const config = await loadConfig({ root, env: { E2E: "true" } });

    expect(config.js.bundles[0]?.entry).toBe(join(root, "src", "client", "main.ts"));
    expect(config.js.bundles[0]?.define?.__E2E__).toBe("true");
  });

  it("carries the app's securityHeaders through whole, nonceKey symbol included, and defaults them to forge's", async () => {
    const root = appRoot(
      `import { nonceKey } from "${join(import.meta.dir, "..", "..", "security", "mod.ts")}";
       export const assetsConfig = { securityHeaders: { scriptSrc: ["'self'", nonceKey], hsts: false } };`,
    );
    const config = await loadConfig({ root });
    const bare = await loadConfig({ root: appRoot("export const assetsConfig = {};") });

    expect(config.securityHeaders).toEqual({ scriptSrc: ["'self'", nonceKey], hsts: false });
    expect(bare.securityHeaders).toEqual({});
  });

  const iconsUnder = (prefix: string, assetsPrefix = "/assets") =>
    appRoot(
      `export const assetsConfig = { paths: { publicPrefix: ${JSON.stringify(assetsPrefix)} }, icons: { src: "icon.svg", outDir: "public", publicPrefix: ${JSON.stringify(prefix)}, lightColor: "#000", outputs: [{ kind: "ico", file: "favicon.ico", sizes: [16], root: true }, { kind: "svg", file: "favicon.svg" }] } };`,
    );

  it("refuses an icon prefix equal to or inside the asset prefix, naming both", async () => {
    await expect(loadConfig({ root: iconsUnder("/assets/icons") })).rejects.toThrow(
      '[forge-assets] icon "/assets/icons/favicon.svg" (icons.publicPrefix "/assets/icons") is inside paths.publicPrefix "/assets" — move the icons out of the asset prefix',
    );
    await expect(loadConfig({ root: iconsUnder("assets/") })).rejects.toThrow(
      'icon "/assets/favicon.svg" (icons.publicPrefix "assets/") is inside paths.publicPrefix "/assets"',
    );
  });

  it('refuses a root icon output when the asset prefix is "/", whose rule covers every path', async () => {
    await expect(loadConfig({ root: iconsUnder("/static", "/") })).rejects.toThrow(
      'icon "/favicon.ico" (icons.publicPrefix "/static") is inside paths.publicPrefix "/"',
    );
  });

  it("accepts an icon prefix beside the asset prefix, one sharing its name, and a root icon output under a non-root asset prefix", async () => {
    for (const prefix of ["/static", "/assets-icons", "/"]) {
      const config = await loadConfig({ root: iconsUnder(prefix) });
      expect(config.icons?.publicPrefix).toBe(prefix);
    }
  });

  const siteIn = (outDir: string, assetsPrefix = "/assets") =>
    appRoot(
      `export const assetsConfig = { paths: { publicDir: "public/assets", publicPrefix: ${JSON.stringify(assetsPrefix)} }, site: { outDir: ${JSON.stringify(outDir)}, config: { origin: "https://example.com", pages: ["/"], robots: { rules: [{ userAgent: "*" }] } } } };`,
    );

  it("refuses a site outDir served under the asset prefix, naming both paths", async () => {
    const root = siteIn("public/assets");
    await expect(loadConfig({ root })).rejects.toThrow(
      `[forge-assets] site file "/assets/robots.txt" (site.outDir ${JSON.stringify(join(root, "public", "assets"))}) is inside paths.publicPrefix "/assets" — move the site outDir out of the asset prefix`,
    );
    await expect(loadConfig({ root: siteIn("public/assets/seo") })).rejects.toThrow('site file "/assets/seo/robots.txt"');
  });

  it('refuses any served site outDir when the asset prefix is "/", whose rule covers every path', async () => {
    await expect(loadConfig({ root: siteIn("public", "/") })).rejects.toThrow('site file "/robots.txt"');
  });

  it("accepts a site outDir at the deploy root, beside the asset prefix, sharing its name, or outside the deploy root", async () => {
    for (const outDir of ["public", "public/seo", "public/assets-seo", "dist"]) {
      const root = siteIn(outDir);
      const config = await loadConfig({ root });
      expect(config.site?.outDir).toBe(join(root, outDir));
    }
  });

  it("refuses a securityHeaders that is not an options object", async () => {
    const root = appRoot('export const assetsConfig = { securityHeaders: "strict" };');
    await expect(loadConfig({ root })).rejects.toThrow("securityHeaders must be the SecurityHeadersOptions the app passes its middleware");
  });

  it("resolves the service-worker entry and its defines, and answers null when none is declared", async () => {
    const root = appRoot(
      `import { createBuildEnvRef } from "${join(import.meta.dir, "config.ts")}";
       export const assetsConfig = { js: { serviceWorker: { entry: "src/client/sw.ts", conditions: ["worker"], define: { VERSION: createBuildEnvRef("VERSION") } } } };`,
    );
    const config = await loadConfig({ root, env: { VERSION: "v7" } });
    const bare = await loadConfig({ root: appRoot("export const assetsConfig = {};") });

    expect(config.js.serviceWorker).toEqual({ entry: join(root, "src", "client", "sw.ts"), conditions: ["worker"], define: { VERSION: '"v7"' } });
    expect(bare.js.serviceWorker).toBeNull();
  });

  it("resolves a local sprite source against the root and leaves a remote one verbatim", async () => {
    const root = appRoot(
      `export const assetsConfig = {
        sprites: {
          local: { target: "sprites/ui.svg", sources: [{ path: "src/svg/ui", files: ["check.svg"] }] },
          remote: {
            target: "sprites/vendor.svg",
            sources: [{ path: "https://cdn.example.com/icons/", files: [{ key: "star", file: "star.svg", sha256: "${"0".repeat(64)}" }] }],
          },
        },
      };`,
    );
    const config = await loadConfig({ root });

    expect(config.sprites.local?.sources[0]?.path).toBe(join(root, "src", "svg", "ui"));
    expect(config.sprites.remote?.sources[0]?.path).toBe("https://cdn.example.com/icons/");
  });

  it("leaves an already-absolute sprite source path alone", async () => {
    const root = appRoot(
      `export const assetsConfig = { sprites: { forge: { target: "sprites/ui.svg", sources: [{ path: "/opt/forge/ui/glyphs", files: ["check.svg"] }] } } };`,
    );
    const config = await loadConfig({ root });

    expect(config.sprites.forge?.sources[0]?.path).toBe("/opt/forge/ui/glyphs");
  });

  it("resolves a cursor source and its template against the root", async () => {
    const root = appRoot(
      `export const assetsConfig = {
        cursors: {
          themes: { light: ":root" },
          sources: [{ path: "src/svg/cursors", files: ["select.svg"], template: { path: "src/svg", file: "template.svg" } }],
        },
      };`,
    );
    const config = await loadConfig({ root });

    expect(config.cursors?.sources[0]?.path).toBe(join(root, "src", "svg", "cursors"));
    expect(config.cursors?.sources[0]?.template).toEqual({ path: join(root, "src", "svg"), file: "template.svg" });
  });

  it("leaves every written path relative", async () => {
    const root = appRoot(
      `export const assetsConfig = {
        css: [{ tool: "tailwindcss", input: "src/styles/main.css", output: "css/main.css" }],
        js: { bundles: [{ entry: "src/client/main.ts", outdir: "js" }] },
        copy: [{ from: "vendor/lib.css", to: "css/lib.css" }],
        rasters: [{ from: "brand/logo.svg", to: "img/logo.png", width: 360 }],
        sprites: { ui: { target: "sprites/ui.svg", sources: [{ path: "src/svg/ui", files: ["check.svg"] }] } },
        fonts: { downloads: [{ url: "https://cdn.example.com/f.woff2", to: "fonts/f.woff2", sha256: "${"0".repeat(64)}" }] },
        marks: [{ from: "brand/logo.svg", to: "marks/letterhead.json" }],
      };`,
    );
    const config = await loadConfig({ root });

    expect(config.css[0]?.output).toBe("css/main.css");
    expect(config.js.bundles[0]?.outdir).toBe("js");
    expect(config.copy[0]?.to).toBe("css/lib.css");
    expect(config.rasters[0]?.to).toBe("img/logo.png");
    expect(config.sprites.ui?.target).toBe("sprites/ui.svg");
    expect(config.fonts.downloads[0]?.to).toBe("fonts/f.woff2");
    expect(config.marks[0]?.to).toBe("marks/letterhead.json");
  });
});
