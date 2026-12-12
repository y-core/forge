import { describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildIcons, buildIconsWith, listIconLinks, resolveIconTarget } from "./icons";
import type { AssetsConfig, IconsConfig } from "./types";

async function createFakeSharp(): Promise<{ inputs: string[] }> {
  const captured: { inputs: string[] } = { inputs: [] };
  await mock.module("sharp", () => ({
    default: (input: Uint8Array) => {
      captured.inputs.push(new TextDecoder().decode(input));
      return { resize: () => ({ png: () => ({ toBuffer: async () => new TextEncoder().encode("PNG") }) }) };
    },
  }));
  return captured;
}

describe("buildIcons()", () => {
  it("writes a PNG file per configured png/ico size and the svg + manifest outputs", async () => {
    await createFakeSharp();
    const tmpDir = join(tmpdir(), `forge-icons-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outDir = join(tmpDir, "icons");
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg viewBox="0 0 24 24"><path d="M12 12" fill="currentColor"/></svg>`);

      const config: IconsConfig = {
        src: srcPath,
        outDir,
        lightColor: "#163030",
        app: { name: "Demo", shortName: "Demo", backgroundColor: "#ffffff" },
        outputs: [
          { kind: "svg", file: "favicon.svg" },
          { kind: "png", file: "icon-16.png", size: 16 },
          { kind: "png", file: "icon-32.png", size: 32, manifest: true },
          { kind: "ico", file: "favicon.ico", sizes: [16, 32] },
          { kind: "manifest", file: "manifest.webmanifest" },
        ],
      };

      await buildIcons(config);

      expect(readFileSync(join(outDir, "icon-16.png"), "utf-8")).toBe("PNG");
      expect(readFileSync(join(outDir, "icon-32.png"), "utf-8")).toBe("PNG");

      expect(readFileSync(join(outDir, "favicon.svg"), "utf-8")).toBe(
        `<svg viewBox="0 0 24 24"><style>path,circle,ellipse,polygon,polyline,rect{fill:#163030}</style><path d="M12 12" fill="currentColor"/></svg>`,
      );

      const png = [0x50, 0x4e, 0x47];
      expect([...readFileSync(join(outDir, "favicon.ico"))]).toEqual([
        ...[0, 0, 1, 0, 2, 0],
        ...[16, 16, 0, 0, 1, 0, 32, 0, 3, 0, 0, 0, 38, 0, 0, 0],
        ...[32, 32, 0, 0, 1, 0, 32, 0, 3, 0, 0, 0, 41, 0, 0, 0],
        ...png,
        ...png,
      ]);

      const manifest = JSON.parse(readFileSync(join(outDir, "manifest.webmanifest"), "utf-8"));
      expect(manifest.name).toBe("Demo");
      expect(manifest.theme_color).toBe("#163030");
      expect(manifest.icons).toEqual([{ src: "/icon-32.png", sizes: "32x32", type: "image/png" }]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      mock.restore();
    }
  });

  it("writes the svg and manifest without ever loading sharp when no png or ico output is configured", async () => {
    const loads: string[] = [];
    const loadRasterizer = async (configKey: string): Promise<never> => {
      loads.push(configKey);
      throw new Error("sharp was loaded");
    };
    const tmpDir = join(tmpdir(), `forge-icons-noraster-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outDir = join(tmpDir, "icons");
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg viewBox="0 0 24 24"><path d="M12 12" fill="currentColor"/></svg>`);

      const config: IconsConfig = {
        src: srcPath,
        outDir,
        lightColor: "#163030",
        app: { name: "Demo", shortName: "Demo", backgroundColor: "#ffffff" },
        outputs: [
          { kind: "svg", file: "favicon.svg" },
          { kind: "manifest", file: "manifest.webmanifest" },
        ],
      };

      await buildIconsWith(config, loadRasterizer);

      expect(readFileSync(join(outDir, "favicon.svg"), "utf-8")).toBe(
        `<svg viewBox="0 0 24 24"><style>path,circle,ellipse,polygon,polyline,rect{fill:#163030}</style><path d="M12 12" fill="currentColor"/></svg>`,
      );
      expect(JSON.parse(readFileSync(join(outDir, "manifest.webmanifest"), "utf-8")).icons).toEqual([]);
      expect(loads).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      mock.restore();
    }
  });

  it("colors a master drawn without a path, its style the root's first child", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-icons-shapes-"));
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><rect width="4" height="4"/></svg>`);
      const outDir = join(tmpDir, "icons");
      await buildIcons({ src: srcPath, outDir, lightColor: "#163030", outputs: [{ kind: "svg", file: "favicon.svg" }] });
      expect(readFileSync(join(outDir, "favicon.svg"), "utf-8")).toBe(
        `<svg viewBox="0 0 24 24"><style>path,circle,ellipse,polygon,polyline,rect{fill:#163030}</style><circle cx="12" cy="12" r="10"/><rect width="4" height="4"/></svg>`,
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses a master with no svg root to color, writing nothing", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-icons-noroot-"));
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg viewBox="0 0 24 24"/>`);
      const outDir = join(tmpDir, "icons");
      await expect(buildIcons({ src: srcPath, outDir, lightColor: "#163030", outputs: [{ kind: "svg", file: "favicon.svg" }] })).rejects.toThrow(
        `[forge-assets] icons.src ${srcPath} holds no \`<svg>\` root with content, so lightColor has nothing to color`,
      );
      expect(existsSync(outDir)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("injects a dark-mode media rule into the svg when darkColor is set", async () => {
    await createFakeSharp();
    const tmpDir = join(tmpdir(), `forge-icons-dark-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outDir = join(tmpDir, "icons");
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg><path d="M0 0"/></svg>`);

      const config: IconsConfig = {
        src: srcPath,
        outDir,
        lightColor: "#000000",
        darkColor: "#ffffff",
        outputs: [{ kind: "svg", file: "favicon.svg" }],
      };

      await buildIcons(config);

      expect(readFileSync(join(outDir, "favicon.svg"), "utf-8")).toBe(
        `<svg><style>path,circle,ellipse,polygon,polyline,rect{fill:#000000}@media(prefers-color-scheme:dark){path,circle,ellipse,polygon,polyline,rect{fill:#ffffff}}</style><path d="M0 0"/></svg>`,
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      mock.restore();
    }
  });

  it("resolves every currentColor in the bytes handed to sharp, not just the first", async () => {
    const sharpStub = await createFakeSharp();
    const tmpDir = join(tmpdir(), `forge-icons-color-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outDir = join(tmpDir, "icons");
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg viewBox="0 0 24 24"><path d="M12 12" fill="currentColor" stroke="currentColor"/></svg>`);

      const config: IconsConfig = { src: srcPath, outDir, lightColor: "#163030", outputs: [{ kind: "png", file: "icon-16.png", size: 16 }] };

      await buildIcons(config);

      expect(sharpStub.inputs).toEqual([`<svg viewBox="0 0 24 24"><path d="M12 12" fill="#163030" stroke="#163030"/></svg>`]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      mock.restore();
    }
  });

  it("refuses an output whose file escapes outDir rather than writing over it", async () => {
    const tmpDir = join(tmpdir(), `forge-icons-escape-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outDir = join(tmpDir, "public");
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg><path d="M0 0"/></svg>`);
      writeFileSync(join(tmpDir, "wrangler.jsonc"), `{"name":"app"}`);

      const config: IconsConfig = { src: srcPath, outDir, lightColor: "#000", outputs: [{ kind: "svg", file: "../wrangler.jsonc" }] };

      await expect(buildIcons(config)).rejects.toThrow("escapes the asset root");
      expect(readFileSync(join(tmpDir, "wrangler.jsonc"), "utf-8")).toBe(`{"name":"app"}`);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes a prefixed output under the prefix and a root-pinned one at the asset root", async () => {
    await createFakeSharp();
    const tmpDir = join(tmpdir(), `forge-icons-prefix-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outDir = join(tmpDir, "public");
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg><path d="M0 0"/></svg>`);

      const config: IconsConfig = {
        src: srcPath,
        outDir,
        publicPrefix: "/static",
        lightColor: "#000",
        app: { name: "Demo", shortName: "Demo", backgroundColor: "#fff" },
        outputs: [
          { kind: "svg", file: "favicon.svg" },
          { kind: "png", file: "icon-192.png", size: 192, manifest: true },
          { kind: "ico", file: "favicon.ico", sizes: [16], root: true },
          { kind: "manifest", file: "site.webmanifest" },
        ],
      };

      await buildIcons(config);

      expect(existsSync(join(outDir, "favicon.ico"))).toBe(true);
      expect(existsSync(join(outDir, "static", "favicon.svg"))).toBe(true);

      const manifest = JSON.parse(readFileSync(join(outDir, "static", "site.webmanifest"), "utf-8"));
      expect(manifest.icons).toEqual([{ src: "/static/icon-192.png", sizes: "192x192", type: "image/png" }]);
      expect(manifest.start_url).toBe("/");
      expect(manifest.scope).toBe("/");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
      mock.restore();
    }
  });
});

describe("buildIcons() — manifest", () => {
  async function buildManifest(app: IconsConfig["app"]): Promise<string> {
    const tmpDir = join(tmpdir(), `forge-icons-manifest-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const srcPath = join(tmpDir, "icon.svg");
      writeFileSync(srcPath, `<svg><path d="M0 0"/></svg>`);
      const config: IconsConfig = {
        src: srcPath,
        outDir: tmpDir,
        lightColor: "#000",
        app,
        outputs: [{ kind: "manifest", file: "site.webmanifest" }],
      };
      await buildIcons(config);
      return readFileSync(join(tmpDir, "site.webmanifest"), "utf-8");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  it("writes the same bytes as before share targets existed when none is configured", async () => {
    expect(await buildManifest({ name: "Demo", shortName: "D", backgroundColor: "#fff" })).toBe(
      [
        "{",
        `  "name": "Demo",`,
        `  "short_name": "D",`,
        `  "theme_color": "#000",`,
        `  "background_color": "#fff",`,
        `  "display": "standalone",`,
        `  "start_url": "/",`,
        `  "scope": "/",`,
        `  "icons": []`,
        "}",
      ].join("\n"),
    );
  });

  it("emits a GET share target with its params and no enctype", async () => {
    const shareTarget = { action: "/capture", method: "GET" as const, params: { title: "title", text: "text", url: "url" } };
    const manifest = JSON.parse(await buildManifest({ name: "Demo", shortName: "D", backgroundColor: "#fff", shareTarget }));
    expect(manifest.share_target).toEqual({ action: "/capture", method: "GET", params: { title: "title", text: "text", url: "url" } });
    expect(Object.keys(manifest.share_target)).not.toContain("enctype");
  });

  it("emits a POST share target with its enctype", async () => {
    const shareTarget = { action: "/share", method: "POST" as const, enctype: "multipart/form-data" as const, params: { text: "body" } };
    const manifest = JSON.parse(await buildManifest({ name: "Demo", shortName: "D", backgroundColor: "#fff", shareTarget }));
    expect(manifest.share_target).toEqual({ action: "/share", method: "POST", enctype: "multipart/form-data", params: { text: "body" } });
  });
});

describe("resolveIconTarget()", () => {
  const base = { src: "icon.svg", outDir: "public", lightColor: "#000", outputs: [] };

  it("serves from the asset root when no prefix is configured", () => {
    expect(resolveIconTarget(base, { kind: "svg", file: "favicon.svg" })).toEqual({ dir: resolve("public"), path: "/favicon.svg" });
  });

  it("normalizes a prefix given without a leading slash or with a trailing one", () => {
    expect(resolveIconTarget({ ...base, publicPrefix: "static/" }, { kind: "svg", file: "favicon.svg" })).toEqual({
      dir: resolve("public", "static"),
      path: "/static/favicon.svg",
    });
  });

  it("pins a root output to the asset root even under a prefix", () => {
    expect(resolveIconTarget({ ...base, publicPrefix: "/static" }, { kind: "ico", file: "favicon.ico", sizes: [16], root: true })).toEqual({
      dir: resolve("public"),
      path: "/favicon.ico",
    });
  });

  it("refuses a publicPrefix that escapes the asset root", () => {
    expect(() => resolveIconTarget({ ...base, publicPrefix: "../../etc" }, { kind: "svg", file: "favicon.svg" })).toThrow(
      'escapes the asset root "public"',
    );
  });

  it("takes an icons config as written, before the schema fills its defaults", () => {
    const shareTarget = { action: "/share", params: { text: "body" } };
    const written: NonNullable<AssetsConfig["icons"]> = {
      src: "icon.svg",
      outDir: "public",
      publicPrefix: "/static",
      lightColor: "#000",
      app: { name: "Demo", shortName: "D", backgroundColor: "#fff", shareTarget },
      outputs: [],
    };
    expect(resolveIconTarget(written, { kind: "svg", file: "favicon.svg" })).toEqual({
      dir: resolve("public", "static"),
      path: "/static/favicon.svg",
    });
  });
});

describe("listIconLinks()", () => {
  it("derives one head link per output that declares one, skipping a bare manifest png", () => {
    const config: IconsConfig = {
      src: "icon.svg",
      outDir: "public",
      publicPrefix: "/static",
      lightColor: "#000",
      outputs: [
        { kind: "ico", file: "favicon.ico", sizes: [16, 32, 48], root: true },
        { kind: "svg", file: "favicon.svg" },
        { kind: "png", file: "apple-touch-icon.png", size: 180, rel: "apple-touch-icon" },
        { kind: "png", file: "icon-192.png", size: 192, manifest: true },
        { kind: "manifest", file: "site.webmanifest" },
      ],
    };

    expect(listIconLinks(config)).toEqual([
      { rel: "icon", href: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { rel: "icon", href: "/static/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/static/apple-touch-icon.png" },
      { rel: "manifest", href: "/static/site.webmanifest" },
    ]);
  });
});
