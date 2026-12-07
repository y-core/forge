import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import { CliError } from "../cli/errors";
import { isCommandRunnable, run } from "../cli/proc";
import type { SpawnSync } from "../cli/types";
import { hashFile } from "./hash";
import { joinWithinBase } from "./paths";
import type { CssBuild } from "./types";

/** Builds a Tailwind CSS bundle and writes it to `opts.outDir`. */
export function buildCSS(
  cssBuild: CssBuild,
  opts: { outDir: string; minify?: boolean; hash?: boolean },
  spawn?: SpawnSync,
): Record<string, string> {
  if (!isCommandRunnable("tailwindcss", ["--help"], spawn)) {
    throw new CliError(
      "external",
      `[forge-assets] css entry ${cssBuild.input} asks for a stylesheet, which needs the \`tailwindcss\` binary the optional peer "@tailwindcss/cli" ships. Install it: bun add -d @tailwindcss/cli tailwindcss`,
    );
  }
  const output = joinWithinBase(opts.outDir, cssBuild.output);
  const outDirPath = dirname(output);
  const shouldHash = opts.hash ?? false;
  const ext = extname(cssBuild.output);
  const targetStem = basename(cssBuild.output, ext);

  try {
    // Only this entry's own files: a sibling entry writing into the same directory must survive.
    for (const entry of readdirSync(outDirPath, { withFileTypes: true })) {
      if (
        entry.isFile() &&
        entry.name.endsWith(ext) &&
        !entry.name.startsWith(".") &&
        (entry.name === `${targetStem}${ext}` || entry.name.startsWith(`${targetStem}.`))
      ) {
        rmSync(join(outDirPath, entry.name));
      }
    }
  } catch {}

  mkdirSync(outDirPath, { recursive: true });

  const args = ["-i", cssBuild.input, "-o", output];
  if (opts.minify) args.push("--minify");

  run("tailwindcss", args, undefined, spawn);

  if (!shouldHash) {
    return { [cssBuild.output]: cssBuild.output };
  }

  const hash = hashFile(output);
  const stem = cssBuild.output.slice(0, cssBuild.output.length - ext.length);
  const hashedRelative = `${stem}.${hash}${ext}`;

  renameSync(output, joinWithinBase(opts.outDir, hashedRelative));

  return { [cssBuild.output]: hashedRelative };
}
