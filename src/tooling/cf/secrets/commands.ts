import { dirname, resolve } from "node:path";
import process, { exit } from "node:process";

import { createCommand, addCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import type { CliContext, CommandBase } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { resolveServedProfile } from "../dev/command";
import { locateWorkerConfig } from "../dev/unarmed";
import type { WranglerConfig } from "../types";
import { readServedSecrets } from "./config";
import { runSecretDelete } from "./delete";
import { SECRETS_MODULE_DEFAULT } from "./fixtures";
import { loadDeclaredSecrets, loadRemoteSecretStatus } from "./remote";
import { runSecretRotate } from "./rotate";
import { runSecretSet } from "./set";
import { assessLocalSecrets, renderSecretStatus } from "./status";
import type { SecretCommandDeps, SecretStatusReport } from "./types";

const CONFIG_FLAG = {
  type: "string" as const,
  short: "c",
  description: "Path to the wrangler config; the first of wrangler.json, wrangler.jsonc or wrangler.toml here by default",
};

const SECRETS_FLAG = {
  type: "string" as const,
  description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
};

const STATUS_FLAGS = {
  config: CONFIG_FLAG,
  secrets: SECRETS_FLAG,
  env: {
    type: "string" as const,
    short: "e",
    description: "Check the deployed Worker of this wrangler environment instead of the local files, with a Workers Scripts Read token",
  },
  remote: { type: "boolean" as const, description: "Check the top-level deployed Worker instead of the local files" },
  check: {
    type: "boolean" as const,
    description: "With --env or --remote, exit non-zero only on what `forge cf sync --commit` cannot fix: a missing or invalid provided value",
  },
  json: { type: "boolean" as const, description: "Print the rows as one JSON document instead of a table, never a value" },
};

const SET_FLAGS = {
  config: CONFIG_FLAG,
  secrets: SECRETS_FLAG,
  env: {
    type: "string" as const,
    short: "e",
    description: "Set it on the deployed Worker of this wrangler environment instead of in .forge/secrets/provided.json; refused in a workspace",
  },
  remote: { type: "boolean" as const, description: "Set it on the top-level deployed Worker; refused in a workspace" },
  adopt: {
    type: "boolean" as const,
    description:
      "Fill an absent {ROOT}_A or {ROOT}_B slot with an existing key read from stdin, so values sealed before the migration still open; never overwrites a slot, and takes one key, not a ring",
  },
};

const ROTATE_FLAGS = {
  config: CONFIG_FLAG,
  secrets: SECRETS_FLAG,
  env: {
    type: "string" as const,
    short: "e",
    description: "Rotate the deployed Worker of this wrangler environment, with a Workers Scripts Edit token; refused in a workspace",
  },
  remote: { type: "boolean" as const, description: "Rotate the top-level deployed Worker; refused in a workspace" },
  force: { type: "boolean" as const, description: "Override an unmet ttl guard only, for leak recovery: tokens under the overwritten key die" },
  check: {
    type: "boolean" as const,
    description: "With --env or --remote, report each root's age since its deployed flip and any pending rotation; exit non-zero past its maxAge",
  },
};

const DELETE_FLAGS = {
  config: CONFIG_FLAG,
  secrets: SECRETS_FLAG,
  env: {
    type: "string" as const,
    short: "e",
    description: "Delete it from the deployed Worker of this wrangler environment, with a Workers Scripts Edit token; refused in a workspace",
  },
  remote: { type: "boolean" as const, description: "Delete it from the top-level deployed Worker; refused in a workspace" },
};

function locate(root: string, config: string | undefined): { configPath: string; config: WranglerConfig } {
  const located = locateWorkerConfig(root, config);
  if ("message" in located) throw new CliError("invalid-args", [located.message, ...located.detail].join("\n"));
  return { configPath: resolve(root, located.file), config: located.config };
}

async function statusReport(root: string, flags: { config: string | undefined; secrets: string | undefined }): Promise<SecretStatusReport> {
  const { configPath, config } = locate(root, flags.config);
  const definitions = await loadDeclaredSecrets(configPath, flags.secrets);
  const { served } = resolveServedProfile(dirname(configPath), config, "dev");
  return assessLocalSecrets({ configPath, definitions: definitions ?? {}, config, served: readServedSecrets(config, served) });
}

/** Reads the deployed Worker's secret status, or undefined when no secrets declaration sits beside the config. @internal */
export async function readDeployedSecretStatus(
  root: string,
  flags: { config: string | undefined; secrets: string | undefined; env: string | undefined },
  deps: SecretCommandDeps,
): Promise<SecretStatusReport | undefined> {
  const { configPath, config } = locate(root, flags.config);
  return loadRemoteSecretStatus({
    configPath,
    config,
    env: flags.env ?? null,
    ...(flags.secrets === undefined ? {} : { module: flags.secrets }),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    credentials: deps.env ?? process.env,
  });
}

async function remoteReport(
  root: string,
  flags: { config: string | undefined; secrets: string | undefined; env: string | undefined },
  deps: SecretCommandDeps,
): Promise<SecretStatusReport> {
  const report = await readDeployedSecretStatus(root, flags, deps);
  if (report !== undefined) return report;
  throw new CliError(
    "invalid-args",
    `no secrets declaration at ${flags.secrets ?? SECRETS_MODULE_DEFAULT} beside the config, so no deployed secret is declared to check`,
  );
}

function printStatus(report: SecretStatusReport, json: boolean, ctx: CliContext | undefined): void {
  const stdout = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));
  if (json) stdout(JSON.stringify(report, null, 2));
  else stdout(renderSecretStatus(report, { style: ctx?.out ?? stylePlain, ...(ctx === undefined ? {} : { width: ctx.width }) }));
}

/** Builds the `forge cf secret` group: `status`, `set`, `rotate` and `delete`. @public */
export function createSecretCommand(deps: SecretCommandDeps = {}): CommandBase {
  const group = createCommand({
    name: "secret",
    description: "Inspect, set, rotate and delete the app's declared secrets — never showing a value",
  });
  const status = createCommand({
    name: "status",
    description:
      "Show each declared secret's local state under .forge/secrets — ok, missing, invalid or generated on first run — with the next step for each that is not ready, and each stray secret file. With --env X or --remote, show the deployed Worker's instead, with the ordered steps that make it ready to deploy. Exits non-zero while any step remains; under --check, only while a provided value is missing",
    flags: STATUS_FLAGS,
    async run(_args, flags, ctx) {
      if (flags.env !== undefined && flags.remote)
        throw new CliError("invalid-args", "--env names an environment's Worker and --remote the top level's; pass one");
      const remote = flags.env !== undefined || flags.remote;
      if (flags.check && !remote)
        throw new CliError("invalid-args", "--check judges a deployed Worker; pass --env X, or --remote for the top level");
      const root = deps.cwd ?? process.cwd();
      const report = remote ? await remoteReport(root, flags, deps) : await statusReport(root, flags);
      printStatus(report, Boolean(flags.json), ctx);
      if ((flags.check ? report.blocking : report.remaining) > 0) (ctx?.io.exit ?? exit)(1);
    },
  });
  const set = createCommand({
    name: "set",
    description:
      "Set a provided secret from stdin — typed with no echo at a terminal, or piped — after checking it against its declaration and its fixture: in .forge/secrets/provided.json, or with --env X or --remote on that deployed Worker, drafting it first when it does not exist. Never takes the value as an argument. With --adopt, carries one existing key into an absent root slot instead",
    flags: SET_FLAGS,
    args: { kind: "min", min: 1 },
    run: (args, flags, ctx) => runSecretSet(args, { ...flags, remote: Boolean(flags.remote), adopt: Boolean(flags.adopt) }, deps, ctx),
  });
  const rotate = createCommand({
    name: "rotate",
    description:
      "Rotate a key root without reading a value: with --env X or --remote, write a fresh value to the slot the deployed {ROOT}_ACTIVE does not name in one write and flip the selector in the wrangler config for the next deploy, once its guards are met; with no target, regenerate the local inactive slot in .forge/secrets/generated.json and flip env.dev's selector alone, guards skipped. With --check, report each root's age since its deployed flip instead",
    flags: ROTATE_FLAGS,
    args: { kind: "max", max: 1 },
    run: (args, flags, ctx) =>
      runSecretRotate(args, { ...flags, remote: Boolean(flags.remote), force: Boolean(flags.force), check: Boolean(flags.check) }, deps, ctx),
  });
  const remove = createCommand({
    name: "delete",
    description:
      "Delete a declared optional secret from the deployed Worker that --env X or --remote names, so `forge cf secret status` reports it optional absent. Refuses a required secret, a key root's material and an undeclared name, which `forge cf sync --prune` owns; a name the Worker does not hold is a no-op",
    flags: DELETE_FLAGS,
    args: { kind: "min", min: 1 },
    run: (args, flags, ctx) => runSecretDelete(args, { ...flags, remote: Boolean(flags.remote) }, deps, ctx),
  });
  addCommand(group, status);
  addCommand(group, set);
  addCommand(group, rotate);
  addCommand(group, remove);
  return group;
}
