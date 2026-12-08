import { createAssetsCommands } from "../assets/commands";
import { createAuthCommands } from "../auth/commands";
import { createCfCommands } from "../cf/commands";
import { findInstalledAppRoot } from "../cli/app-root";
import { addCommand, createCommand } from "../cli/command";
import { loadConfigModule } from "../cli/config-module";
import type { CommandBase } from "../cli/types";
import { createCurateCommand } from "../curate/commands";
import { createDbCommands } from "../db/commands";
import { createDeployedMigrate } from "../db/migrate/deployed";
import { createGateBinCommand } from "../gate/command";
import { createReleaseBinCommand } from "../release/release";

/** The `--root` an argv states, in either `--root <path>` or `--root=<path>` form, so the command table is read from the root the run names. @public */
export function statedRoot(argv: readonly string[]): string | undefined {
  for (const [index, arg] of argv.entries()) {
    if (arg.startsWith("--root=")) return arg.slice("--root=".length);
    if (arg === "--root") return argv[index + 1];
  }
  return undefined;
}

/** Where `forge` looks for an application's own command table. @public */
export const DEFAULT_COMMANDS_CONFIG = "config/commands.config.ts";

/** The `forge` command tree: the first-party commands, then the command table under `root`, else the install path, else none. @public */
export async function createRootCommand(root?: string): Promise<CommandBase> {
  const tree = createCommand({ name: "forge", description: "Build, verify, release, and provision a @y-core/forge application" });

  addCommand(tree, createGateBinCommand(root));
  addCommand(tree, createReleaseBinCommand(root));
  addCommand(tree, createCurateCommand());
  addCommand(tree, createCfCommands({ migrate: createDeployedMigrate() }));
  addCommand(tree, createAssetsCommands());
  addCommand(tree, createDbCommands());
  addCommand(tree, createAuthCommands());

  const appRoot = root ?? findInstalledAppRoot();
  if (appRoot === undefined) return tree;
  const commands = await loadConfigModule<readonly CommandBase[]>({
    root: appRoot,
    path: DEFAULT_COMMANDS_CONFIG,
    explicit: false,
    what: "command table",
  });
  for (const command of commands?.value ?? []) addCommand(tree, command);

  return tree;
}
