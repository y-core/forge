import { existsSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "../../cli/errors";

/** The wrangler config file names, in the order wrangler reads them. @internal */
export const WRANGLER_CONFIG_NAMES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

/** The wrangler config a verb reads under `root`, relative to it and found as wrangler looks, or null when none is there. @internal */
export function findWranglerConfig(root: string, named: string | undefined): string | null {
  return named ?? WRANGLER_CONFIG_NAMES.find((name) => existsSync(join(root, name))) ?? null;
}

/** The config `findWranglerConfig` finds, refusing none and a TOML config, which forge does not read. @internal */
export function locateWranglerConfig(root: string, named: string | undefined, flag = "--config"): string {
  const file = findWranglerConfig(root, named);
  if (file === null) {
    throw new CliError(
      "invalid-args",
      `No \`wrangler.json\` or \`wrangler.jsonc\` here; run it from the Worker's directory, or name the config with ${flag}.`,
    );
  }
  if (file.endsWith(".toml"))
    throw new CliError("invalid-args", `\`${file}\` is a TOML config, which forge does not read; convert it to \`wrangler.jsonc\`.`);
  return file;
}
