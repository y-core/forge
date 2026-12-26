import process from "node:process";

import { isIsoInstant } from "../../../config/iso-instant";
import { addCommand, createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import type { CliContext, CommandBase } from "../../cli/types";
import { createCfClient } from "../api/client";
import { WORKERS_SCRIPTS_EDIT_PERMISSION, WORKERS_SCRIPTS_READ_PERMISSION } from "../api/endpoints";
import type { CfClient } from "../api/types";
import { resolveCfAuth } from "../auth";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { findDefinition } from "../secrets/names";
import { describeSecretsWriteFailure, requireRemoteSecretNames, requireSecretsTarget, writeSecrets } from "../secrets/remote";
import { isRemoteTarget, locateSecretsConfig, refuseSandboxed, requireDeclaredSecrets } from "../secrets/resolve";
import type { SecretCommandDeps, SecretsTarget } from "../secrets/types";

const MAINTENANCE_BINDING = "MAINTENANCE_MODE";

type TargetFlags = { readonly config?: string | undefined; readonly env?: string | undefined; readonly remote: boolean };
type OnFlags = TargetFlags & { readonly secrets?: string | undefined; readonly until?: string | undefined };

interface DeployedWorker {
  readonly target: SecretsTarget;
  readonly client: CfClient;
  readonly accountId: string;
  readonly names: readonly string[] | null;
}

const TARGET_FLAGS = {
  config: {
    type: "string" as const,
    short: "c",
    description: "Path to the wrangler config; the first of wrangler.json, wrangler.jsonc or wrangler.toml here by default",
  },
  env: { type: "string" as const, short: "e", description: "The deployed Worker of this wrangler environment" },
  remote: { type: "boolean" as const, description: "The top-level deployed Worker" },
};

const ON_FLAGS = {
  ...TARGET_FLAGS,
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
  until: {
    type: "string" as const,
    description:
      "The ISO-8601 instant, with a zone, maintenance is expected to end, sent to visitors as Retry-After; the app stays closed past it until `off`",
  },
};

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

function requireRemoteTarget(verb: string, flags: TargetFlags): void {
  if (isRemoteTarget(flags)) return;
  refuse(
    `\`forge cf maintenance ${verb}\` addresses a deployed Worker: pass --env X, or --remote for the top level. Locally, \`forge cf secret set ${MAINTENANCE_BINDING}\` switches it on`,
  );
}

function switchValue(until: string | undefined, now: number): string {
  if (until === undefined) return "on";
  if (!isIsoInstant(until)) {
    refuse(
      `--until takes an ISO-8601 instant with a zone, such as 2027-01-31T18:00:00Z, and ${JSON.stringify(until)} is not one; nothing was written`,
    );
  }
  if (Date.parse(until) <= now) refuse(`--until ${until} has already passed; nothing was written`);
  return until;
}

async function readWorker(flags: TargetFlags, scope: string, deps: SecretCommandDeps): Promise<DeployedWorker> {
  const { config } = locateSecretsConfig(deps.cwd ?? process.cwd(), flags.config);
  const target = requireSecretsTarget(config, flags.env ?? null);
  const auth = await resolveCfAuth({ env: deps.env ?? process.env, scope, accountId: target.accountId, fetch: deps.fetch });
  const client = createCfClient(auth, deps.fetch);
  const names = await requireRemoteSecretNames(client, auth.accountId, target.scriptName);
  return { target, client, accountId: auth.accountId, names };
}

async function writeSwitch(worker: DeployedWorker, value: string | null, unchanged: string): Promise<void> {
  const { target, client, accountId } = worker;
  const written = await writeSecrets(client, accountId, target, { [MAINTENANCE_BINDING]: value }, { draft: false });
  if (!written.ok) throw new CliError("external", `${target.scriptName} ${unchanged}: ${describeSecretsWriteFailure(written.error, target)}`);
}

function printLine(ctx: CliContext | undefined, message: string): void {
  if (ctx === undefined) process.stdout.write(`${message}\n`);
  else ctx.io.stdout(message);
}

async function runMaintenanceOn(flags: OnFlags, deps: SecretCommandDeps, ctx?: CliContext): Promise<void> {
  requireRemoteTarget("on", flags);
  const value = switchValue(flags.until, (deps.now ?? Date.now)());
  refuseSandboxed(deps.env ?? process.env, "a deployed Worker is put under maintenance on the host");
  const { configPath } = locateSecretsConfig(deps.cwd ?? process.cwd(), flags.config);
  const definitions = await requireDeclaredSecrets(configPath, flags.secrets, `${MAINTENANCE_BINDING} is not declared; nothing was written`);
  const definition = findDefinition(definitions, MAINTENANCE_BINDING);
  if (definition?.kind !== "provided" || definition.optional !== true) {
    refuse(
      `the app does not declare ${MAINTENANCE_BINDING} as an optional provided secret: add \`${MAINTENANCE_BINDING}: MAINTENANCE_SECRET\`, from @y-core/forge/app, to defineSecrets, and deploy a version whose applyMiddlewareChain passes \`maintenance\`; nothing was written`,
    );
  }

  const worker = await readWorker(flags, WORKERS_SCRIPTS_EDIT_PERMISSION, deps);
  const { scriptName } = worker.target;
  if (worker.names === null) refuse(`${scriptName} does not exist, so there is nothing to close; deploy it first`);
  await writeSwitch(worker, value, "was not put under maintenance");
  const end = flags.until === undefined ? "" : `, expected to end at ${flags.until}`;
  printLine(ctx, `${scriptName} is under maintenance${end}; \`forge cf maintenance off\` reopens it`);
  printLine(
    ctx,
    "A deployed version whose applyMiddlewareChain passes no `maintenance` ignores the switch, and this command cannot see whether it does: confirm a closed route answers 503",
  );
}

async function runMaintenanceOff(flags: TargetFlags, deps: SecretCommandDeps, ctx?: CliContext): Promise<void> {
  requireRemoteTarget("off", flags);
  refuseSandboxed(deps.env ?? process.env, "a deployed Worker is reopened on the host");
  const worker = await readWorker(flags, WORKERS_SCRIPTS_EDIT_PERMISSION, deps);
  const { scriptName } = worker.target;
  if (!worker.names?.includes(MAINTENANCE_BINDING)) {
    printLine(
      ctx,
      worker.names === null ? `${scriptName} does not exist; nothing to reopen` : `${scriptName} is not under maintenance; nothing to reopen`,
    );
    return;
  }
  await writeSwitch(worker, null, "was not reopened");
  printLine(ctx, `${scriptName} is open again`);
}

async function runMaintenanceStatus(flags: TargetFlags, deps: SecretCommandDeps, ctx?: CliContext): Promise<void> {
  requireRemoteTarget("status", flags);
  const { target, names } = await readWorker(flags, WORKERS_SCRIPTS_READ_PERMISSION, deps);
  if (names === null) printLine(ctx, `${target.scriptName} does not exist`);
  else printLine(ctx, `maintenance is ${names.includes(MAINTENANCE_BINDING) ? "on" : "off"} for ${target.scriptName}`);
}

/** Builds the `forge cf maintenance` group: `on`, `off` and `status`. @internal */
export function createMaintenanceCommand(deps: SecretCommandDeps = {}): CommandBase {
  const group = createCommand({
    name: "maintenance",
    description: "Close a deployed app to all but its open routes, reopen it, or show which it is",
  });
  const on = createCommand({
    name: "on",
    description: `Set ${MAINTENANCE_BINDING} on the deployed Worker that --env X or --remote names, so every route but the open ones answers 503; run again to change --until. Refused in a workspace`,
    flags: ON_FLAGS,
    run: (_args, flags, ctx) => runMaintenanceOn({ ...flags, remote: Boolean(flags.remote) }, deps, ctx),
  });
  const off = createCommand({
    name: "off",
    description: `Delete ${MAINTENANCE_BINDING} from the deployed Worker that --env X or --remote names, reopening every route; one that is not set is a no-op. Refused in a workspace`,
    flags: TARGET_FLAGS,
    run: (_args, flags, ctx) => runMaintenanceOff({ ...flags, remote: Boolean(flags.remote) }, deps, ctx),
  });
  const status = createCommand({
    name: "status",
    description: `Show whether ${MAINTENANCE_BINDING} is set on the deployed Worker that --env X or --remote names; Cloudflare never returns its value, so not the expected end`,
    flags: TARGET_FLAGS,
    run: (_args, flags, ctx) => runMaintenanceStatus({ ...flags, remote: Boolean(flags.remote) }, deps, ctx),
  });
  addCommand(group, on);
  addCommand(group, off);
  addCommand(group, status);
  return group;
}
