import { describe, expect, it } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { copyAssets } from "./copy";
import { buildFonts } from "./fonts";
import { assetUrlBase, deployRoot, joinWithinBase } from "./paths";
import { buildSprites } from "./sprites";

describe("joinWithinBase()", () => {
  it("returns the resolved path for in-root inputs", () => {
    expect(joinWithinBase("/public", "assets/main.css")).toBe("/public/assets/main.css");
  });

  it("returns the base itself when called with no segments", () => {
    expect(joinWithinBase("/public")).toBe("/public");
  });

  it("throws for a single '..' segment", () => {
    expect(() => joinWithinBase("/public", "..")).toThrow("[forge-assets]");
  });

  it("throws for a relative traversal escaping the root", () => {
    expect(() => joinWithinBase("/public", "../escaped.txt")).toThrow("[forge-assets]");
  });

  it("throws for nested traversal escaping the root", () => {
    expect(() => joinWithinBase("/public", "a/../../b")).toThrow("[forge-assets]");
  });

  it("throws for an absolute path segment that would escape the root", () => {
    expect(() => joinWithinBase("/public", "/etc/passwd")).toThrow("[forge-assets]");
  });

  it("allows a name inside the root that only begins with two dots", () => {
    expect([joinWithinBase("/public", "..well-known.txt"), joinWithinBase("/public", "css/..foo.css")]).toEqual([
      "/public/..well-known.txt",
      "/public/css/..foo.css",
    ]);
  });

  it("allows deep nested paths that stay inside the root", () => {
    expect(joinWithinBase("/public", "a/b/c/d.js")).toBe("/public/a/b/c/d.js");
  });
});

describe("copyAssets() path containment", () => {
  it("throws when destination escapes the public directory", () => {
    const tmpDir = join(tmpdir(), `forge-copy-traversal-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      expect(() => copyAssets([{ from: tmpDir, to: "../escaped.txt" }], tmpDir)).toThrow("[forge-assets]");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildSprites() path containment", () => {
  it("throws when sprite target escapes the public directory", async () => {
    const tmpDir = join(tmpdir(), `forge-sprites-traversal-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      await expect(buildSprites({ icons: { target: "../escaped.svg", sources: [] } }, tmpDir)).rejects.toThrow("[forge-assets]");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildFonts() path containment", () => {
  it("throws when font download destination escapes the public directory", async () => {
    const tmpDir = join(tmpdir(), `forge-font-traversal-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    try {
      const downloads = [{ url: "https://example.com/font.woff2", to: "../f.woff2", sha256: "a".repeat(64) }];
      await expect(buildFonts({ downloads }, tmpDir)).rejects.toThrow("[forge-assets]");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("deployRoot()", () => {
  it("takes the top-level segment of a nested publicDir", () => {
    expect(deployRoot("/app", "/app/public/assets")).toBe("/app/public");
    expect(deployRoot("/app", "/app/dist/static/assets")).toBe("/app/dist");
  });

  it("stays inside the app root when publicDir is a single segment", () => {
    expect(deployRoot("/app", "/app/public")).toBe("/app/public");
  });

  it("is the root itself when publicDir is the root", () => {
    expect(deployRoot("/app", "/app")).toBe("/app");
  });

  it("refuses a publicDir in a separate tree, naming both paths", () => {
    expect(() => deployRoot("/app", "/elsewhere/assets")).toThrow("[forge-assets]");
    expect(() => deployRoot("/app", "/elsewhere/assets")).toThrow("/elsewhere/assets");
    expect(() => deployRoot("/app", "/elsewhere/assets")).toThrow('root "/app"');
  });

  it("refuses a publicDir that climbs out of the root", () => {
    expect(() => deployRoot("/app", "/app/../assets")).toThrow("[forge-assets]");
  });
});

describe("assetUrlBase()", () => {
  it("drops one trailing slash, so the root prefix becomes the empty base", () => {
    expect([assetUrlBase("/assets"), assetUrlBase("/assets/"), assetUrlBase("/")]).toEqual(["/assets", "/assets", ""]);
  });
});
