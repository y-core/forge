import { describe, expect, it, mock } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { spawnSync } from "bun";

import { readPdfFontPack } from "../../render/pdf/fonts/pack";
import { createPdfFontSet } from "../../render/pdf/fonts/set";
import type { PdfFontPackData } from "../../render/pdf/fonts/types";
import { createPdfRenderer } from "../../render/pdf/renderer";
import type { PdfArtwork, PdfLetterhead } from "../../render/pdf/types";
import type { SpawnOptions, SpawnOutcome } from "../cli/types";
import { validateCommentBudget } from "../gate/checks/comment-budget-parse";
import { buildAll, buildAllWith, generateAssetsTypes, readEmittedManifest, structuralSignature } from "./pipeline";
import { createFakeSharp } from "./sharp.fixture";
import type { FontPackData, ResolvedConfig, ServiceWorkerRecord } from "./types";

function parseEmittedObject(source: string, opening: string): Record<string, string> {
  const start = source.indexOf(opening);
  if (start === -1) throw new Error(`generated module has no \`${opening}\` block`);
  const bodyStart = start + opening.length;
  const body = source.slice(bodyStart, source.indexOf("\n}", bodyStart));

  const out: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const match = line.match(/^\s*("(?:[^"\\]|\\.)*"):\s*("(?:[^"\\]|\\.)*"),$/);
    if (match?.[1] && match[2]) out[JSON.parse(match[1]) as string] = JSON.parse(match[2]) as string;
  }
  return out;
}

function extractUnionLine(source: string, typeName: string): string {
  const line = source.split("\n").find((candidate) => candidate.startsWith(`export type ${typeName} = `));
  if (line === undefined) throw new Error(`generated module has no \`${typeName}\` union`);
  return line;
}

const ASSET_SECURITY_LINES = [
  "  strict-transport-security: max-age=63072000; includeSubDomains; preload",
  "  x-content-type-options: nosniff",
  "  cross-origin-resource-policy: same-origin",
  "  content-security-policy: default-src 'none'; frame-ancestors 'none'; sandbox",
];

const headerRule = (path: string, cache: string): string => `${[path, `  Cache-Control: ${cache}`, ...ASSET_SECURITY_LINES].join("\n")}\n`;

const securityRule = (path: string): string => `${[path, ...ASSET_SECURITY_LINES].join("\n")}\n`;

const IMMUTABLE = "public, max-age=31536000, immutable";

const immutableRule = (path: string): string => `${path}\n  Cache-Control: ${IMMUTABLE}\n`;

const DATA_BLOCK = "const DATA: Record<string, string> = {";

function createFakeTailwind(css = "/* built css */") {
  return mock((_cmd: string, args: string[], _opts: SpawnOptions): SpawnOutcome => {
    const out = args.indexOf("-o");
    if (out !== -1) writeFileSync(args[out + 1] as string, css);
    return { status: 0 };
  });
}

describe("buildAll() — emitHeaders", () => {
  it("emits no-cache for unhashed (dev) builds", async () => {
    const tmpDir = join(tmpdir(), "forge-pipeline-emitHeaders-dev");
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });

    try {
      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: false, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      const headersPath = join(tmpDir, "public", "_headers");
      expect(existsSync(headersPath)).toBe(true);
      const body = readFileSync(headersPath, "utf-8");
      expect(body).toContain("Cache-Control: no-cache");
      expect(body).not.toContain("immutable");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses a build whose publicDir is outside the root, writing no _headers into it", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-headers-escape-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outside = join(tmpdir(), `forge-pipeline-headers-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(outside, "assets"), { recursive: true });
    mkdirSync(tmpDir, { recursive: true });

    try {
      await expect(
        buildAll(
          {
            root: tmpDir,
            paths: { sourceDir: tmpDir, publicDir: join(outside, "assets"), publicPrefix: "/assets" },
            css: [],
            js: { bundles: [], serviceWorker: null },
            copy: [],
            rasters: [],
            sprites: {},
            fonts: { downloads: [], subsets: [], emit: null },
            marks: [],
            icons: null,
            cursors: null,
            site: null,
            securityHeaders: {},
          },
          { minify: false, assetsPath: join(tmpDir, ".forge", "assets.ts") },
        ),
      ).rejects.toThrow("[forge-assets]");

      expect(existsSync(join(tmpDir, "_headers"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  const buildWithIcons = (tmpDir: string, publicPrefix: string, icons: NonNullable<ResolvedConfig["icons"]>) =>
    buildAll(
      {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir: join(tmpDir, "public", "assets"), publicPrefix },
        css: [],
        js: { bundles: [], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons,
        cursors: null,
        site: null,
        securityHeaders: {},
      },
      { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
    );

  it("refuses icons under the asset prefix, writing no _headers that would send each security header twice", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-headers-icons-overlap-"));
    try {
      const build = buildWithIcons(tmpDir, "/assets", {
        src: join(tmpDir, "logo.svg"),
        outDir: join(tmpDir, "public"),
        publicPrefix: "/assets/icons",
        lightColor: "#000",
        outputs: [{ kind: "svg", file: "favicon.svg" }],
      });

      await expect(build).rejects.toThrow(
        'icon "/assets/icons/favicon.svg" (icons.publicPrefix "/assets/icons") is inside paths.publicPrefix "/assets"',
      );
      expect(existsSync(join(tmpDir, "public", "_headers"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses a root icon output under a "/" asset prefix, writing no _headers', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-headers-icons-root-overlap-"));
    try {
      const build = buildWithIcons(tmpDir, "/", {
        src: join(tmpDir, "logo.svg"),
        outDir: join(tmpDir, "public"),
        publicPrefix: "/static",
        lightColor: "#000",
        outputs: [{ kind: "ico", file: "favicon.ico", sizes: [16], root: true }],
      });

      await expect(build).rejects.toThrow('icon "/favicon.ico" (icons.publicPrefix "/static") is inside paths.publicPrefix "/"');
      expect(existsSync(join(tmpDir, "public", "_headers"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("gives each icon its own rule, and the manifest a revalidating one", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-headers-icons-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });

    try {
      const srcPath = join(tmpDir, "logo.svg");
      writeFileSync(srcPath, `<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" fill="currentColor"/></svg>`);

      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: {
            src: srcPath,
            outDir: join(tmpDir, "public"),
            publicPrefix: "/static",
            lightColor: "#000",
            app: { name: "Demo", shortName: "Demo", backgroundColor: "#fff" },
            outputs: [
              { kind: "svg", file: "favicon.svg" },
              { kind: "ico", file: "favicon.ico", sizes: [16], root: true },
              { kind: "manifest", file: "site.webmanifest" },
            ],
          },
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe(
        [
          securityRule("/assets/*"),
          headerRule("/static/favicon.svg", "public, max-age=86400, stale-while-revalidate=604800"),
          headerRule("/favicon.ico", "public, max-age=86400, stale-while-revalidate=604800"),
          headerRule("/static/site.webmanifest", "public, max-age=0, must-revalidate"),
        ].join("\n"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const buildWithSite = async (tmpDir: string, siteOutDir: string | null): Promise<string> => {
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });
    await buildAll(
      {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
        css: [],
        js: { bundles: [], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons: null,
        cursors: null,
        site:
          siteOutDir === null
            ? null
            : {
                outDir: siteOutDir,
                config: { origin: "https://example.com", pages: ["/"], robots: { rules: [{ userAgent: "*", allow: ["/"] }], sitemap: true } },
              },
        securityHeaders: {},
      },
      { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
    );
    return readFileSync(join(tmpDir, "public", "_headers"), "utf-8");
  };

  it("gives each site file its own no-cache rule carrying the asset security headers", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-headers-site-"));
    try {
      expect(await buildWithSite(tmpDir, join(tmpDir, "public"))).toBe(
        [securityRule("/assets/*"), headerRule("/robots.txt", "no-cache"), headerRule("/sitemap.xml", "no-cache")].join("\n"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves a site outDir below the deploy root from its own path prefix", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-headers-site-nested-"));
    try {
      expect(await buildWithSite(tmpDir, join(tmpDir, "public", "seo"))).toBe(
        [securityRule("/assets/*"), headerRule("/seo/robots.txt", "no-cache"), headerRule("/seo/sitemap.xml", "no-cache")].join("\n"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses a site outDir under the asset prefix, writing no _headers that would send each security header twice", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-headers-site-overlap-"));
    try {
      const outDir = join(tmpDir, "public", "assets");
      await expect(buildWithSite(tmpDir, outDir)).rejects.toThrow(
        `site file "/assets/robots.txt" (site.outDir ${JSON.stringify(outDir)}) is inside paths.publicPrefix "/assets"`,
      );
      expect(existsSync(join(tmpDir, "public", "_headers"))).toBe(false);
      expect(existsSync(join(outDir, "robots.txt"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes no site rule without a site block", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-headers-no-site-"));
    try {
      expect(await buildWithSite(tmpDir, null)).toBe(securityRule("/assets/*"));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("claims immutable only for hashed outputs on a hashed build, never for a copied file under the same prefix", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-emitHeaders-prod-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(tmpDir, "logo.png"), "PNG");

    try {
      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [{ tool: "tailwindcss", input: "src/app.css", output: "css/app.css" }],
          js: { bundles: [], serviceWorker: null },
          copy: [{ from: join(tmpDir, "logo.png"), to: "email/logo.png" }],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
        createFakeTailwind(),
      );

      const [hashedCss] = readdirSync(join(publicDir, "css"));
      expect(hashedCss).toMatch(/^app\.[0-9a-f]{8}\.css$/);
      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe(
        [securityRule("/assets/*"), immutableRule(`/assets/css/${hashedCss}`)].join("\n"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["/static", "/static/*"],
    ["/", "/*"],
  ])("writes the asset rule for the publicPrefix %s as %s", async (publicPrefix, rule) => {
    const tmpDir = join(tmpdir(), `forge-pipeline-emitHeaders-prefix-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });

    try {
      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe(securityRule(rule));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["hashed", true],
    ["unhashed", false],
  ])("writes no asset rule for an https:// publicPrefix, whose host reads no _headers of this deploy, %s", async (_what, minify) => {
    const tmpDir = join(tmpdir(), `forge-pipeline-emitHeaders-origin-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });

    try {
      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "https://cdn.example.com" },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe("");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("derives each rule's security headers from the app's securityHeaders options", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-emitHeaders-security-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });

    try {
      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: { hsts: false, crossOriginResourcePolicy: "cross-origin" },
        },
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe(
        [
          "/assets/*",
          "  x-content-type-options: nosniff",
          "  cross-origin-resource-policy: cross-origin",
          "  content-security-policy: default-src 'none'; frame-ancestors 'none'; sandbox",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAll() — rasters", () => {
  it("writes a configured raster under publicDir, which no immutable rule covers on a hashed build", async () => {
    const sharp = createFakeSharp();
    const tmpDir = join(tmpdir(), `forge-pipeline-rasters-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });

    try {
      const from = join(tmpDir, "logo.svg");
      writeFileSync(
        from,
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 315 95" width="315" height="95"><rect width="315" height="95"/></svg>`,
      );

      await buildAllWith(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [{ from, to: "email/logo@2x.png", width: 360 }],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
        undefined,
        sharp.loadRasterizer,
      );

      const dest = join(publicDir, "email", "logo@2x.png");
      expect(existsSync(dest)).toBe(true);
      expect(sharp.runs.map((run) => run.resize)).toEqual([{ width: 360 }]);

      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe(securityRule("/assets/*"));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAll() — the remote sprite cache", () => {
  it("reads a pinned remote sprite from the cache under the config's root, not under the working directory", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-sprites-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    const svg = `<svg viewBox="0 0 16 16"><title>${tmpDir}</title><path d="M0 0h4v4H0z"/></svg>`;
    const sha256 = createHash("sha256").update(svg).digest("hex");
    const cache = join(tmpDir, "node_modules", ".cache", "forge-assets", "sprites");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, `${sha256}.svg`), svg);

    try {
      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [],
          js: { bundles: [], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {
            ui: { target: "sprites/ui.svg", sources: [{ path: "https://sprites.invalid/", files: [{ key: "arrow", file: "arrow.svg", sha256 }] }] },
          },
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      const sheets = readdirSync(join(publicDir, "sprites"));
      expect(sheets.map((sheet) => readFileSync(join(publicDir, "sprites", sheet), "utf-8"))).toEqual([
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="display:none">\n' +
          `  <symbol id="icon-arrow" viewBox="0 0 16 16"><title>${tmpDir}</title><path d="M0 0h4v4H0z"/></symbol>\n</svg>`,
      ]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAll() — generated module available to the JS bundle", () => {
  it("bundles a JS entry that imports `@assets` on a clean tree (no pre-existing module)", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-assets-import-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    const assetsModule = join(tmpDir, ".forge", "assets.ts");
    mkdirSync(join(tmpDir, "src"), { recursive: true });
    mkdirSync(publicDir, { recursive: true });

    try {
      const forgeManifest = join(process.cwd(), "src", "assets", "mod.ts");
      writeFileSync(
        join(tmpDir, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@assets": [".forge/assets.ts"], "@y-core/forge/assets": [forgeManifest] } } }),
      );
      writeFileSync(join(tmpDir, "src", "main.ts"), `import { assets } from "@assets";\nexport const path = assets.path("styles.css");\n`);

      expect(existsSync(assetsModule)).toBe(false);

      await buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
          css: [],
          js: { bundles: [{ entry: join(tmpDir, "src", "main.ts"), outdir: "js", format: "esm" }], serviceWorker: null },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { minify: false, assetsPath: assetsModule },
      );

      expect(existsSync(assetsModule)).toBe(true);
      expect(existsSync(join(publicDir, "js", "main.js"))).toBe(true);
      expect(readFileSync(assetsModule, "utf-8")).toContain("js/main.js");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

function workerApp(sw: string): string {
  const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-sw-"));
  mkdirSync(join(tmpDir, "src"), { recursive: true });
  const forgeManifest = join(process.cwd(), "src", "assets", "mod.ts");
  writeFileSync(
    join(tmpDir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@assets": [".forge/assets.ts"], "@y-core/forge/assets": [forgeManifest] } } }),
  );
  writeFileSync(join(tmpDir, "src", "sw.ts"), sw);
  writeFileSync(join(tmpDir, "app.css"), "@import 'tailwindcss';");
  return tmpDir;
}

function workerConfig(tmpDir: string, publicDir: string, js: ResolvedConfig["js"], css: ResolvedConfig["css"] = []): ResolvedConfig {
  return {
    root: tmpDir,
    paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
    css,
    js,
    copy: [],
    rasters: [],
    sprites: {},
    fonts: { downloads: [], subsets: [], emit: null },
    marks: [],
    icons: null,
    cursors: null,
    site: null,
    securityHeaders: {},
  };
}

const LOGS_PRECACHE = [
  'import { PRECACHE_URLS, PRECACHE_VERSION } from "@y-core/forge/assets/precache";',
  "console.log(JSON.stringify({ precache: PRECACHE_URLS, version: PRECACHE_VERSION }));",
].join("\n");

function runWorker(path: string): { precache: string[]; version: string } {
  return JSON.parse(spawnSync(["bun", path]).stdout.toString()) as { precache: string[]; version: string };
}

function chunkHolding(publicDir: string, marker: string): string {
  const chunks = readdirSync(join(publicDir, "js", "chunks")).filter((name) =>
    readFileSync(join(publicDir, "js", "chunks", name), "utf-8").includes(marker),
  );
  expect(chunks).toHaveLength(1);
  return chunks[0] as string;
}

describe("buildAll() — the service worker", () => {
  it("writes an unhashed sw.js at the deploy root after the manifest, precaching each entry and its static chunks but no lazy chunk", async () => {
    const tmpDir = workerApp(
      [
        'import { assets } from "@assets";',
        'import { PRECACHE_URLS } from "@y-core/forge/assets/precache";',
        'console.log(JSON.stringify({ main: assets.path("js/main.js"), admin: assets.path("js/admin.js"), precache: PRECACHE_URLS }));',
      ].join("\n"),
    );
    const publicDir = join(tmpDir, "public", "assets");
    writeFileSync(join(tmpDir, "src", "shared.ts"), 'export const shared = "SHARED_MARKER";\n');
    writeFileSync(
      join(tmpDir, "src", "main.ts"),
      'import { shared } from "./shared";\nexport const open = () => [shared, import("./editor.mount")];\n',
    );
    writeFileSync(join(tmpDir, "src", "editor.mount.ts"), 'export const editor = "EDITOR_MARKER";\n');
    writeFileSync(join(tmpDir, "src", "admin.ts"), 'import { shared } from "./shared";\nexport const admin = () => [shared, import("./audit")];\n');
    writeFileSync(join(tmpDir, "src", "audit.ts"), 'export const audit = "AUDIT_MARKER";\n');

    try {
      await buildAll(
        workerConfig(tmpDir, publicDir, {
          bundles: [
            { entry: join(tmpDir, "src", "main.ts"), outdir: "js", format: "esm", splitting: true },
            { entry: join(tmpDir, "src", "admin.ts"), outdir: "js", format: "esm", splitting: true, precache: false },
          ],
          serviceWorker: { entry: join(tmpDir, "src", "sw.ts") },
        }),
        { minify: true, assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      const worker = join(tmpDir, "public", "sw.js");
      const seen = JSON.parse(spawnSync(["bun", worker]).stdout.toString()) as { main: string; admin: string; precache: string[] };

      expect(seen.main).toMatch(/^\/assets\/js\/main-[A-Z0-9]+\.js$/);
      expect(seen.admin).toMatch(/^\/assets\/js\/admin-[A-Z0-9]+\.js$/);
      expect(seen.precache).toEqual([`/assets/js/chunks/${chunkHolding(publicDir, "SHARED_MARKER")}`, seen.main]);
      expect(chunkHolding(publicDir, "EDITOR_MARKER")).toMatch(/^editor\.mount-[A-Z0-9]+\.js$/);
      expect(chunkHolding(publicDir, "AUDIT_MARKER")).toMatch(/^audit-[A-Z0-9]+\.js$/);
      expect(existsSync(join(publicDir, "sw.js"))).toBe(false);
      expect(readFileSync(join(tmpDir, "public", "_headers"), "utf-8")).toBe(
        [securityRule("/assets/*"), immutableRule(seen.main), immutableRule(seen.admin), immutableRule("/assets/js/chunks/*")].join("\n"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes a different sw.js for an unhashed build whose CSS changed by one byte, with the same URLs under a new version", async () => {
    const tmpDir = workerApp(LOGS_PRECACHE);
    const publicDir = join(tmpDir, "public", "assets");
    const worker = join(tmpDir, "public", "sw.js");
    const config = workerConfig(tmpDir, publicDir, { bundles: [], serviceWorker: { entry: join(tmpDir, "src", "sw.ts") } }, [
      { tool: "tailwindcss", input: join(tmpDir, "app.css"), output: "css/main.css" },
    ]);
    const build = async (css: string) => {
      const spawn = createFakeTailwind(css);
      await buildAll(config, { minify: false, assetsPath: join(tmpDir, ".forge", "assets.ts") }, spawn);
      return { source: readFileSync(worker, "utf-8"), seen: runWorker(worker) };
    };

    try {
      const before = await build("a{color:#000}");
      const after = await build("a{color:#001}");

      expect(after.seen.precache).toEqual(["/assets/css/main.css"]);
      expect(after.seen.precache).toEqual(before.seen.precache);
      expect(after.seen.version).not.toBe(before.seen.version);
      expect(after.source).not.toBe(before.source);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes a byte-identical sw.js on every rebuild of an unchanged tree, when publicDir is the deploy root the worker sits in", async () => {
    const tmpDir = workerApp(LOGS_PRECACHE);
    const publicDir = join(tmpDir, "public");
    const worker = join(publicDir, "sw.js");
    const config = workerConfig(tmpDir, publicDir, { bundles: [], serviceWorker: { entry: join(tmpDir, "src", "sw.ts") } }, [
      { tool: "tailwindcss", input: join(tmpDir, "app.css"), output: "css/main.css" },
    ]);
    const spawn = createFakeTailwind("a{color:#000}");

    try {
      const builds: string[] = [];
      for (let run = 0; run < 3; run++) {
        await buildAll(config, { minify: false, assetsPath: join(tmpDir, ".forge", "assets.ts") }, spawn);
        builds.push(readFileSync(worker, "utf-8"));
      }

      expect(readdirSync(publicDir).sort()).toEqual(["_headers", "css", "sw.js"]);
      expect(builds[1]).toBe(builds[0] as string);
      expect(builds[2]).toBe(builds[0] as string);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("records the entry, the digest of sw.js and of every file its bundle read beside the generated module, the virtual precache module aside", async () => {
    const tmpDir = workerApp(`import { assets } from "@assets";\nimport { prune } from "./prune";\n${LOGS_PRECACHE}\nprune(assets);\n`);
    writeFileSync(join(tmpDir, "src", "prune.ts"), "export const prune = (value: unknown) => value;\n");
    const digest = (path: string) =>
      createHash("sha256")
        .update(readFileSync(join(tmpDir, path)))
        .digest("hex");

    try {
      await buildAll(
        workerConfig(tmpDir, join(tmpDir, "public", "assets"), { bundles: [], serviceWorker: { entry: join(tmpDir, "src", "sw.ts") } }),
        { assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      const record = JSON.parse(readFileSync(join(tmpDir, ".forge", "sw.inputs.json"), "utf-8")) as ServiceWorkerRecord;
      const local = Object.entries(record.inputs).filter(([path]) => !path.startsWith("../"));

      expect([record.entry, record.worker, record.sha256]).toEqual(["src/sw.ts", "public/sw.js", digest("public/sw.js")]);
      expect(local).toEqual([".forge/assets.ts", "src/prune.ts", "src/sw.ts"].map((path) => [path, digest(path)]));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("deletes the sw.js an earlier build wrote once the config drops js.serviceWorker", async () => {
    const tmpDir = workerApp(LOGS_PRECACHE);
    const publicDir = join(tmpDir, "public", "assets");
    const worker = join(tmpDir, "public", "sw.js");
    const assetsPath = join(tmpDir, ".forge", "assets.ts");

    try {
      await buildAll(workerConfig(tmpDir, publicDir, { bundles: [], serviceWorker: { entry: join(tmpDir, "src", "sw.ts") } }), { assetsPath });
      expect([existsSync(worker), existsSync(join(tmpDir, ".forge", "sw.inputs.json"))]).toEqual([true, true]);

      await buildAll(workerConfig(tmpDir, publicDir, { bundles: [], serviceWorker: null }), { assetsPath });

      expect(existsSync(worker)).toBe(false);
      expect(existsSync(join(tmpDir, ".forge", "sw.inputs.json"))).toBe(false);
      expect(existsSync(join(tmpDir, "public", "_headers"))).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("deletes a stale record beside the generated module a build with no worker writes, leaving a hand-written sw.js it never recorded", async () => {
    const tmpDir = workerApp(LOGS_PRECACHE);
    const record = join(tmpDir, "gen", "sw.inputs.json");
    const handWritten = "self.addEventListener('fetch', () => {});\n";
    mkdirSync(join(tmpDir, "gen"), { recursive: true });
    mkdirSync(join(tmpDir, "public"), { recursive: true });
    writeFileSync(record, JSON.stringify({ entry: "src/sw.ts", worker: "public/sw.js", sha256: "0", inputs: {} }));
    writeFileSync(join(tmpDir, "public", "sw.js"), handWritten);

    try {
      await buildAll(workerConfig(tmpDir, join(tmpDir, "public", "assets"), { bundles: [], serviceWorker: null }), {
        assetsPath: join(tmpDir, "gen", "assets.ts"),
      });

      expect([existsSync(join(tmpDir, "gen", "assets.ts")), existsSync(record), readFileSync(join(tmpDir, "public", "sw.js"), "utf-8")]).toEqual([
        true,
        false,
        handWritten,
      ]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("leaves a hand-written sw.js at the deploy root when no service worker is configured", async () => {
    const tmpDir = workerApp(LOGS_PRECACHE);
    const publicDir = join(tmpDir, "public", "assets");
    const foreign = "self.addEventListener('fetch', () => {});\n";
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(tmpDir, "public", "sw.js"), foreign);

    try {
      await buildAll(workerConfig(tmpDir, publicDir, { bundles: [], serviceWorker: null }), { assetsPath: join(tmpDir, ".forge", "assets.ts") });

      expect(readFileSync(join(tmpDir, "public", "sw.js"), "utf-8")).toBe(foreign);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAll() — a service worker under the root prefix", () => {
  it("refuses a publicPrefix of / before building anything, since the asset rule would give /sw.js the asset CSP", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-pipeline-sw-root-"));
    const publicDir = join(tmpDir, "public");
    try {
      const build = buildAll(
        {
          root: tmpDir,
          paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/" },
          css: [],
          js: { bundles: [], serviceWorker: { entry: join(tmpDir, "sw.ts") } },
          copy: [],
          rasters: [],
          sprites: {},
          fonts: { downloads: [], subsets: [], emit: null },
          marks: [],
          icons: null,
          cursors: null,
          site: null,
          securityHeaders: {},
        },
        { assetsPath: join(tmpDir, ".forge", "assets.ts") },
      );

      await expect(build).rejects.toThrow(
        'js.serviceWorker needs a publicPrefix other than "/", or the asset rule in _headers would give /sw.js the asset CSP, under which it can fetch nothing',
      );
      expect(existsSync(publicDir)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("generateAssetsTypes() — no drift from the real build", () => {
  it("emits the same manifest keys and the same icon-name union as buildAll", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-types-drift-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    const svgDir = join(tmpDir, "svg");
    const builtModule = join(tmpDir, "built.ts");
    const typesModule = join(tmpDir, "types.ts");
    mkdirSync(join(tmpDir, "src"), { recursive: true });
    mkdirSync(svgDir, { recursive: true });
    mkdirSync(publicDir, { recursive: true });

    const spawn = createFakeTailwind();
    try {
      writeFileSync(join(svgDir, "arrow-right.svg"), `<svg viewBox="0 0 16 16"><path d="M0 0h4v4H0z"/></svg>`);
      writeFileSync(join(svgDir, "x-mark.svg"), `<svg viewBox="0 0 20 20"><path d="M0 0h4v4H0z"/></svg>`);
      writeFileSync(join(tmpDir, "src", "main.ts"), `export const x = 1;\n`);

      const config = {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
        css: [{ tool: "tailwindcss", input: join(tmpDir, "app.css"), output: "styles.css" }],
        js: { bundles: [{ entry: join(tmpDir, "src", "main.ts"), outdir: "js", format: "esm" }], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {
          ui: { target: "sprites/ui.svg", sources: [{ path: svgDir, files: ["arrow-right.svg"] }] },
          brand: { target: "sprites/brand.svg", prefix: "glyph-", sources: [{ path: svgDir, files: [{ key: "close", file: "x-mark.svg" }] }] },
        },
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons: null,
        cursors: null,
        site: null,
        securityHeaders: {},
      } satisfies ResolvedConfig;

      await buildAll(config, { minify: true, assetsPath: builtModule }, spawn);
      await generateAssetsTypes(config, { assetsPath: typesModule });

      const built = readFileSync(builtModule, "utf-8");
      const types = readFileSync(typesModule, "utf-8");

      const builtData = parseEmittedObject(built, DATA_BLOCK);
      const typesData = parseEmittedObject(types, DATA_BLOCK);
      const builtUi = parseEmittedObject(built, "const UI_META = {");
      const typesUi = parseEmittedObject(types, "const UI_META = {");
      const builtBrand = parseEmittedObject(built, "const BRAND_META = {");
      const typesBrand = parseEmittedObject(types, "const BRAND_META = {");

      expect(Object.keys(builtData).sort()).toEqual(["js/main.js", "sprites/brand.svg", "sprites/ui.svg", "styles.css"]);
      expect(Object.keys(builtUi)).toEqual(["icon-arrow-right"]);
      expect(Object.keys(builtBrand)).toEqual(["glyph-close"]);

      expect(Object.keys(typesData).sort()).toEqual(Object.keys(builtData).sort());
      expect(Object.keys(typesUi).sort()).toEqual(Object.keys(builtUi).sort());
      expect(Object.keys(typesBrand).sort()).toEqual(Object.keys(builtBrand).sort());

      expect(builtData["styles.css"]).toMatch(/^styles\.[0-9a-f]{8}\.css$/);
      expect(typesData["styles.css"]).toBe("styles.css");
      expect(builtUi["icon-arrow-right"]).toBe("0 0 16 16");
      expect(typesUi["icon-arrow-right"]).toBe("");
      expect(builtBrand["glyph-close"]).toBe("0 0 20 20");
      expect(typesBrand["glyph-close"]).toBe("");

      expect(extractUnionLine(built, "UiIconName")).toBe(`export type UiIconName = "arrow-right";`);
      expect(extractUnionLine(built, "BrandIconName")).toBe(`export type BrandIconName = "close";`);
      expect(extractUnionLine(types, "UiIconName")).toBe(extractUnionLine(built, "UiIconName"));
      expect(extractUnionLine(types, "BrandIconName")).toBe(extractUnionLine(built, "BrandIconName"));

      expect(types).toContain(`export const UiIcon = createIcon(assets.path("sprites/ui.svg"), UI_META, "icon-");`);
      expect(types).toContain(`export const BrandIcon = createIcon(assets.path("sprites/brand.svg"), BRAND_META, "glyph-");`);
      expect(types).toContain(`createManifest(DATA, "/assets")`);
      expect(types).toContain("TYPES ONLY");
      expect(built).not.toContain("TYPES ONLY");
      expect(validateCommentBudget("src/assets.ts", types)).toEqual([]);
      expect(validateCommentBudget("src/assets.ts", built)).toEqual([]);
      expect(structuralSignature(built)).toBe(structuralSignature(types));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("generateAssetsTypes() — never clobbers a build artifact", () => {
  function scaffold(label: string): { tmpDir: string; config: ResolvedConfig; assetsPath: string } {
    const tmpDir = join(tmpdir(), `forge-pipeline-guard-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    const svgDir = join(tmpDir, "svg");
    mkdirSync(join(tmpDir, "src"), { recursive: true });
    mkdirSync(svgDir, { recursive: true });
    mkdirSync(publicDir, { recursive: true });

    writeFileSync(join(svgDir, "arrow-right.svg"), `<svg viewBox="0 0 16 16"><path d="M0 0h4v4H0z"/></svg>`);
    writeFileSync(join(tmpDir, "src", "main.ts"), `export const x = 1;\n`);

    return {
      tmpDir,
      assetsPath: join(tmpDir, ".forge", "assets.ts"),
      config: {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
        css: [{ tool: "tailwindcss", input: join(tmpDir, "app.css"), output: "styles.css" }],
        js: { bundles: [{ entry: join(tmpDir, "src", "main.ts"), outdir: "js", format: "esm" }], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: { ui: { target: "sprites/ui.svg", sources: [{ path: svgDir, files: ["arrow-right.svg"] }] } },
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons: null,
        cursors: null,
        site: null,
        securityHeaders: {},
      },
    };
  }

  it("keeps the hashed build artifact byte-for-byte when both commands share one path", async () => {
    const { tmpDir, config, assetsPath } = scaffold("hashed");
    const spawn = createFakeTailwind();
    try {
      await buildAll(config, { minify: true, assetsPath }, spawn);
      const built = readFileSync(assetsPath, "utf-8");
      expect(parseEmittedObject(built, DATA_BLOCK)["js/main.js"]).toMatch(/^js\/main-[A-Z0-9]+\.js$/);

      expect(await generateAssetsTypes(config, { assetsPath })).toBe("kept-build-artifact");
      expect(readFileSync(assetsPath, "utf-8")).toBe(built);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes the default path under the config's root, not the working directory", async () => {
    const { tmpDir, config } = scaffold("default-path");
    try {
      expect(await generateAssetsTypes(config)).toBe("written");
      expect(existsSync(join(tmpDir, ".forge", "assets.ts"))).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps an unhashed build artifact too", async () => {
    const { tmpDir, config, assetsPath } = scaffold("unhashed");
    const spawn = createFakeTailwind();
    try {
      await buildAll(config, { minify: false, assetsPath }, spawn);
      const built = readFileSync(assetsPath, "utf-8");

      expect(await generateAssetsTypes(config, { assetsPath })).toBe("kept-build-artifact");
      expect(readFileSync(assetsPath, "utf-8")).toBe(built);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rewrites a build artifact whose shape no longer fits the config", async () => {
    const { tmpDir, config, assetsPath } = scaffold("stale");
    const spawn = createFakeTailwind();
    try {
      await buildAll(config, { minify: true, assetsPath }, spawn);
      writeFileSync(join(tmpDir, "src", "admin.ts"), `export const y = 2;\n`);
      const grown: ResolvedConfig = {
        ...config,
        js: { bundles: [...config.js.bundles, { entry: join(tmpDir, "src", "admin.ts"), outdir: "js", format: "esm" }], serviceWorker: null },
      };

      expect(await generateAssetsTypes(grown, { assetsPath })).toBe("written");
      const rewritten = readFileSync(assetsPath, "utf-8");
      expect(rewritten.startsWith("// AUTO-GENERATED by `forge assets gen types`")).toBe(true);
      expect(parseEmittedObject(rewritten, DATA_BLOCK)["js/admin.js"]).toBe("js/admin.js");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes when no module exists, and rewrites an existing types artifact", async () => {
    const { tmpDir, config, assetsPath } = scaffold("absent");
    try {
      expect(existsSync(assetsPath)).toBe(false);
      expect(await generateAssetsTypes(config, { assetsPath })).toBe("written");
      expect(await generateAssetsTypes(config, { assetsPath })).toBe("written");
      expect(readFileSync(assetsPath, "utf-8")).toContain("TYPES ONLY");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("leaves a byte-identical module unwritten, so its mtime does not move", async () => {
    const { tmpDir, config, assetsPath } = scaffold("unchanged");
    try {
      await generateAssetsTypes(config, { assetsPath });
      const past = new Date("2020-01-01T00:00:00Z");
      utimesSync(assetsPath, past, past);

      expect(await generateAssetsTypes(config, { assetsPath })).toBe("written");
      expect(statSync(assetsPath).mtimeMs).toBe(past.getTime());
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("structuralSignature()", () => {
  const module = [
    "// AUTO-GENERATED by @y-core/forge assets build — do not edit.",
    `import { createManifest } from "@y-core/forge/assets";`,
    "",
    "const DATA: Record<string, string> = {",
    `  "styles.css": "styles.abc12345.css",`, // warden-allow forge-assets-test-logical-name — a hashed manifest module the test hands `structuralSignature`
    "};",
    "",
    `export const assets = createManifest(DATA, "/assets");`,
    "",
  ].join("\n");

  it("ignores values and the header, so a hashed and an identity module agree", () => {
    const types = module
      .replace("// AUTO-GENERATED by @y-core/forge assets build — do not edit.", "// a\n// b\n// c")
      .replace("styles.abc12345.css", "styles.css"); // warden-allow forge-assets-test-logical-name — a hashed manifest module the test hands `structuralSignature`
    expect(structuralSignature(types)).toBe(structuralSignature(module));
  });

  it("differs when a manifest key is added", () => {
    const grown = module.replace(
      `  "styles.css": "styles.abc12345.css",\n`, // warden-allow forge-assets-test-logical-name — a hashed manifest module the test hands `structuralSignature`
      `  "styles.css": "styles.abc12345.css",\n  "js/main.js": "js/main.js",\n`, // warden-allow forge-assets-test-logical-name — a hashed manifest module the test hands `structuralSignature`
    );
    expect(structuralSignature(grown)).not.toBe(structuralSignature(module));
  });

  it("differs when the public prefix changes", () => {
    expect(structuralSignature(module.replace(`"/assets"`, `"/static"`))).not.toBe(structuralSignature(module));
  });

  it("differs when a glyph is added", () => {
    const withGlyph = `${module}\nconst UI_META = {\n  "icon-a": "0 0 16 16",\n} as const;\n`;
    const withTwo = `${module}\nconst UI_META = {\n  "icon-a": "0 0 16 16",\n  "icon-b": "0 0 16 16",\n} as const;\n`;
    expect(structuralSignature(withTwo)).not.toBe(structuralSignature(withGlyph));
  });
});

describe("readEmittedManifest()", () => {
  function scaffold(label: string): { tmpDir: string; config: ResolvedConfig; assetsPath: string } {
    const tmpDir = join(tmpdir(), `forge-pipeline-read-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(tmpDir, "src"), { recursive: true });
    mkdirSync(join(tmpDir, "public", "assets"), { recursive: true });
    writeFileSync(join(tmpDir, "src", "main.ts"), `export const x = 1;\n`);

    return {
      tmpDir,
      assetsPath: join(tmpDir, ".forge", "assets.ts"),
      config: {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir: join(tmpDir, "public", "assets"), publicPrefix: "/assets" },
        css: [{ tool: "tailwindcss", input: join(tmpDir, "app.css"), output: "styles.css" }],
        js: { bundles: [{ entry: join(tmpDir, "src", "main.ts"), outdir: "js", format: "esm" }], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons: null,
        cursors: null,
        site: null,
        securityHeaders: {},
      },
    };
  }

  it("reports a build artifact as not types-only, with its hashed values", async () => {
    const { tmpDir, config, assetsPath } = scaffold("build");
    const spawn = createFakeTailwind();
    try {
      await buildAll(config, { minify: true, assetsPath }, spawn);
      const read = readEmittedManifest(readFileSync(assetsPath, "utf-8"));
      if (!read.ok) throw new Error(read.error);

      expect(read.data.typesOnly).toBe(false);
      expect(read.data.data?.["js/main.js"]).toMatch(/^js\/main-[A-Z0-9]+\.js$/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports a types artifact as types-only, with identity values", async () => {
    const { tmpDir, config, assetsPath } = scaffold("types");
    try {
      await generateAssetsTypes(config, { assetsPath });
      const read = readEmittedManifest(readFileSync(assetsPath, "utf-8"));
      if (!read.ok) throw new Error(read.error);

      expect(read.data.typesOnly).toBe(true);
      expect(read.data.data).toEqual({ "styles.css": "styles.css", "js/main.js": "js/main.js" });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("tells a module with no DATA block apart from one whose block is empty", () => {
    expect(readEmittedManifest(`export const assets = {};\n`)).toEqual({ ok: true, data: { typesOnly: false, data: null } });
    expect(readEmittedManifest(`const DATA: Record<string, string> = {\n\n};\n`)).toEqual({ ok: true, data: { typesOnly: false, data: {} } });
  });

  it("refuses a `DATA` line that reads as no entry, rather than dropping it", () => {
    const module = `const DATA: Record<string, string> = {\n  "a.js": "/assets/a.1.js",\n  "app.js": "/assets/app.abc.js"\n};\n`;

    expect(readEmittedManifest(module)).toEqual({
      ok: false,
      error: 'the `DATA` line `"app.js": "/assets/app.abc.js"` is not an entry the build writes',
    });
  });
});

describe("generateAssetsTypes() — glyph-name union", () => {
  function typesConfig(tmpDir: string, sprites: ResolvedConfig["sprites"]): ResolvedConfig {
    return {
      root: tmpDir,
      paths: { sourceDir: tmpDir, publicDir: join(tmpDir, "public", "assets"), publicPrefix: "/assets" },
      css: [],
      js: { bundles: [], serviceWorker: null },
      copy: [],
      rasters: [],
      sprites,
      fonts: { downloads: [], subsets: [], emit: null },
      marks: [],
      icons: null,
      cursors: null,
      site: null,
      securityHeaders: {},
    };
  }

  async function emitTypes(label: string, sprites: ResolvedConfig["sprites"], assert: (source: string) => void): Promise<void> {
    const tmpDir = join(tmpdir(), `forge-pipeline-union-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const typesModule = join(tmpDir, "assets.ts");
    mkdirSync(tmpDir, { recursive: true });
    try {
      await generateAssetsTypes(typesConfig(tmpDir, sprites), { assetsPath: typesModule });
      assert(readFileSync(typesModule, "utf-8"));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  it("emits one member per glyph in config order with the default `icon-` prefix stripped", async () => {
    await emitTypes(
      "default-prefix",
      { ui: { target: "sprites/ui.svg", sources: [{ path: "svg", files: ["spinner.svg", "chevron-down.svg"] }] } },
      (source) => {
        expect(extractUnionLine(source, "UiIconName")).toBe(`export type UiIconName = "spinner" | "chevron-down";`);
      },
    );
  });

  it("strips a custom prefix rather than the default", async () => {
    await emitTypes(
      "custom-prefix",
      {
        brand: {
          target: "sprites/brand.svg",
          prefix: "glyph-",
          sources: [{ path: "svg", files: [{ key: "close", file: "x-mark.svg" }, "icon-badge.svg"] }],
        },
      },
      (source) => {
        expect(extractUnionLine(source, "BrandIconName")).toBe(`export type BrandIconName = "close" | "icon-badge";`);
      },
    );
  });

  it("emits `never` for a group whose sources contribute no glyph", async () => {
    await emitTypes("empty-meta", { ui: { target: "sprites/ui.svg", sources: [] } }, (source) => {
      expect(extractUnionLine(source, "UiIconName")).toBe("export type UiIconName = never;");
    });
  });
});

describe("generateAssetsTypes() — ICON_LINKS", () => {
  it("emits the head links from the icons config, with no sharp and no icon files on disk", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-icon-links-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const typesModule = join(tmpDir, "assets.ts");
    mkdirSync(tmpDir, { recursive: true });

    try {
      const config = {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir: join(tmpDir, "public", "assets"), publicPrefix: "/assets" },
        css: [],
        js: { bundles: [], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons: {
          src: join(tmpDir, "logo.svg"),
          outDir: join(tmpDir, "public"),
          publicPrefix: "/static",
          lightColor: "#000",
          outputs: [
            { kind: "ico", file: "favicon.ico", sizes: [16, 32, 48], root: true },
            { kind: "svg", file: "favicon.svg" },
            { kind: "manifest", file: "site.webmanifest" },
          ],
        },
        site: null,
        securityHeaders: {},
        cursors: null,
      } satisfies ResolvedConfig;

      await generateAssetsTypes(config, { assetsPath: typesModule });

      const source = readFileSync(typesModule, "utf-8");
      expect(source).toContain(`import type { IconLink } from "@y-core/forge/assets";`);
      expect(source).toContain(`export const ICON_LINKS: ReadonlyArray<IconLink> = [`);
      expect(source).toContain(`{"rel":"icon","href":"/favicon.ico","sizes":"16x16 32x32 48x48"},`);
      expect(source).toContain(`{"rel":"icon","href":"/static/favicon.svg","type":"image/svg+xml"},`);
      expect(source).toContain(`{"rel":"manifest","href":"/static/site.webmanifest"},`);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits no ICON_LINKS block and no IconLink import when the config declares no icons", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-no-icons-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const typesModule = join(tmpDir, "assets.ts");
    mkdirSync(tmpDir, { recursive: true });

    try {
      const config = {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir: join(tmpDir, "public", "assets"), publicPrefix: "/assets" },
        css: [],
        js: { bundles: [], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets: [], emit: null },
        marks: [],
        icons: null,
        site: null,
        securityHeaders: {},
        cursors: null,
      } satisfies ResolvedConfig;

      await generateAssetsTypes(config, { assetsPath: typesModule });

      const source = readFileSync(typesModule, "utf-8");
      expect(source).not.toContain("ICON_LINKS");
      expect(source).not.toContain("IconLink");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("generateAssetsTypes() — derives from config alone", () => {
  it("emits with no tailwind, no esbuild, no sharp and no network, against sources that do not exist", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-types-only-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    const missing = join(tmpDir, "does-not-exist");
    const typesModule = join(tmpDir, "assets.ts");
    mkdirSync(tmpDir, { recursive: true });

    try {
      const config = {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/static" },
        css: [{ tool: "tailwindcss", input: join(missing, "app.css"), output: "styles.css" }],
        js: { bundles: [{ entry: join(missing, "main.ts"), outdir: "js", format: "esm" }], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {
          ui: {
            target: "sprites/ui.svg",
            sources: [
              { path: "https://example.invalid/icons/", files: [{ key: "spinner", file: "spinner.svg", sha256: "a".repeat(64) }] },
              { path: missing, files: ["chevron-down.svg"] },
            ],
          },
        },
        fonts: {
          downloads: [{ url: "https://example.invalid/inter.woff2", to: "fonts/inter.woff2", sha256: "a".repeat(64) }],
          subsets: [],
          emit: null,
        },
        marks: [],
        icons: null,
        site: null,
        securityHeaders: {},
        cursors: {
          themes: { light: ":root", dark: ".dark" },
          sources: [{ path: missing, files: ["pointer.svg"], template: { path: missing, file: "wrapper.svg" } }],
        },
      } satisfies ResolvedConfig;

      await generateAssetsTypes(config, { assetsPath: typesModule });

      const source = readFileSync(typesModule, "utf-8");
      expect(Object.keys(parseEmittedObject(source, DATA_BLOCK)).sort()).toEqual(["js/main.js", "sprites/ui.svg", "styles.css"]);
      expect(Object.keys(parseEmittedObject(source, "const UI_META = {")).sort()).toEqual(["icon-chevron-down", "icon-spinner"]);
      expect(source).toContain("export const CURSOR_BAKES");
      expect(source).toContain(`"pointer": {`);
      expect(source).toContain(`"light": "",`);
      expect(source).toContain(`"dark": "",`);

      expect(existsSync(publicDir)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAll() / generateAssetsTypes() — cursors with no stylesheet", () => {
  const REFUSAL = "[forge-assets] cursors bake against a stylesheet's tokens, and none is declared — set cursors.css, or declare a css build";

  function config(tmpDir: string): ResolvedConfig {
    return {
      root: tmpDir,
      paths: { sourceDir: tmpDir, publicDir: join(tmpDir, "public", "assets"), publicPrefix: "/assets" },
      css: [],
      js: { bundles: [], serviceWorker: null },
      copy: [],
      rasters: [],
      sprites: {},
      fonts: { downloads: [], subsets: [], emit: null },
      marks: [],
      icons: null,
      cursors: { themes: { light: ":root" }, sources: [{ path: tmpDir, files: ["pointer.svg"], template: { path: tmpDir, file: "wrapper.svg" } }] },
      site: null,
      securityHeaders: {},
    };
  }

  it("refuses the config in both, rather than a build that drops CURSOR_BAKES the types module declares", async () => {
    const tmpDir = join(tmpdir(), `forge-pipeline-cursors-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const assetsPath = join(tmpDir, ".forge", "assets.ts");
      await expect(buildAll(config(tmpDir), { minify: false, assetsPath })).rejects.toThrow(REFUSAL);
      await expect(generateAssetsTypes(config(tmpDir), { assetsPath })).rejects.toThrow(REFUSAL);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAll() — the mark conversion stage", () => {
  const FIXTURE = resolve(import.meta.dir, "../../../tests/fixtures/mark/mark.svg");

  async function build(marks: ResolvedConfig["marks"]): Promise<string> {
    const tmpDir = join(tmpdir(), `forge-pipeline-marks-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });
    mkdirSync(join(tmpDir, "brand"), { recursive: true });
    writeFileSync(join(tmpDir, "brand", "mark.svg"), readFileSync(FIXTURE, "utf-8"));
    await buildAll(
      {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
        css: [],
        js: { bundles: [], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets: [], emit: null },
        marks,
        icons: null,
        cursors: null,
        site: null,
        securityHeaders: {},
      },
      { minify: false, assetsPath: join(tmpDir, ".forge", "assets.ts") },
    );
    return publicDir;
  }

  const CONFIGURED: ResolvedConfig["marks"] = [{ from: "brand/mark.svg", to: "marks/letterhead.json" }];

  it("writes the artifact when a mark is configured", async () => {
    const publicDir = await build(CONFIGURED);
    try {
      expect(existsSync(join(publicDir, "marks", "letterhead.json"))).toBe(true);
    } finally {
      rmSync(join(publicDir, "..", ".."), { recursive: true, force: true });
    }
  });

  it("writes nothing when no mark is configured, so the stage is the guard it looks like", async () => {
    const publicDir = await build([]);
    try {
      expect(existsSync(join(publicDir, "marks"))).toBe(false);
    } finally {
      rmSync(join(publicDir, "..", ".."), { recursive: true, force: true });
    }
  });

  it("produces an artifact the engine renders as a letterhead's mark", async () => {
    const publicDir = await build(CONFIGURED);
    try {
      const mark = JSON.parse(readFileSync(join(publicDir, "marks", "letterhead.json"), "utf-8")) as PdfArtwork;
      const plain = { name: "Meridian", tagline: "Practice", email: "a@b.example", phone: "+27 21 555 0143" };
      const fills = async (letterhead: PdfLetterhead): Promise<number> => {
        const rendered = await createPdfRenderer({ compress: false }).render({ title: "Declaration", letterhead, content: [] });
        if (!rendered.ok) throw new Error(rendered.error.message);
        return [...new TextDecoder("latin1").decode(rendered.data).matchAll(/ f\n/g)].length;
      };
      expect(mark.paths.length).toBeGreaterThan(0);
      expect((await fills({ ...plain, mark })) - (await fills(plain))).toBe(mark.paths.length);
    } finally {
      rmSync(join(publicDir, "..", ".."), { recursive: true, force: true });
    }
  });
});

describe("buildAll() — the font subset stage", () => {
  const SOURCE = "node_modules/@expo-google-fonts/oswald/400Regular/Oswald_400Regular.ttf";

  async function build(subsets: ResolvedConfig["fonts"]["subsets"]): Promise<string> {
    const tmpDir = join(tmpdir(), `forge-pipeline-fonts-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public", "assets");
    mkdirSync(publicDir, { recursive: true });
    await buildAll(
      {
        root: tmpDir,
        paths: { sourceDir: tmpDir, publicDir, publicPrefix: "/assets" },
        css: [],
        js: { bundles: [], serviceWorker: null },
        copy: [],
        rasters: [],
        sprites: {},
        fonts: { downloads: [], subsets, emit: null },
        marks: [],
        icons: null,
        cursors: null,
        site: null,
        securityHeaders: {},
      },
      { minify: false, assetsPath: join(tmpDir, ".forge", "assets.ts") },
    );
    return publicDir;
  }

  it("writes the subset face and packs.json when a subset is configured", async () => {
    const publicDir = await build([
      { family: "Oswald", from: SOURCE, to: "fonts/oswald-400.ttf", covering: "Declaration of interest", weight: 400 },
    ]);
    try {
      expect(existsSync(join(publicDir, "fonts", "oswald-400.ttf"))).toBe(true);
      const packs = join(publicDir, "fonts", "packs.json");
      expect(existsSync(packs)).toBe(true);
      expect(readFileSync(packs, "utf-8").endsWith("\n")).toBe(true);
    } finally {
      rmSync(join(publicDir, "..", ".."), { recursive: true, force: true });
    }
  });

  it("writes neither when no subset is configured, so the stage is the guard it looks like", async () => {
    const publicDir = await build([]);
    try {
      expect(existsSync(join(publicDir, "fonts", "packs.json"))).toBe(false);
    } finally {
      rmSync(join(publicDir, "..", ".."), { recursive: true, force: true });
    }
  });

  it("declares the pack it builds as one the engine's reader accepts", () => {
    const fits: FontPackData extends PdfFontPackData ? true : false = true;
    expect(fits).toBe(true);
  });

  it("produces a packs.json the engine resolves a face from", async () => {
    const publicDir = await build([
      { family: "Oswald", from: SOURCE, to: "fonts/oswald-400.ttf", covering: "Declaration", weight: 400 },
      { family: "Oswald", from: SOURCE, to: "fonts/oswald-700.ttf", covering: "Declaration", weight: 700 },
    ]);
    try {
      const written: unknown[] = JSON.parse(readFileSync(join(publicDir, "fonts", "packs.json"), "utf-8"));
      const packs = written.map((pack) => {
        const read = readPdfFontPack(pack, (path) => new Uint8Array(readFileSync(join(publicDir, path))));
        if (!read.ok) throw new Error(read.error.message);
        return read.data;
      });
      const set = createPdfFontSet(packs);
      expect(set.families).toEqual(["Oswald"]);
      const bold = set.match({ family: "Oswald", weight: 700 });
      expect(bold.ok).toBe(true);
      if (!bold.ok) return;
      expect(bold.data.weight).toBe(700);
      expect(bold.data.metrics.advances.get("D".codePointAt(0) ?? 0)).toBeGreaterThan(0);
      expect(bold.data.sfnt?.length).toBeGreaterThan(0);
    } finally {
      rmSync(join(publicDir, "..", ".."), { recursive: true, force: true });
    }
  });
});

describe("buildAll() / generateAssetsTypes() — the emitted faces module", () => {
  const REGULAR = "node_modules/@expo-google-fonts/oswald/400Regular/Oswald_400Regular.ttf";
  const BOLD = "node_modules/@expo-google-fonts/oswald/700Bold/Oswald_700Bold.ttf";

  function configOf(root: string): ResolvedConfig {
    return {
      root,
      paths: { sourceDir: root, publicDir: join(root, "public", "assets"), publicPrefix: "/assets" },
      css: [],
      js: { bundles: [], serviceWorker: null },
      copy: [],
      rasters: [],
      sprites: {},
      fonts: {
        downloads: [],
        subsets: [
          { family: "Oswald", from: REGULAR, to: "fonts/oswald-400.ttf", covering: "Declaration", weight: 400 },
          { family: "Oswald", from: BOLD, to: "fonts/oswald-700.ttf", covering: "Declaration", weight: 700 },
        ],
        emit: {
          to: ".forge/faces.ts",
          faces: { Oswald: { "400": "oswald", "700": "oswald-bold" } },
          defaults: { regular: "oswald", bold: "oswald-bold" },
        },
      },
      marks: [],
      icons: null,
      cursors: null,
      site: null,
      securityHeaders: {},
    };
  }

  function tmpRoot(): string {
    const root = join(tmpdir(), `forge-pipeline-faces-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(root, "public", "assets"), { recursive: true });
    return root;
  }

  it("emits byte-identical modules from a build and from `gen types`", async () => {
    const built = tmpRoot();
    const typed = tmpRoot();
    try {
      await buildAll(configOf(built), { minify: false, assetsPath: join(built, ".forge", "assets.ts") });
      await generateAssetsTypes(configOf(typed), { assetsPath: join(typed, ".forge", "assets.ts") });

      const fromBuild = readFileSync(join(built, ".forge", "faces.ts"), "utf-8");
      expect(readFileSync(join(typed, ".forge", "faces.ts"), "utf-8")).toBe(fromBuild);
      expect(fromBuild).toContain(`postScriptName: "Oswald-Bold",`);
      expect(fromBuild).toContain(`export const DEFAULT_FACES: PdfDefaultFaces`);
    } finally {
      rmSync(built, { recursive: true, force: true });
      rmSync(typed, { recursive: true, force: true });
    }
  });

  it("refuses an emit path that leaves the root, and writes nothing there", async () => {
    const root = tmpRoot();
    const config = configOf(root);
    const emit = {
      to: "../escaped-faces.ts",
      faces: { Oswald: { "400": "oswald", "700": "oswald-bold" } },
      defaults: { regular: "oswald", bold: "oswald-bold" },
    };
    try {
      await expect(
        generateAssetsTypes({ ...config, fonts: { ...config.fonts, emit } }, { assetsPath: join(root, ".forge", "assets.ts") }),
      ).rejects.toThrow(`[forge-assets] path "../escaped-faces.ts" escapes the asset root "${root}"`);
      expect(existsSync(join(root, "..", "escaped-faces.ts"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(join(root, "..", "escaped-faces.ts"), { force: true });
    }
  });

  it("writes no faces module when the config emits none", async () => {
    const root = tmpRoot();
    const config = configOf(root);
    try {
      await buildAll({ ...config, fonts: { ...config.fonts, emit: null } }, { minify: false, assetsPath: join(root, ".forge", "assets.ts") });
      expect(existsSync(join(root, ".forge", "faces.ts"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
