import { lstatSync, rmSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import process, { exit } from "node:process";

import { listSecretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import { runUnchecked } from "../../cli/proc";
import type { CliContext, CommandBase, RunOutcome, SpawnSync } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { declaresEnvironment, readDeployment, TEST_ENVIRONMENT } from "../config/environment";
import type { ResolvedDeployment, WranglerDeployment } from "../config/types";
import { describeSecretsProblem, describeSecretsRemedy, assessSecretsConfig, readServedSecrets } from "../secrets/config";
import { loadSecretDeclaration } from "../secrets/declaration";
import { emptyEnvFile } from "../secrets/env-file";
import { loadFixtureEnv } from "../secrets/fixture-env";
import { SECRETS_MODULE_DEFAULT } from "../secrets/fixtures";
import { localSecretPaths, readProvided, syncGenerated } from "../secrets/local";
import { assessLocalSecrets, renderSecretStatus } from "../secrets/status";
import type { ServedSecrets } from "../secrets/types";
import type { WranglerConfig } from "../types";
import { appendForgeDev, FORGE_DEV_DEFINE_ARG } from "./conditions";
import { locateWorkerConfig } from "./deploy";
import {
  composeDevProfile,
  DEV_SETTINGS_FILE,
  describeDevSettingsProblem,
  describePortClash,
  findPortClash,
  LOCAL_PROTOCOL,
  readDevBlock,
  readDevOverride,
  readDevSettings,
} from "./settings";
import { acquireStateLock } from "./state-lock";
import type { DevOverride, DevProfile, DevProfileName, DevProfileOptions, ServedDevProfile, StateLockDeps } from "./types";

const DEV_FLAGS = {
  tests: {
    type: "boolean" as const,
    description:
      "Serve the tests profile: `env.test` with the committed secrets.fixtures.ts values instead of .forge/secrets, reading and writing nothing there, on port 8788 with no live reload and no interactive prompt, on a state directory cleared first and held by one --tests run at a time",
  },
  secrets: {
    type: "string" as const,
    description: `The module declaring the app's secrets, beside the wrangler config. Defaults to ${SECRETS_MODULE_DEFAULT}`,
  },
  ip: {
    type: "string" as const,
    description:
      "The address the served profile listens on for this run, over the wrangler config's `dev` block (the dev profile), .forge/settings.json (the tests profile) and the default: an IPv4 address or `localhost`",
  },
  port: {
    type: "string" as const,
    description:
      "The port the served profile listens on for this run, over the wrangler config's `dev` block (the dev profile), .forge/settings.json (the tests profile) and the default: a whole number from 1 to 65535",
  },
  origin: {
    type: "string" as const,
    description:
      "The public origin the served profile reports as SITE_ORIGIN for this run, over .forge/settings.json and the default: an https origin with no path, query, fragment or userinfo",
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

function servedConfig(root: string, named?: string): { path: string; config: WranglerConfig } {
  const located = locateWorkerConfig(root, named);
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

function declaredSecretNames(definitions: SecretDefinitions | undefined): string[] {
  if (definitions === undefined) return [];
  const names = listSecretBindingNames(definitions);
  return [...names.required, ...names.optional, ...names.selectors];
}

function refuseOwnedVars(profile: DevProfile, served: ResolvedDeployment, secretNames: readonly string[]): void {
  const owned = new Set([...secretNames, ...(served.effective.secrets?.required ?? []), SITE_ORIGIN]);
  const named = Object.keys(profile.vars).filter((name) => owned.has(name));
  if (named.length === 0) return;
  throw new CliError(
    "invalid-args",
    `\`${DEV_SETTINGS_FILE}\` \`${profile.name}.vars\` names ${named.join(", ")}, which forge cf dev sets itself: SITE_ORIGIN to the profile's origin, and each secret, slot and selector from the secrets declaration and the wrangler config`,
  );
}

function stateSegments(persistTo: string): string[] {
  return normalize(persistTo)
    .split(/[\\/]/)
    .filter((part) => part !== "" && part !== ".");
}

function refuseLinkedState(configDir: string, parts: readonly string[]): void {
  for (let depth = 1; depth <= parts.length; depth++) {
    if (lstatSync(join(configDir, ...parts.slice(0, depth)), { throwIfNoEntry: false })?.isSymbolicLink() === true) {
      throw new CliError(
        "invalid-args",
        `\`${parts.slice(0, depth).join("/")}\` is a symbolic link; forge cf dev --tests clears its state directory only at its own path, so replace the link with a directory`,
      );
    }
  }
}

function clearState(configDir: string, parts: readonly string[]): void {
  rmSync(join(configDir, ...parts), { recursive: true, force: true });
}

function holdTestsState(configDir: string, profile: DevProfile, deps: StateLockDeps | undefined): () => void {
  const parts = stateSegments(profile.persistTo);
  refuseLinkedState(configDir, parts);
  return acquireStateLock(join(configDir, ...parts), parts.join("/"), profile, deps);
}

function refuseConfigDrift(config: WranglerConfig, definitions: SecretDefinitions, prefix: string): void {
  const problems = assessSecretsConfig(config, definitions).filter((problem) => problem.prefix === prefix);
  if (problems.length === 0) return;
  throw new CliError("invalid-args", problems.map((problem) => `${describeSecretsProblem(problem)}: ${describeSecretsRemedy(problem)}`).join("\n"));
}

interface SecretsInput {
  readonly configPath: string;
  readonly definitions: SecretDefinitions;
  readonly config: WranglerConfig;
  readonly served: ServedSecrets;
}

function refuseNotReady(io: DevIO, input: SecretsInput): never {
  const report = assessLocalSecrets(input);
  io.stderr(renderSecretStatus(report, { style: io.ctx?.err ?? stylePlain, ...(io.ctx === undefined ? {} : { width: io.ctx.width }) }));
  return io.quit(1);
}

function localValues(io: DevIO, input: SecretsInput): Record<string, string> {
  const { configPath, definitions } = input;
  const synced = syncGenerated(configPath, definitions);
  if (!synced.ok) refuseNotReady(io, input);
  const { values, generated, pruned } = synced.data;
  const file = relative(dirname(configPath), localSecretPaths(configPath).generated);
  if (generated.length > 0) io.stdout(`generated ${generated.join(", ")} into ${file}`);
  if (pruned.length > 0) io.stdout(`pruned ${pruned.join(", ")} from ${file}: no key root declares it`);
  if (assessLocalSecrets(input).remaining > 0) refuseNotReady(io, input);
  const provided = readProvided(configPath, definitions);
  if (!provided.ok) refuseNotReady(io, input);
  return { ...values, ...provided.data };
}

async function secretValues(
  io: DevIO,
  input: SecretsInput,
  flags: { secrets: string | undefined; fixtures: boolean },
): Promise<Record<string, string>> {
  if (!flags.fixtures) return localValues(io, input);
  const { configPath, definitions } = input;
  const selectors = new Set(listSecretBindingNames(definitions).selectors);
  try {
    const { env } = await loadFixtureEnv(configPath, flags.secrets === undefined ? {} : { module: flags.secrets });
    return Object.fromEntries(Object.entries(env).filter(([name]) => !selectors.has(name)));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new CliError("invalid-args", error.message);
  }
}

function withheldNames(served: WranglerDeployment, declared: readonly string[]): ReadonlySet<string> {
  return new Set([...Object.keys(served.vars ?? {}), ...(served.secrets?.required ?? []), ...declared]);
}

function childEnv(values: Readonly<Record<string, string>>, withheld: ReadonlySet<string>): typeof process.env {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !withheld.has(name)));
  return { ...inherited, ...values, WRANGLER_BUILD_CONDITIONS: appendForgeDev(process.env.WRANGLER_BUILD_CONDITIONS) };
}

/** The profile `forge cf dev` serves under `name` and the deployment it serves, refusing settings it cannot read, a `dev` block it cannot serve, `dev` and `tests` on one port, and an environment the wrangler config does not declare. @internal */
export function resolveServedProfile(
  configDir: string,
  config: WranglerConfig,
  name: DevProfileName,
  override: DevOverride = {},
): { profile: DevProfile; served: ResolvedDeployment } {
  const settings = readDevSettings(configDir);
  if (!settings.ok) throw new CliError("invalid-args", describeDevSettingsProblem(settings.error));
  const block = readDevBlock(config);
  if (!block.ok) throw new CliError("invalid-args", block.error.join("\n"));
  const clash = findPortClash(name, settings.data, block.data, override);
  if (clash !== undefined) throw new CliError("invalid-args", describePortClash(clash));
  const profile = composeDevProfile(name, settings.data, override, block.data);
  if (name === "tests" && !declaresEnvironment(config, TEST_ENVIRONMENT)) {
    throw new CliError(
      "invalid-args",
      "`forge cf dev --tests` serves `env.test`, which the wrangler config does not declare: declare `env.test` with the bindings and `vars` a test run needs, each root's selector among them, and a `secrets.required` listing every declared secret, the optional ones included",
    );
  }
  const served = readDeployment(config, profile.env);
  if (!served.ok) {
    throw new CliError(
      "invalid-args",
      `\`${profile.env}\` is not an environment the wrangler config declares — declare \`env.${profile.env}\`, or name one it declares as \`${profile.name}.env\` in ${DEV_SETTINGS_FILE}`,
    );
  }
  return { profile, served: served.data };
}

/** The vars, address and origin `forge cf dev` serves `options.profile` with from `root`, rejecting where it would refuse the settings, the environment or a var it sets itself. @public */
export async function buildDevProfile(root: string = process.cwd(), options: DevProfileOptions = {}): Promise<ServedDevProfile> {
  const { path, config } = servedConfig(root, options.config);
  const { profile, served } = resolveServedProfile(dirname(path), config, options.profile ?? "dev");
  refuseOwnedVars(profile, served, declaredSecretNames(await declaration(path, options.secrets)));
  return { vars: { ...served.effective.vars, ...profile.vars, [SITE_ORIGIN]: profile.origin }, ip: profile.ip, origin: profile.origin };
}

/** Builds `forge cf dev`: `wrangler dev` under the `forge-dev` condition, each declared secret passed in its env. @public */
export function createDevCommand(spawn?: SpawnSync, cwd?: string, stateLock?: StateLockDeps): CommandBase {
  return createCommand({
    name: "dev",
    description:
      "Run `wrangler dev` with forge's development modules armed and the app's secrets passed in its env: generated key roots and provided values from .forge/secrets, or the committed fixtures under --tests. It serves the dev profile (env dev on the address and port of the wrangler config's `dev` block, https://127.0.0.1:8787 where it states none, live reload on, state in .wrangler/state) or, under --tests, the tests profile (env test on https://127.0.0.1:8788, live reload and wrangler's interactive prompt off, state in .wrangler/test-state cleared first, refusing while another --tests run holds it), with SITE_ORIGIN set to the served origin, or to the profile's `origin` where a proxy or tunnel serves the app on another https origin. A `dev` block must state `local_protocol` https, which devctl routes by. .forge/settings.json overrides either profile's origin, state and `with`, the tests profile's address, and the dev profile's env and vars. --ip, --port and --origin override the served one for a run, and the define reaches only the app's Worker, never a `with` one. Refuses to start while the wrangler config disagrees with the secrets declaration or a required local value is missing, printing what `forge cf secret status` prints. It takes only its own flags and passes wrangler no other argument",
    flags: DEV_FLAGS,
    args: { kind: "none" },
    async run(_args, flags, ctx) {
      const io = devIO(ctx);
      const root = cwd ?? process.cwd();
      const override = readDevOverride({ ip: flags.ip, port: flags.port, origin: flags.origin });
      if (!override.ok) throw new CliError("invalid-args", override.error.join("\n"));
      const { path: configPath, config } = servedConfig(root);
      const configDir = dirname(configPath);
      const { profile, served } = resolveServedProfile(configDir, config, flags.tests ? "tests" : "dev", override.data);
      const definitions = await declaration(configPath, flags.secrets);
      const secretNames = declaredSecretNames(definitions);
      refuseOwnedVars(profile, served, secretNames);
      let values: Record<string, string> = {};
      if (definitions !== undefined) {
        // Under an `--env` the config states no `env` block for, wrangler serves the top level.
        refuseConfigDrift(config, definitions, config.env === undefined ? "" : served.prefix);
        const input = { configPath, definitions, config, served: readServedSecrets(config, served) };
        values = await secretValues(io, input, { secrets: flags.secrets, fixtures: profile.name === "tests" });
      }
      const envFile = emptyEnvFile(configDir);
      const release = profile.clearState ? holdTestsState(configDir, profile, stateLock) : undefined;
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
      let outcome: RunOutcome;
      try {
        if (profile.clearState) clearState(configDir, stateSegments(profile.persistTo));
        outcome = runUnchecked(
          "wrangler",
          argv,
          { cwd: root, env: childEnv({ ...values, [SITE_ORIGIN]: profile.origin }, withheldNames(served.effective, secretNames)) },
          spawn,
        );
      } finally {
        release?.();
      }
      if (outcome.spawnError !== undefined) throw new CliError("external", `wrangler could not be started: ${outcome.spawnError}`);
      if (outcome.code !== 0) io.quit(outcome.code);
    },
  });
}
