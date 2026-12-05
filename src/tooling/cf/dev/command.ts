import { dirname, relative, resolve } from "node:path";
import process, { exit } from "node:process";

import { secretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { runUnchecked } from "../../cli/proc";
import type { CliContext, CommandBase, SpawnSync } from "../../cli/types";
import { PLAIN } from "../../term/color";
import { readDeployment } from "../config/environment";
import { loadWranglerConfig } from "../config/parse";
import type { WranglerDeployment } from "../config/types";
import { describeSecretsProblem, judgeSecretsConfig } from "../secrets/config";
import { loadSecretDeclaration } from "../secrets/declaration";
import { emptyEnvFile } from "../secrets/env-file";
import { fixtureEnv } from "../secrets/fixture-env";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { localSecretPaths, readProvided, syncGenerated } from "../secrets/local";
import { localSecretStatus, renderSecretStatus } from "../secrets/status";
import type { WranglerConfig } from "../types";
import { appendForgeDev, FORGE_DEV_DEFINE_ARG } from "./conditions";
import { locateWorkerConfig, parseDeployArgs } from "./deploy";

const DEV_FLAGS = {
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
  fixtures: {
    type: "boolean" as const,
    description: "Serve the committed secrets.fixtures.ts values instead of .forge/secrets, reading and writing nothing there",
  },
};

interface DevIO {
  stdout: (message: string) => void;
  stderr: (message: string) => void;
  quit: (code: number) => never;
  ctx: CliContext | undefined;
}

function devIO(ctx: CliContext | undefined): DevIO {
  return {
    stdout: ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`)),
    stderr: ctx?.io.stderr ?? ((message: string) => process.stderr.write(`${message}\n`)),
    quit: ctx?.io.exit ?? exit,
    ctx,
  };
}

function servedConfig(root: string, named: string | undefined): { path: string; config: WranglerConfig } {
  if (named !== undefined) return { path: resolve(root, named), config: loadWranglerConfig(resolve(root, named)).config };
  const located = locateWorkerConfig(root, undefined);
  if ("message" in located) throw new CliError("invalid-args", [located.message, ...located.detail].join("\n"));
  return { path: resolve(root, located.file), config: located.config };
}

async function declaration(configPath: string, module: string | undefined): Promise<SecretDefinitions | undefined> {
  try {
    return await loadSecretDeclaration(dirname(configPath), module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new CliError("invalid-args", error.message);
  }
}

function refusePassthrough(envFiles: readonly string[], vars: readonly string[], declared: ReadonlySet<string>): void {
  if (envFiles.length > 0) {
    throw new CliError("invalid-args", "`--env-file` is forge cf dev's own: it passes an empty one, so no file beside the config supplies a value");
  }
  const named = vars.map((entry) => entry.split(":")[0]?.trim() ?? "").filter((name) => declared.has(name));
  if (named.length > 0) {
    throw new CliError(
      "invalid-args",
      `\`--var\` names ${named.join(", ")}, which the secrets declaration supplies — drop it from the passthrough`,
    );
  }
}

function refuseConfigDrift(config: WranglerConfig, definitions: SecretDefinitions, prefix: string): void {
  const problems = judgeSecretsConfig(config, definitions).filter((problem) => problem.prefix === prefix);
  if (problems.length === 0) return;
  throw new CliError(
    "invalid-args",
    [...problems.map(describeSecretsProblem), "run `forge cf sync --commit` to fix the wrangler config"].join("\n"),
  );
}

function refuseNotReady(io: DevIO, configPath: string, definitions: SecretDefinitions, config: WranglerConfig): never {
  const report = localSecretStatus({ configPath, definitions, config });
  io.stderr(renderSecretStatus(report, { style: io.ctx?.err ?? PLAIN, ...(io.ctx === undefined ? {} : { width: io.ctx.width }) }));
  return io.quit(1);
}

/** Every value from `.forge/secrets`, both files brought in step first; refuses with the status report while any step remains. */
function localValues(io: DevIO, configPath: string, definitions: SecretDefinitions, config: WranglerConfig): Record<string, string> {
  const synced = syncGenerated(configPath, definitions);
  if (!synced.ok) refuseNotReady(io, configPath, definitions, config);
  const { values, generated, pruned } = synced.data;
  const file = relative(dirname(configPath), localSecretPaths(configPath).generated);
  if (generated.length > 0) io.stdout(`generated ${generated.join(", ")} into ${file}`);
  if (pruned.length > 0) io.stdout(`pruned ${pruned.join(", ")} from ${file}: no key root declares it`);
  if (localSecretStatus({ configPath, definitions, config }).remaining > 0) refuseNotReady(io, configPath, definitions, config);
  const provided = readProvided(configPath, definitions);
  if (!provided.ok) refuseNotReady(io, configPath, definitions, config);
  return { ...values, ...provided.data };
}

async function secretValues(
  io: DevIO,
  configPath: string,
  definitions: SecretDefinitions,
  config: WranglerConfig,
  flags: { secrets: string | undefined; fixtures: boolean },
): Promise<Record<string, string>> {
  if (!flags.fixtures) return localValues(io, configPath, definitions, config);
  const selectors = new Set(secretBindingNames(definitions).selectors);
  try {
    const { env } = await fixtureEnv(configPath, flags.secrets === undefined ? {} : { module: flags.secrets });
    return Object.fromEntries(Object.entries(env).filter(([name]) => !selectors.has(name)));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new CliError("invalid-args", error.message);
  }
}

/** Every name wrangler would bind from a same-named shell variable: each served var and required secret, plus every declared binding and selector. */
function withheldNames(served: WranglerDeployment, declared: readonly string[]): ReadonlySet<string> {
  return new Set([...Object.keys(served.vars ?? {}), ...(served.secrets?.required ?? []), ...declared]);
}

function childEnv(values: Readonly<Record<string, string>>, withheld: ReadonlySet<string>): typeof process.env {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !withheld.has(name)));
  return { ...inherited, ...values, WRANGLER_BUILD_CONDITIONS: appendForgeDev(process.env.WRANGLER_BUILD_CONDITIONS) };
}

/** Builds `forge cf dev`: `wrangler dev` under the `forge-dev` condition with `__FORGE_DEV__` defined, every declared secret passed in its env from `.forge/secrets` or, under `--fixtures`, the committed fixtures, and an empty `--env-file`; exits as wrangler exits. @public */
export function createDevCommand(spawn?: SpawnSync, cwd?: string): CommandBase {
  return createCommand({
    name: "dev",
    description:
      "Run `wrangler dev` with forge's development modules armed and the app's secrets passed in its env: generated key roots and provided values from .forge/secrets, or the committed fixtures under --fixtures. Refuses to start while the wrangler config disagrees with the secrets declaration or a local value is missing, printing what `forge cf secret status` prints. With several -c configs the define reaches only the first, so put the app's config first. Pass wrangler's own flags after --, as in `forge cf dev -- --port 8788`",
    flags: DEV_FLAGS,
    args: { kind: "min", min: 0 },
    async run(args, flags, ctx) {
      const io = devIO(ctx);
      const root = cwd ?? process.cwd();
      const parsed = parseDeployArgs(args);
      const { path: configPath, config } = servedConfig(root, parsed.configs[0]);
      const served = readDeployment(config, parsed.env ?? null);
      if (!served.ok) throw new CliError("invalid-args", `\`${parsed.env}\` is not an environment the wrangler config declares`);
      const definitions = await declaration(configPath, flags.secrets);
      const names = definitions === undefined ? { required: [], selectors: [] } : secretBindingNames(definitions);
      refusePassthrough(parsed.envFiles, parsed.vars, new Set([...names.required, ...names.selectors]));
      let values: Record<string, string> = {};
      if (definitions !== undefined) {
        // Under an `--env` the config states no `env` block for, wrangler serves the top level.
        refuseConfigDrift(config, definitions, config.env === undefined ? "" : served.data.prefix);
        values = await secretValues(io, configPath, definitions, config, { secrets: flags.secrets, fixtures: Boolean(flags.fixtures) });
      }
      const argv = ["dev", "--define", FORGE_DEV_DEFINE_ARG, "--env-file", emptyEnvFile(dirname(configPath)), ...args];
      const outcome = runUnchecked(
        "wrangler",
        argv,
        { cwd: root, env: childEnv(values, withheldNames(served.data.effective, [...names.required, ...names.selectors])) },
        spawn,
      );
      if (outcome.spawnError !== undefined) throw new CliError("external", `wrangler could not be started: ${outcome.spawnError}`);
      if (outcome.code !== 0) io.quit(outcome.code);
    },
  });
}
