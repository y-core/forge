import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSprites } from "./sprites";

function pin(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function walk(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

function createFakeFetch(answer: (url: string) => string): { fetch: typeof globalThis.fetch; asked: string[] } {
  const asked: string[] = [];
  const fake = async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response(answer(String(input)), { status: 200 });
  };
  return { fetch: fake as typeof globalThis.fetch, asked };
}

describe("buildSprites()", () => {
  it("caches remote SVGs outside publicDir and skips the fetch on a second build", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-cache-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const cacheDir = join(tmpDir, "cache");
    const publicDir = join(tmpDir, "public");
    mkdirSync(publicDir, { recursive: true });
    const svg = `<svg viewBox="0 0 24 24"><path d="M12 12"/></svg>`;
    const { fetch, asked } = createFakeFetch(() => svg);
    try {
      const sprites = {
        icons: {
          target: "svg/sprite.svg",
          sources: [{ path: "https://example.com/icons/", files: [{ key: "arrow", file: "arrow.svg", sha256: pin(svg) }] }],
        },
      };

      await buildSprites(sprites, publicDir, { cacheDir, fetch });

      expect(walk(publicDir)).toEqual(["svg/sprite.svg"]);
      expect(walk(cacheDir)).toEqual([`${pin(svg)}.svg`]);
      expect(asked).toEqual(["https://example.com/icons/arrow.svg"]);

      await buildSprites(sprites, publicDir, { cacheDir, fetch });
      expect(asked).toEqual(["https://example.com/icons/arrow.svg"]);
      expect(walk(publicDir)).toEqual(["svg/sprite.svg"]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses a remote source entry that pins no digest", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-unpinned-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    const { fetch, asked } = createFakeFetch(() => `<svg viewBox="0 0 24 24"><path/></svg>`);
    try {
      const sprites = { icons: { target: "svg/sprite.svg", sources: [{ path: "https://example.com/icons/", files: ["arrow.svg"] }] } };
      await expect(buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch })).rejects.toThrow(/needs a sha256/);
      expect(asked).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails the build when an upstream SVG no longer matches its pin", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-tampered-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    const expected = `<svg viewBox="0 0 24 24"><path d="M12 12"/></svg>`;
    const { fetch, asked } = createFakeFetch(() => `<svg viewBox="0 0 24 24"><script>alert(1)</script></svg>`);
    try {
      const sprites = {
        icons: {
          target: "svg/sprite.svg",
          sources: [{ path: "https://example.com/icons/", files: [{ key: "arrow", file: "arrow.svg", sha256: pin(expected) }] }],
        },
      };
      await expect(buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch })).rejects.toThrow(/sha256 mismatch/);
      expect(asked).toEqual(["https://example.com/icons/arrow.svg"]);
      expect(existsSync(join(tmpDir, "svg", "sprite.svg"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses a missing source file rather than warning and building a sprite without it", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const emptySourceDir = join(tmpDir, "svg-src");
      const spriteOut = join(tmpDir, "svg", "sprite.svg");
      await expect(
        buildSprites({ icons: { target: "svg/sprite.svg", sources: [{ path: emptySourceDir, files: ["icon.svg"] }] } }, tmpDir),
      ).rejects.toThrow(`sprite source not found: ${join(emptySourceDir, "icon.svg")} (group svg/sprite.svg, symbol icon)`);
      expect(existsSync(spriteOut)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses a source that parses to no symbol, naming the glyph, though its siblings parse", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-empty-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const sourceDir = join(tmpDir, "svg-src");
    mkdirSync(sourceDir, { recursive: true });
    try {
      writeFileSync(join(sourceDir, "check.svg"), '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>');
      writeFileSync(join(sourceDir, "icon.svg"), "not an svg at all");
      await expect(
        buildSprites({ icons: { target: "svg/sprite.svg", sources: [{ path: sourceDir, files: ["check.svg", "icon.svg"] }] } }, tmpDir),
      ).rejects.toThrow("sprite source icon.svg parsed to no symbol (group svg/sprite.svg, symbol icon) — it holds no `<svg>` root");
      expect(existsSync(join(tmpDir, "svg", "sprite.svg"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns groups keyed by config key with correct spriteKey and meta for two groups", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-twogroup-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    const svgA = `<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`;
    const svgB = `<svg viewBox="0 0 32 32"><circle r="16"/></svg>`;
    const { fetch, asked } = createFakeFetch((url) => (url.endsWith("/a.svg") ? svgA : svgB));
    try {
      const sprites = {
        core: { target: "svg/sprite.svg", sources: [{ path: "https://example.com/a/", files: [{ key: "a", file: "a.svg", sha256: pin(svgA) }] }] },
        "brand-icons": {
          target: "svg/brand.svg",
          sources: [{ path: "https://example.com/b/", files: [{ key: "b", file: "b.svg", sha256: pin(svgB) }] }],
        },
      };
      const result = await buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch });
      expect(asked).toEqual(["https://example.com/a/a.svg", "https://example.com/b/b.svg"]);
      expect(Object.keys(result.groups)).toEqual(["core", "brand-icons"]);
      expect(result.groups.core!.spriteKey).toBe("svg/sprite.svg");
      expect(result.groups["brand-icons"]!.spriteKey).toBe("svg/brand.svg");
      expect(result.groups.core!.meta["icon-a"]).toBe("0 0 24 24");
      expect(result.groups["brand-icons"]!.meta["icon-b"]).toBe("0 0 32 32");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("{ key, file } entry uses key as symbol id, not filename stem", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-keyfile-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    const svg = `<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`;
    const { fetch, asked } = createFakeFetch(() => svg);
    try {
      const sprites = {
        icons: {
          target: "svg/sprite.svg",
          sources: [{ path: "https://example.com/", files: [{ key: "mouse-pointer-2", file: "select.svg", sha256: pin(svg) }] }],
        },
      };
      const result = await buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch });
      expect(asked).toEqual(["https://example.com/select.svg"]);
      expect(result.groups.icons!.meta["icon-mouse-pointer-2"]).toBe("0 0 24 24");
      expect(result.groups.icons!.meta["icon-select"]).toBeUndefined();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("custom prefix is used for symbol ids and stored in SpriteGroupResult", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-prefix-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    const svg = `<svg viewBox="0 0 32 32"><path d="M0 0"/></svg>`;
    const { fetch, asked } = createFakeFetch(() => svg);
    try {
      const sprites = {
        cursors: {
          target: "svg/cursors.svg",
          prefix: "cursor-",
          sources: [{ path: "https://example.com/", files: [{ key: "orbit", file: "orbit.svg", sha256: pin(svg) }] }],
        },
      };
      const result = await buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch });
      expect(asked).toEqual(["https://example.com/orbit.svg"]);
      expect(result.groups.cursors!.prefix).toBe("cursor-");
      expect(result.groups.cursors!.meta["cursor-orbit"]).toBe("0 0 32 32");
      expect(result.groups.cursors!.meta["icon-orbit"]).toBeUndefined();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("declares every namespace prefix a symbol in the sprite uses, so the sprite parses as XML", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-xlink-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const srcDir = join(tmpDir, "svg-src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, "ref.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24"><path id="p" d="M0 0"/><use xlink:href="#p"/></svg>`,
    );
    try {
      await buildSprites({ icons: { target: "svg/sprite.svg", sources: [{ path: srcDir, files: ["ref.svg"] }] } }, tmpDir);
      expect(readFileSync(join(tmpDir, "svg", "sprite.svg"), "utf-8")).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="display:none">\n' +
          '  <symbol id="icon-ref" viewBox="0 0 24 24"><path id="icon-ref__p" d="M0 0"/><use xlink:href="#icon-ref__p"/></symbol>\n</svg>',
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails the build when a stale hashed sheet cannot be removed", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-stale-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const srcDir = join(tmpDir, "svg-src");
    const spriteDir = join(tmpDir, "sprite");
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(spriteDir, { recursive: true });
    writeFileSync(join(srcDir, "arrow.svg"), `<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`);
    writeFileSync(join(spriteDir, "icons.svg"), "");
    writeFileSync(join(spriteDir, "icons.0123abcd.svg"), "stale"); // warden-allow forge-assets-test-logical-name — a stale hashed output the test plants for the build to delete
    chmodSync(spriteDir, 0o555);
    try {
      const sprites = { icons: { target: "sprite/icons.svg", sources: [{ path: srcDir, files: ["arrow.svg"] }] } };
      await expect(buildSprites(sprites, tmpDir)).rejects.toThrow(/EACCES/);
    } finally {
      chmodSync(spriteDir, 0o755);
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("sibling groups sharing an output directory both survive (coexistence)", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-sibling-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const srcDir = join(tmpDir, "svg-src");
    mkdirSync(srcDir, { recursive: true });
    const svgContent = `<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`;
    writeFileSync(join(srcDir, "arrow.svg"), svgContent);
    writeFileSync(join(srcDir, "orbit.svg"), svgContent);
    try {
      const sprites = {
        icons: { target: "sprite/icons.svg", sources: [{ path: srcDir, files: ["arrow.svg"] }] },
        cursors: { target: "sprite/cursors.svg", sources: [{ path: srcDir, files: ["orbit.svg"] }] },
      };
      await buildSprites(sprites, tmpDir);
      expect(existsSync(join(tmpDir, "sprite", "icons.svg"))).toBe(true);
      expect(existsSync(join(tmpDir, "sprite", "cursors.svg"))).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps a sibling group whose target extends this group's stem (ui.brand.svg beside ui.svg), hashed and unhashed", async () => {
    for (const hash of [false, true]) {
      const tmpDir = join(tmpdir(), `forge-sprites-overlap-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      const srcDir = join(tmpDir, "svg-src");
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(join(srcDir, "arrow.svg"), `<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`);
      try {
        const sprites = {
          brand: { target: "sprite/ui.brand.svg", sources: [{ path: srcDir, files: ["arrow.svg"] }] },
          ui: { target: "sprite/ui.svg", sources: [{ path: srcDir, files: ["arrow.svg"] }] },
        };
        const { mapping } = await buildSprites(sprites, join(tmpDir, "public"), { hash });

        const outputs = [mapping["sprite/ui.brand.svg"]!, mapping["sprite/ui.svg"]!];
        expect(outputs.map((path) => existsSync(join(tmpDir, "public", path)))).toEqual([true, true]);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it("refuses a target that is not an .svg file before writing anything", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-sprites-target-"));
    try {
      await expect(buildSprites({ ui: { target: "sprites/ui", sources: [] } }, tmpDir, { hash: true })).rejects.toThrow(
        "[forge-assets] sprite target sprites/ui is not an `.svg` file",
      );
      expect(readdirSync(tmpDir)).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fetches a remote source whose scheme is upper-case, as the schema reads it", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "forge-sprites-scheme-"));
    const svg = `<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`;
    const { fetch, asked } = createFakeFetch(() => svg);
    try {
      const sprites = {
        icons: {
          target: "svg/sprite.svg",
          sources: [{ path: "HTTPS://cdn.example.com/", files: [{ key: "a", file: "a.svg", sha256: pin(svg) }] }],
        },
      };
      await buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch });
      expect([asked, readFileSync(join(tmpDir, "svg", "sprite.svg"), "utf-8")]).toEqual([
        ["HTTPS://cdn.example.com/a.svg"],
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="display:none">\n' +
          '  <symbol id="icon-a" viewBox="0 0 24 24"><path d="M0 0"/></symbol>\n</svg>',
      ]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("last-wins dedup: later source with same key overrides earlier symbol", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-dedup-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    const svgFirst = `<svg viewBox="0 0 24 24"><circle r="12"/></svg>`;
    const svgLast = `<svg viewBox="0 0 32 32"><path d="M0 0"/></svg>`;
    const { fetch, asked } = createFakeFetch((url) => (url.endsWith("/a.svg") ? svgFirst : svgLast));
    try {
      const sprites = {
        icons: {
          target: "svg/sprite.svg",
          sources: [
            { path: "https://example.com/base/", files: [{ key: "select", file: "a.svg", sha256: pin(svgFirst) }] },
            { path: "https://example.com/override/", files: [{ key: "select", file: "b.svg", sha256: pin(svgLast) }] },
          ],
        },
      };
      const result = await buildSprites(sprites, tmpDir, { cacheDir: join(tmpDir, "cache"), fetch });
      expect(asked).toEqual(["https://example.com/base/a.svg", "https://example.com/override/b.svg"]);
      expect(result.groups.icons!.meta["icon-select"]).toBe("0 0 32 32");
      expect(readFileSync(join(tmpDir, "svg", "sprite.svg"), "utf-8")).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" style="display:none">\n' +
          '  <symbol id="icon-select" viewBox="0 0 32 32"><path d="M0 0"/></symbol>\n</svg>',
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
