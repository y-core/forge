import { basename, dirname, relative, resolve } from "node:path";
import process from "node:process";

import { secretValueStates } from "../../../config/secrets";
import type { ProvidedSecretDefinition, SecretDefinitions } from "../../../config/types";
import { CliError } from "../../cli/errors";
import { readSecretInput } from "../../cli/secret-input";
import type { CliContext } from "../../cli/types";
import { createCfClient } from "../api/client";
import { WORKERS_SCRIPTS_EDIT_PERMISSION } from "../api/endpoints";
import { resolveCfAuth } from "../auth";
import { locateWorkerConfig } from "../dev/deploy";
import type { CfAuth } from "../types";
import { loadSecretDeclaration } from "./declaration";
import { loadSecretFixtures, SECRETS_MODULE_DEFAULT } from "./fixtures";
import { localSecretPaths, readProvided, writeProvided } from "./local";
import { describeSecretsWriteFailure, secretsTargets, writeSecrets } from "./remote";
import type { LocalSecretsProblem, SecretCommandDeps, SecretsTarget } from "./types";

/** Where `secret set` writes: `provided.json` beside the config, or one deployed Worker with the credentials that reach it. */
type SetTarget = { readonly kind: "local" } | { readonly kind: "remote"; readonly target: SecretsTarget; readonly auth: CfAuth };

function refuse(message: string): never {
  throw new CliError("invalid-args", message);
}

async function loadDefinitions(configPath: string, module: string | undefined): Promise<SecretDefinitions> {
  let definitions: SecretDefinitions | undefined;
  try {
    definitions = await loadSecretDeclaration(dirname(configPath), module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    refuse(error.message);
  }
  return (
    definitions ?? refuse(`no secrets declaration at ${module ?? SECRETS_MODULE_DEFAULT} beside the config, so no provided secret is declared`)
  );
}

/** The root a name belongs to: the root itself, or the root one of whose `_A`/`_B` slots it is. */
function rootOf(name: string, definitions: SecretDefinitions): string | undefined {
  if (definitions[name]?.kind === "root") return name;
  const base = /^(.+)_[AB]$/.exec(name)?.[1];
  return base !== undefined && definitions[base]?.kind === "root" ? base : undefined;
}

function providedDefinition(name: string, definitions: SecretDefinitions): ProvidedSecretDefinition<unknown> {
  const root = rootOf(name, definitions);
  if (root !== undefined) {
    refuse(
      `${name} belongs to the key root ${root}, which forge generates and nobody enters: \`forge cf dev\` locally, \`forge cf sync --commit\` on a deployed Worker`,
    );
  }
  const definition = definitions[name];
  if (definition?.kind === "provided") return definition;
  const provided = Object.keys(definitions).filter((key) => definitions[key]?.kind === "provided");
  return refuse(`${name} is not a provided secret the declaration holds; it declares ${provided.length === 0 ? "none" : provided.join(", ")}`);
}

/** One line naming a local secrets file's problem and its fix, relative to `appDir`, never a value. @internal */
export function describeLocalSecretsProblem(problem: LocalSecretsProblem, appDir: string): string {
  const file = relative(appDir, problem.path);
  switch (problem.kind) {
    case "loose-permissions":
      return `${file} is readable beyond its owner (mode ${problem.mode.toString(8).padStart(3, "0")}): \`chmod ${file.endsWith(".json") ? "600" : "700"} ${file}\``;
    case "undeclared-provided":
      return `${file} holds ${problem.key}, which no provided secret declares: remove it`;
    case "malformed":
      return problem.key === null ? `${file} is not one JSON object` : `${file} holds ${problem.key} as something other than a string`;
  }
}

function refuseProblems(problems: readonly LocalSecretsProblem[], appDir: string): never {
  return refuse(`nothing was written: ${problems.map((problem) => describeLocalSecretsProblem(problem, appDir)).join("; ")}`);
}

async function resolveTarget(config: Parameters<typeof secretsTargets>[0], env: string | undefined, deps: SecretCommandDeps): Promise<SetTarget> {
  const targets = secretsTargets(config, env ?? null);
  const target = targets.ok ? targets.data[0] : undefined;
  if (target === undefined) refuse(`\`${env}\` is not an environment the wrangler config declares`);
  const auth = await resolveCfAuth({
    env: deps.env ?? process.env,
    scope: WORKERS_SCRIPTS_EDIT_PERMISSION,
    accountId: target.accountId,
    fetch: deps.fetch,
  });
  return { kind: "remote", target, auth };
}

async function refuseUnusable(
  name: string,
  definition: ProvidedSecretDefinition<unknown>,
  value: string,
  configPath: string,
  module: string | undefined,
) {
  const state = secretValueStates({ [name]: definition }, { [name]: value }).get(name);
  if (state === "missing") refuse(`${name} was given no value; nothing was written`);
  if (state === "invalid") refuse(`${name} fails its declared schema; nothing was written`);
  let fixtures: Readonly<Record<string, string>> | undefined;
  try {
    fixtures = await loadSecretFixtures(configPath, module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    refuse(error.message);
  }
  if (fixtures?.[name] === value)
    refuse(`${name} equals its committed fixture in secrets.fixtures.ts, a value anyone can read; nothing was written`);
}

function writeLocal(name: string, value: string, configPath: string, definitions: SecretDefinitions): string {
  const appDir = dirname(configPath);
  const current = readProvided(configPath, definitions);
  if (!current.ok) refuseProblems(current.error, appDir);
  const written = writeProvided(configPath, definitions, { ...current.data, [name]: value });
  if (!written.ok) refuseProblems(written.error, appDir);
  return `set ${name} in ${relative(appDir, localSecretPaths(configPath).provided)}`;
}

async function writeRemote(name: string, value: string, target: SecretsTarget, auth: CfAuth, fetch: SecretCommandDeps["fetch"]): Promise<string> {
  const written = await writeSecrets(createCfClient(auth, fetch), auth.accountId, target, { [name]: value });
  if (!written.ok)
    throw new CliError("external", `${name} was not set on ${target.scriptName}: ${describeSecretsWriteFailure(written.error, target.scriptName)}`);
  const drafted = written.data.drafted ? ", drafting it first as a deny-all stub, workers.dev and previews off" : "";
  return `set ${name} on ${target.scriptName}${drafted}`;
}

/** `forge cf secret set NAME`: reads a provided value from stdin, validates it, then writes it to `provided.json` or, under `--env`/`--remote`, to that Worker; never echoes a value. @internal */
export async function runSecretSet(
  args: readonly string[],
  flags: { config?: string | undefined; secrets?: string | undefined; env?: string | undefined; remote: boolean },
  deps: SecretCommandDeps,
  ctx?: CliContext,
): Promise<void> {
  if (args.length > 1) refuse("`forge cf secret set` takes the value on stdin only, never as an argument: pipe it in, or type it at the prompt");
  const name = args[0] ?? refuse("name the provided secret to set");
  const credentials = deps.env ?? process.env;
  if (flags.env !== undefined && flags.remote) refuse("--env names an environment's Worker and --remote the top level's; pass one");
  const remote = flags.env !== undefined || flags.remote;
  if (remote && credentials.IS_SANDBOX === "1") {
    refuse(
      "a deployed Worker's provided value is set on the host or in the dashboard, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret set NAME` runs",
    );
  }
  const root = deps.cwd ?? process.cwd();
  const located = locateWorkerConfig(root, flags.config);
  if ("message" in located) refuse([located.message, ...located.detail].join("\n"));
  const configPath = resolve(root, located.file);
  const definitions = await loadDefinitions(configPath, flags.secrets);
  const definition = providedDefinition(name, definitions);
  const target: SetTarget = remote ? await resolveTarget(located.config, flags.env, deps) : { kind: "local" };
  const where = target.kind === "local" ? basename(dirname(configPath)) : target.target.scriptName;
  const value = await readSecretInput({
    prompt: `${name} for ${where} (not echoed): `,
    ...(deps.input ? { input: deps.input } : {}),
    ...(deps.output ? { output: deps.output } : {}),
  });
  await refuseUnusable(name, definition, value, configPath, flags.secrets);
  const done =
    target.kind === "local"
      ? writeLocal(name, value, configPath, definitions)
      : await writeRemote(name, value, target.target, target.auth, deps.fetch);
  (ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`)))(done);
}
