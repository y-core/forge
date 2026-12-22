import { writeFileSync } from "node:fs";

import type { rasterizer } from "./peers";
import type { SharpPipeline, SharpRasterizer } from "./types";

interface FakeSharpRun {
  input: string;
  resize: { width?: number; height?: number };
  dest?: string;
}

interface FakeSharp {
  loadRasterizer: typeof rasterizer;
  runs: FakeSharpRun[];
}

const pngBytes = new TextEncoder().encode("PNG");

/** A `sharp` stand-in whose every PNG is the bytes `PNG`, so a test needs no native peer. */
export function createFakeSharp(): FakeSharp {
  const runs: FakeSharpRun[] = [];
  const open: SharpRasterizer = (input) => {
    const run: FakeSharpRun = { input: new TextDecoder().decode(input), resize: {} };
    runs.push(run);
    const pipeline: SharpPipeline = {
      resize: (size: number | { width?: number; height?: number }, height?: number) => {
        run.resize = typeof size === "number" ? { width: size, ...(height !== undefined ? { height } : {}) } : size;
        return pipeline;
      },
      png: () => pipeline,
      toBuffer: async () => pngBytes,
      toFile: async (dest) => {
        run.dest = dest;
        writeFileSync(dest, pngBytes);
        return {};
      },
    };
    return pipeline;
  };
  return { loadRasterizer: async () => open, runs };
}
