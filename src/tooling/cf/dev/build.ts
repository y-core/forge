import { resolve } from "node:path";
import process, { exit } from "node:process";

import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { runUnchecked } from "../../cli/proc";
import type { CommandBase, SpawnSync } from "../../cli/types";
import { isInsideArmedRoot, markArmedOutput } from "./armed";
import { appendForgeDev, FORGE_DEV_DEFINE_ARG } from "./conditions";

const BUILD_FLAGS = {
  dev: { type: "boolean" as const, description: "Build with forge's development modules armed — the only build this command makes" },
  outdir: { type: "string" as const, description: "Directory the bundle is written to, under .forge/" },
  config: { type: "string" as const, short: "c", description: "Path to the wrangler config, passed to wrangler" },
  env: { type: "string" as const, short: "e", description: "Wrangler environment, passed to wrangler" },
  alias: { type: "string" as const, multiple: true as const, description: "A module substitution `name:path`, passed to wrangler; repeatable" },
};

/** Builds `forge cf build --dev`: `wrangler deploy --dry-run` to an `--outdir` under `.forge/`, under the `forge-dev` condition with `__FORGE_DEV__` defined, then marks what it wrote armed. @internal */
export function createBuildCommand(spawn?: SpawnSync, cwd?: string): CommandBase {
  return createCommand({
    name: "build",
    description:
      "Write the dev-armed Worker bundle to --outdir without deploying, as `forge cf dev` builds it. Only --dev is supported: the plain build is `wrangler deploy --dry-run`",
    flags: BUILD_FLAGS,
    args: { kind: "none" },
    run(_args, flags, ctx) {
      if (!flags.dev) throw new CliError("invalid-args", "Only --dev is supported; for the plain build run `wrangler deploy --dry-run`.");
      if (flags.outdir === undefined) throw new CliError("invalid-args", "Name the directory the bundle is written to with --outdir.");
      const root = cwd ?? process.cwd();
      if (!isInsideArmedRoot(root, flags.outdir)) {
        throw new CliError("invalid-args", "--outdir must lie under .forge/, which no deploy may read — e.g. --outdir .forge/preview.");
      }
      const quit: (code: number) => never = ctx?.io.exit ?? exit;
      const env = { ...process.env, WRANGLER_BUILD_CONDITIONS: appendForgeDev(process.env.WRANGLER_BUILD_CONDITIONS) };
      const passed = [
        ...(flags.config === undefined ? [] : [`--config=${flags.config}`]),
        ...(flags.env === undefined ? [] : [`--env=${flags.env}`]),
        ...flags.alias.map((alias) => `--alias=${alias}`),
      ];
      const argv = ["deploy", "--dry-run", `--outdir=${flags.outdir}`, "--define", FORGE_DEV_DEFINE_ARG, ...passed];
      const outcome = runUnchecked("wrangler", argv, { env, cwd: root }, spawn);
      if (outcome.spawnError !== undefined) throw new CliError("external", `wrangler could not be started: ${outcome.spawnError}`);
      if (outcome.code !== 0) quit(outcome.code);
      if (markArmedOutput(resolve(root, flags.outdir)).length === 0) {
        throw new CliError("external", `wrangler wrote no JavaScript module to ${flags.outdir}, so nothing was marked armed`);
      }
    },
  });
}
