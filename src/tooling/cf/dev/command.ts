import { lstatSync, rmSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import process, { exit } from "node:process";

import { listSecretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { runUnchecked } from "../../cli/proc";
import type { CliContext, CommandBase, SpawnSync } from "../../cli/types";
import { PLAIN } from "../../term/color";
import { readDeployment } from "../config/environment";
import type { WranglerDeployment } from "../config/types";
import { describeSecretsProblem, assessSecretsConfig } from "../secrets/config";
import { loadSecretDeclaration } from "../secrets/declaration";
import { emptyEnvFile } from "../secrets/env-file";
import { loadFixtureEnv } from "../secrets/fixture-env";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { localSecretPaths, readProvided, syncGenerated } from "../secrets/local";
import { assessLocalSecrets, renderSecretStatus } from "../secrets/status";
import type { WranglerConfig } from "../types";
import { appendForgeDev, FORGE_DEV_DEFINE_ARG } from "./conditions";
import { locateWorkerConfig } from "./deploy";
import { buildDevProfile, DEV_SETTINGS_FILE, describeDevSettingsProblem, LOCAL_PROTOCOL, readDevSettings } from "./settings";
import type { DevProfile } from "./types";

const DEV_FLAGS = {
  tests: {
    type: "boolean" as const,
    description:
      "Serve the tests profile: the committed secrets.fixtures.ts values instead of .forge/secrets, reading and writing nothing there, on port 8788 with no live reload and no interactive prompt, on a state directory cleared first",
  },
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
};

const SITE_ORIGIN = "SITE_ORIGIN";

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

function servedConfig(root: string): { path: string; config: WranglerConfig } {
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

function refuseOwnedVars(profile: DevProfile, owned: ReadonlySet<string>): void {
  const named = Object.keys(profile.vars).filter((name) => owned.has(name));
  if (named.length === 0) return;
  throw new CliError(
    "invalid-args",
    `\`${DEV_SETTINGS_FILE}\` \`${profile.name}.vars\` names ${named.join(", ")}, which forge cf dev sets itself: SITE_ORIGIN to the profile's origin, and each secret, slot and selector from the secrets declaration and the wrangler config`,
  );
}

function clearState(configDir: string, persistTo: string): void {
  const parts = normalize(persistTo)
    .split(/[\\/]/)
    .filter((part) => part !== "" && part !== ".");
  for (let depth = 1; depth <= parts.length; depth++) {
    if (lstatSync(join(configDir, ...parts.slice(0, depth)), { throwIfNoEntry: false })?.isSymbolicLink() === true) {
      throw new CliError(
        "invalid-args",
        `\`${parts.slice(0, depth).join("/")}\` is a symbolic link; forge cf dev --tests clears its state directory only at its own path, so replace the link with a directory`,
      );
    }
  }
  rmSync(join(configDir, ...parts), { recursive: true, force: true });
}

function refuseConfigDrift(config: WranglerConfig, definitions: SecretDefinitions, prefix: string): void {
  const problems = assessSecretsConfig(config, definitions).filter((problem) => problem.prefix === prefix);
  if (problems.length === 0) return;
  throw new CliError(
    "invalid-args",
    [...problems.map(describeSecretsProblem), "run `forge cf sync --commit` to fix the wrangler config"].join("\n"),
  );
}

function refuseNotReady(io: DevIO, configPath: string, definitions: SecretDefinitions, config: WranglerConfig): never {
  const report = assessLocalSecrets({ configPath, definitions, config });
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
  if (assessLocalSecrets({ configPath, definitions, config }).remaining > 0) refuseNotReady(io, configPath, definitions, config);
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
  const selectors = new Set(listSecretBindingNames(definitions).selectors);
  try {
    const { env } = await loadFixtureEnv(configPath, flags.secrets === undefined ? {} : { module: flags.secrets });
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

/** Builds `forge cf dev`: `wrangler dev` under the `forge-dev` condition with `__FORGE_DEV__` defined, serving the `dev` profile or, under `--tests`, the `tests` profile as `.forge/settings.json` overrides it, every declared secret passed in its env from `.forge/secrets` or, under `--tests`, the committed fixtures, and an empty `--env-file`; exits as wrangler exits. @public */
export function createDevCommand(spawn?: SpawnSync, cwd?: string): CommandBase {
  return createCommand({
    name: "dev",
    description:
      "Run `wrangler dev` with forge's development modules armed and the app's secrets passed in its env: generated key roots and provided values from .forge/secrets, or the committed fixtures under --tests. It serves the dev profile (env dev on https://127.0.0.1:8787, live reload on, state in .wrangler/state) or, under --tests, the tests profile (env dev on https://127.0.0.1:8788, live reload and wrangler's interactive prompt off, state in .wrangler/test-state cleared first), with SITE_ORIGIN set to the served origin, or to the profile's `origin` where a proxy or tunnel serves the app on another https origin. .forge/settings.json overrides either profile, and the define reaches only the app's Worker, never a `with` one. Refuses to start while the wrangler config disagrees with the secrets declaration or a local value is missing, printing what `forge cf secret status` prints. It takes only its own flags and passes wrangler no other argument",
    flags: DEV_FLAGS,
    args: { kind: "none" },
    async run(_args, flags, ctx) {
      const io = devIO(ctx);
      const root = cwd ?? process.cwd();
      const { path: configPath, config } = servedConfig(root);
      const configDir = dirname(configPath);
      const settings = readDevSettings(configDir);
      if (!settings.ok) throw new CliError("invalid-args", describeDevSettingsProblem(settings.error));
      const profile = buildDevProfile(flags.tests ? "tests" : "dev", settings.data);
      const served = readDeployment(config, profile.env);
      if (!served.ok) {
        throw new CliError(
          "invalid-args",
          `\`${profile.env}\` is not an environment the wrangler config declares — declare \`env.${profile.env}\`, or name one it declares as \`${profile.name}.env\` in ${DEV_SETTINGS_FILE}`,
        );
      }
      const definitions = await declaration(configPath, flags.secrets);
      const names = definitions === undefined ? { required: [], selectors: [] } : listSecretBindingNames(definitions);
      refuseOwnedVars(profile, new Set([...names.required, ...names.selectors, ...(served.data.effective.secrets?.required ?? []), SITE_ORIGIN]));
      let values: Record<string, string> = {};
      if (definitions !== undefined) {
        // Under an `--env` the config states no `env` block for, wrangler serves the top level.
        refuseConfigDrift(config, definitions, config.env === undefined ? "" : served.data.prefix);
        values = await secretValues(io, configPath, definitions, config, { secrets: flags.secrets, fixtures: profile.name === "tests" });
      }
      const envFile = emptyEnvFile(configDir);
      if (profile.clearState) clearState(configDir, profile.persistTo);
      const argv = [
        "dev",
        "--define",
        FORGE_DEV_DEFINE_ARG,
        "--env-file",
        envFile,
        `--config=${configPath}`,
        ...profile.with.map((file) => `--config=${resolve(configDir, file)}`),
        `--env=${profile.env}`,
        `--ip=${profile.ip}`,
        `--port=${profile.port}`,
        `--local-protocol=${LOCAL_PROTOCOL}`,
        `--live-reload=${profile.liveReload}`,
        `--show-interactive-dev-session=${profile.interactive}`,
        `--persist-to=${join(configDir, profile.persistTo)}`,
        ...Object.entries(profile.vars).map(([name, value]) => `--var=${name}:${value}`),
        `--var=${SITE_ORIGIN}:${profile.origin}`,
      ];
      const outcome = runUnchecked(
        "wrangler",
        argv,
        {
          cwd: root,
          env: childEnv(
            { ...values, [SITE_ORIGIN]: profile.origin },
            withheldNames(served.data.effective, [...names.required, ...names.selectors]),
          ),
        },
        spawn,
      );
      if (outcome.spawnError !== undefined) throw new CliError("external", `wrangler could not be started: ${outcome.spawnError}`);
      if (outcome.code !== 0) io.quit(outcome.code);
    },
  });
}
