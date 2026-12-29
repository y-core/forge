import { createAssetsCommands } from "../assets/commands";
import { createAuthCommands } from "../auth/commands";
import { createCfCommands } from "../cf/commands";
import { findInstalledAppRoot } from "../cli/app-root";
import { addCommand, createCommand, defineCommands } from "../cli/command";
import { configExportName, loadConfigModule } from "../cli/config-module";
import { CliError } from "../cli/errors";
import type { CommandBase } from "../cli/types";
import { createCurateCommand } from "../curate/commands";
import { createDbCommands } from "../db/commands";
import { createDeployedMigrate } from "../db/migrate/deployed";
import { createGateBinCommand } from "../gate/command";
import { createRedProofCommand } from "../gate/red-proof/copy";
import { createReleaseBinCommand } from "../release/release";

/** The `--root` an argv states, in either `--root <path>` or `--root=<path>` form. @internal */
export function readStatedRoot(argv: readonly string[]): string | undefined {
  for (const [index, arg] of argv.entries()) {
    if (arg.startsWith("--root=")) return arg.slice("--root=".length);
    if (arg === "--root") return argv[index + 1];
  }
  return undefined;
}

/** Where `forge` looks for an application's own command table. @internal */
export const DEFAULT_COMMANDS_CONFIG = "config/commands.config.ts";

function isCommand(value: unknown): value is CommandBase {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<CommandBase>;
  return typeof candidate.name === "string" && Array.isArray(candidate.commands);
}

function readCommandTable(value: unknown): readonly CommandBase[] {
  if (Array.isArray(value) && value.every(isCommand)) return value;
  throw new CliError("invalid-args", `${DEFAULT_COMMANDS_CONFIG} must export \`commands\`, an array of commands each built with \`createCommand\``);
}

/** The `forge` command tree: the first-party commands, then the command table under `root`, else the install path, else none. @internal */
export async function createRootCommand(root?: string): Promise<CommandBase> {
  const tree = createCommand({ name: "forge", description: "Build, verify, release, and provision a @y-core/forge application" });

  addCommand(tree, createGateBinCommand(root));
  addCommand(tree, createRedProofCommand(root));
  addCommand(tree, createReleaseBinCommand(root));
  addCommand(tree, createCurateCommand());
  addCommand(tree, createCfCommands({ migrate: createDeployedMigrate() }));
  addCommand(tree, createAssetsCommands());
  addCommand(tree, createDbCommands());
  addCommand(tree, createAuthCommands());

  const appRoot = root ?? findInstalledAppRoot();
  if (appRoot === undefined) return tree;
  const commands = await loadConfigModule<unknown>({
    root: appRoot,
    path: DEFAULT_COMMANDS_CONFIG,
    explicit: false,
    what: "command table",
    exportName: configExportName(defineCommands.name),
  });
  for (const command of readCommandTable(commands?.value ?? [])) addCommand(tree, command);

  return tree;
}
