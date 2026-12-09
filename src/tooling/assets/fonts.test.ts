import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildFonts } from "./fonts";

function pin(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function createFakeFetch(answer: (url: string) => Response): { fetch: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const fake = async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return answer(String(input));
  };
  return { fetch: fake as typeof fetch, asked };
}

describe("buildFonts()", () => {
  it("downloads each font and writes it under publicDir", async () => {
    const tmpDir = join(tmpdir(), `forge-fonts-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public");
    mkdirSync(tmpDir, { recursive: true });
    const bytesA = new Uint8Array([1, 2, 3, 4]);
    const bytesB = new Uint8Array([9, 8, 7]);
    const { fetch, asked } = createFakeFetch((url) => new Response(url.endsWith("/inter.woff2") ? bytesA : bytesB, { status: 200 }));
    try {
      await buildFonts(
        {
          downloads: [
            { url: "https://fonts.example.com/inter.woff2", to: "fonts/inter.woff2", sha256: pin(bytesA) },
            { url: "https://fonts.example.com/mono.woff2", to: "fonts/mono.woff2", sha256: pin(bytesB) },
          ],
        },
        publicDir,
        { fetch },
      );

      const destA = join(publicDir, "fonts", "inter.woff2");
      const destB = join(publicDir, "fonts", "mono.woff2");
      expect(existsSync(destA)).toBe(true);
      expect(existsSync(destB)).toBe(true);
      expect(new Uint8Array(readFileSync(destA))).toEqual(bytesA);
      expect(new Uint8Array(readFileSync(destB))).toEqual(bytesB);
      expect(asked).toEqual(["https://fonts.example.com/inter.woff2", "https://fonts.example.com/mono.woff2"]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips the fetch when the bytes on disk already match the pinned digest", async () => {
    const tmpDir = join(tmpdir(), `forge-fonts-cache-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public");
    const dest = join(publicDir, "fonts", "inter.woff2");
    mkdirSync(join(publicDir, "fonts"), { recursive: true });
    writeFileSync(dest, "CACHED");
    const { fetch, asked } = createFakeFetch(() => new Response(new Uint8Array([0]), { status: 200 }));
    try {
      await buildFonts(
        { downloads: [{ url: "https://fonts.example.com/inter.woff2", to: "fonts/inter.woff2", sha256: pin("CACHED") }] },
        publicDir,
        { fetch },
      );

      expect(asked).toEqual([]);
      expect(readFileSync(dest, "utf-8")).toBe("CACHED");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fetches again over a file on disk whose bytes do not match the pinned digest", async () => {
    const tmpDir = join(tmpdir(), `forge-fonts-stale-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public");
    const dest = join(publicDir, "fonts", "inter.woff2");
    mkdirSync(join(publicDir, "fonts"), { recursive: true });
    writeFileSync(dest, "STALE");
    const { fetch, asked } = createFakeFetch(() => new Response("FRESH", { status: 200 }));
    try {
      await buildFonts(
        { downloads: [{ url: "https://fonts.example.com/inter.woff2", to: "fonts/inter.woff2", sha256: pin("FRESH") }] },
        publicDir,
        { fetch },
      );

      expect([asked, readFileSync(dest, "utf-8")]).toEqual([["https://fonts.example.com/inter.woff2"], "FRESH"]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("throws when the download responds with a non-ok status", async () => {
    const tmpDir = join(tmpdir(), `forge-fonts-fail-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public");
    mkdirSync(tmpDir, { recursive: true });
    const { fetch } = createFakeFetch(() => new Response(null, { status: 404, statusText: "Not Found" }));
    try {
      await expect(
        buildFonts(
          { downloads: [{ url: "https://fonts.example.com/missing.woff2", to: "fonts/missing.woff2", sha256: pin("missing") }] },
          publicDir,
          { fetch },
        ),
      ).rejects.toThrow("fetch https://fonts.example.com/missing.woff2: 404 Not Found");
      expect(existsSync(join(publicDir, "fonts", "missing.woff2"))).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("throws when a download destination escapes publicDir (joinWithinBase guard)", async () => {
    const tmpDir = join(tmpdir(), `forge-fonts-escape-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const publicDir = join(tmpDir, "public");
    mkdirSync(publicDir, { recursive: true });
    const { fetch, asked } = createFakeFetch(() => new Response(new Uint8Array([0]), { status: 200 }));
    try {
      await expect(
        buildFonts({ downloads: [{ url: "https://fonts.example.com/x.woff2", to: "../escape.woff2", sha256: pin("x") }] }, publicDir, { fetch }),
      ).rejects.toThrow(/escapes the asset root/);
      expect(asked).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
