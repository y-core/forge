import { addCommand, createCommand } from "../cli/command";
import type { CliContext, CommandBase } from "../cli/types";
import { createSyncAccountCommand, runSyncAccount, SYNC_ACCOUNT_DESCRIPTION, SYNC_ACCOUNT_FLAGS } from "./account/commands";
import { createApplyCommand } from "./apply/command";
import type { CfCommandDeps } from "./apply/types";
import { createBuildCommand } from "./dev/build";
import { createDevCommand } from "./dev/command";
import { createDeployCommand, createPreviewCommand, createUploadCommand } from "./dev/deploy";
import { createGenEnvCommand } from "./gen/cf-env-command";
import { createSyncLifecycleCommand } from "./lifecycle/commands";
import { createSecretCommand } from "./secrets/commands";
import { createSyncZoneCommand } from "./zone/commands";

type LooseFlags = Record<string, string | string[] | boolean | undefined>;

/** The `forge cf` command tree: everything that talks to Cloudflare, under one noun. @public */
export function createCfCommands(deps: CfCommandDeps = {}): CommandBase {
  const cf = createCommand({
    name: "cf",
    description: "Reconcile, generate and run against Cloudflare — account bindings, zone rules, the env schema, and the local dev server",
  });

  // The bare `cf sync` is `cf sync account`, built from the same flags and runner rather than a
  // second copy.
  const sync = createCommand({
    name: "sync",
    description: `${SYNC_ACCOUNT_DESCRIPTION}. Defaults to the account scope; name a scope to be explicit`,
    flags: SYNC_ACCOUNT_FLAGS,
    run: (_args, flags, ctx?: CliContext) => runSyncAccount(flags as LooseFlags, ctx),
  });
  addCommand(sync, createSyncAccountCommand());
  addCommand(sync, createSyncZoneCommand());
  addCommand(sync, createSyncLifecycleCommand());
  addCommand(cf, sync);

  const gen = createCommand({ name: "gen", description: "Generate a typed module from Cloudflare configuration" });
  addCommand(gen, createGenEnvCommand());
  addCommand(cf, gen);
  addCommand(cf, createDevCommand());
  addCommand(cf, createSecretCommand());
  addCommand(cf, createBuildCommand());
  addCommand(cf, createDeployCommand());
  addCommand(cf, createUploadCommand());
  addCommand(cf, createPreviewCommand());
  addCommand(cf, createApplyCommand(deps.migrate === undefined ? {} : { migrate: deps.migrate }));

  return cf;
}
