import { describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildRasters, buildRastersWith } from "./rasters";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 315 95" width="315" height="95"><rect width="315" height="95" fill="#123456"/></svg>`;

interface Call {
  resize: Record<string, number>;
  dest: string;
}

async function createFakeSharp(): Promise<Call[]> {
  const calls: Call[] = [];
  // `mock.module` is process-global, so this stub answers both `toFile` and `toBuffer`, a superset of the one `icons.test.ts` registers.
  await mock.module("sharp", () => ({
    default: () => ({
      resize: (resize: Record<string, number>) => ({
        png: () => ({
          toFile: async (dest: string) => {
            calls.push({ resize, dest });
            writeFileSync(dest, "PNG");
          },
          toBuffer: async () => new TextEncoder().encode("PNG"),
        }),
      }),
    }),
  }));
  return calls;
}

async function withTmp(label: string, run: (dirs: { tmpDir: string; publicDir: string; from: string }) => Promise<void>): Promise<void> {
  const tmpDir = join(tmpdir(), `forge-rasters-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const publicDir = join(tmpDir, "public");
  mkdirSync(tmpDir, { recursive: true });
  try {
    const from = join(tmpDir, "logo.svg");
    writeFileSync(from, SVG);
    await run({ tmpDir, publicDir, from });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("buildRasters()", () => {
  it("asks for the width alone when only a width is given, leaving the ratio to derive the rest", async () => {
    const calls = await createFakeSharp();
    await withTmp("width-only", async ({ publicDir, from }) => {
      await buildRasters([{ from, to: "logo.png", width: 360 }], publicDir);
      expect(calls.map((c) => c.resize)).toEqual([{ width: 360 }]);
    });
  });

  it("asks for the height alone when only a height is given, leaving the ratio to derive the rest", async () => {
    const calls = await createFakeSharp();
    await withTmp("height-only", async ({ publicDir, from }) => {
      await buildRasters([{ from, to: "logo.png", height: 190 }], publicDir);
      expect(calls.map((c) => c.resize)).toEqual([{ height: 190 }]);
    });
  });

  it("passes both dimensions verbatim when both are given", async () => {
    const calls = await createFakeSharp();
    await withTmp("both", async ({ publicDir, from }) => {
      await buildRasters([{ from, to: "logo.png", width: 200, height: 200 }], publicDir);
      expect(calls.map((c) => c.resize)).toEqual([{ width: 200, height: 200 }]);
    });
  });

  it("creates missing intermediate destination directories", async () => {
    await createFakeSharp();
    await withTmp("nested", async ({ publicDir, from }) => {
      await buildRasters([{ from, to: "email/logo@2x.png", width: 315 }], publicDir);
      expect(existsSync(join(publicDir, "email", "logo@2x.png"))).toBe(true);
    });
  });

  it("throws when the destination escapes publicDir (joinWithinBase guard)", async () => {
    await createFakeSharp();
    await withTmp("escape", async ({ tmpDir, publicDir, from }) => {
      mkdirSync(publicDir, { recursive: true });
      await expect(buildRasters([{ from, to: "../evil.png", width: 100 }], publicDir)).rejects.toThrow(/escapes the asset root/);
      expect(existsSync(join(tmpDir, "evil.png"))).toBe(false);
    });
  });

  it("writes nothing and never loads sharp for an empty raster list", async () => {
    const loads: string[] = [];
    const loadRasterizer = async (configKey: string): Promise<never> => {
      loads.push(configKey);
      throw new Error("sharp was loaded");
    };
    await withTmp("empty", async ({ publicDir }) => {
      await buildRastersWith([], publicDir, loadRasterizer);
      expect([existsSync(publicDir), loads]).toEqual([false, []]);
    });
  });

  it("rasterizes every entry in the list", async () => {
    const calls = await createFakeSharp();
    await withTmp("multi", async ({ publicDir, from }) => {
      await buildRasters(
        [
          { from, to: "a.png", width: 315 },
          { from, to: "b.png", height: 95 },
        ],
        publicDir,
      );
      expect(readdirSync(publicDir).sort()).toEqual(["a.png", "b.png"]);
      expect(calls.map((c) => c.resize)).toEqual([{ width: 315 }, { height: 95 }]);
    });
  });
});
