import { basename, dirname, relative, resolve } from "node:path";
import process from "node:process";

import { assessSecretValues } from "../../../config/secrets";
import type { ProvidedSecretDefinition, RootSecretDefinition, SecretDefinitions } from "../../../config/types";
import { isTurnstileTestingSecret } from "../../../form/turnstile-testing-secrets";
import { CliError } from "../../cli/errors";
import { readSecretInput } from "../../cli/secret-input";
import type { CliContext } from "../../cli/types";
import { createCfClient } from "../api/client";
import { WORKERS_SCRIPTS_EDIT_PERMISSION } from "../api/endpoints";
import { describeCfFailure } from "../api/errors";
import { resolveCfAuth } from "../auth";
import { locateWorkerConfig } from "../dev/deploy";
import type { CfAuth, WranglerConfig } from "../types";
import { loadSecretDeclaration } from "./declaration";
import { loadSecretFixtures, SECRETS_MODULE_DEFAULT } from "./fixtures";
import {
  adoptGeneratedSlot,
  guardedSecretPaths,
  localSecretPaths,
  localSecretsExposure,
  readGenerated,
  readProvided,
  writeProvided,
} from "./local";
import { LOCAL_ENVIRONMENT, describeSecretsWriteFailure, readRemoteSecretNames, resolveSecretsTargets, writeSecrets } from "./remote";
import type { LocalSecretsProblem, SecretCommandDeps, SecretsTarget } from "./types";

/** Where `secret set` writes: `provided.json` beside the config, or one deployed Worker with the credentials that reach it. */
type SetTarget = { readonly kind: "local" } | { readonly kind: "remote"; readonly target: SecretsTarget; readonly auth: CfAuth };

/** The root slot `--adopt` fills, its root's definition, and the other slot of that root. */
interface AdoptSlot {
  readonly slot: string;
  readonly root: string;
  readonly sibling: string;
  readonly definition: RootSecretDefinition;
}

type SetFlags = { config?: string | undefined; secrets?: string | undefined; env?: string | undefined; remote: boolean; adopt: boolean };

const DRAFTED = ", drafting it first as a deny-all stub, workers.dev and previews off";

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
      `${name} belongs to the key root ${root}, which forge generates and nobody enters: \`forge cf dev\` locally, \`forge cf sync --commit\` on a deployed Worker; to carry an existing key into an absent slot, \`forge cf secret set ${root}_A --adopt\``,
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
    case "tracked":
      return `${file} is tracked by git, so its values would be committed: \`git rm --cached ${file}\`, then add \`.forge/\` to .gitignore`;
    case "unignored":
      return `${file} is not ignored by git, so \`git add -A\` would commit it: add \`.forge/\` to .gitignore`;
  }
}

function refuseProblems(problems: readonly LocalSecretsProblem[], appDir: string): never {
  return refuse(`nothing was written: ${problems.map((problem) => describeLocalSecretsProblem(problem, appDir)).join("; ")}`);
}

async function resolveTarget(
  config: Parameters<typeof resolveSecretsTargets>[0],
  env: string | undefined,
  deps: SecretCommandDeps,
): Promise<SetTarget> {
  const targets = resolveSecretsTargets(config, env ?? null);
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
  target: SetTarget,
  configPath: string,
  module: string | undefined,
) {
  const state = assessSecretValues({ [name]: definition }, { [name]: value }).get(name);
  if (state === "missing") refuse(`${name} was given no value; nothing was written`);
  if (state === "invalid") refuse(`${name} fails its declared schema; nothing was written`);
  let fixtures: Readonly<Record<string, string>> | undefined;
  try {
    fixtures = await loadSecretFixtures(configPath, module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    refuse(error.message);
  }
  if (fixtures?.[name] !== value || (isTurnstileTestingSecret(value) && toleratesTestingSecret(target))) return;
  refuse(
    `${name} equals its committed fixture in secrets.fixtures.ts, a value anyone can read; nothing was written. Set the real value, or, for Turnstile, follow "Challenging bots on the sign-in and sign-up forms" in src/auth/README.md`,
  );
}

/** Whether the target runs a build that accepts a Turnstile testing secret: `provided.json`, or `dev`'s deployed Worker. */
function toleratesTestingSecret(target: SetTarget): boolean {
  return target.kind === "local" || target.target.env === LOCAL_ENVIRONMENT;
}

/** Refuses a Cloudflare Turnstile testing secret bound for a deployed Worker other than `dev`'s, which runs the strict build that throws on one. */
function refuseTestingSecret(name: string, value: string, target: SetTarget): void {
  if (target.kind === "local" || toleratesTestingSecret(target) || !isTurnstileTestingSecret(value)) return;
  refuse(
    `${name} is one of Cloudflare's Turnstile testing secrets, refused for ${target.target.scriptName}: a deployed Worker runs the strict build, where verifyTurnstile throws on a testing secret, so every form it guards would answer 500. Set the widget's real secret key from the Turnstile dashboard; nothing was written`,
  );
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
    throw new CliError("external", `${name} was not set on ${target.scriptName}: ${describeSecretsWriteFailure(written.error, target)}`);
  return `set ${name} on ${target.scriptName}${written.data.drafted ? DRAFTED : ""}`;
}

function adoptSlot(name: string, definitions: SecretDefinitions): AdoptSlot {
  if (definitions[name]?.kind === "root") refuse(`${name} is a key root; --adopt fills one of its slots: ${name}_A or ${name}_B`);
  const [, root, suffix] = /^(.+)_([AB])$/.exec(name) ?? [];
  const definition = root === undefined ? undefined : definitions[root];
  if (root === undefined || definition?.kind !== "root") {
    refuse(`--adopt fills one slot of a key root, {ROOT}_A or {ROOT}_B; ${name} is not one the declaration holds`);
  }
  return { slot: name, root, sibling: `${root}_${suffix === "A" ? "B" : "A"}`, definition };
}

function refusePresent(slot: string, where: string): never {
  return refuse(`${slot} already ${where}; --adopt fills only an absent slot and never overwrites a key, so nothing was written`);
}

function adoptedKey(value: string, adopt: AdoptSlot): string {
  const { slot, root } = adopt;
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 2) {
    refuse(
      `${slot} was given a key ring of 2 keys, and --adopt takes one key: pipe the ring's first key into ${root}_A and its second into ${root}_B, one run each; nothing was written`,
    );
  }
  if (entries.length >= 3) {
    refuse(
      `${slot} was given a key ring of ${entries.length} keys, and a root holds two: on the deployment that still reads the ring, re-seal every value sealed under a key after the second and drop those keys, then adopt the first key into ${root}_A and the second into ${root}_B; nothing was written`,
    );
  }
  const state = assessSecretValues({ [root]: adopt.definition }, { [slot]: value }).get(slot);
  if (state === "missing") refuse(`${slot} was given no value; nothing was written`);
  if (state === "invalid")
    refuse(
      `${slot} must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written`,
    );
  return value;
}

async function refuseFixtureKey(key: string, adopt: AdoptSlot, configPath: string, module: string | undefined): Promise<void> {
  let fixtures: Readonly<Record<string, string>> | undefined;
  try {
    fixtures = await loadSecretFixtures(configPath, module);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    refuse(error.message);
  }
  const committed = [fixtures?.[adopt.slot], fixtures?.[adopt.sibling]].map((fixture) => fixture?.toLowerCase());
  if (committed.includes(key.toLowerCase())) {
    refuse(`${adopt.slot} equals a committed fixture in secrets.fixtures.ts, a value anyone can read; nothing was written`);
  }
}

function adoptLocal(adopt: AdoptSlot, key: string, configPath: string): string {
  const appDir = dirname(configPath);
  const file = relative(appDir, localSecretPaths(configPath).generated);
  const adopted = adoptGeneratedSlot(configPath, adopt.slot, adopt.sibling, key);
  if (adopted.ok) return `adopted ${adopt.slot} into ${file}`;
  switch (adopted.error.kind) {
    case "present":
      return refusePresent(adopt.slot, `holds a key in ${file}`);
    case "equals-sibling":
      return refuse(`${adopt.slot} would equal ${adopted.error.sibling}, and a root's two slots must differ; nothing was written`);
    case "problems":
      return refuseProblems(adopted.error.problems, appDir);
  }
}

/** Refuses before any prompt when the target already holds the slot or a local file cannot take it. */
async function refuseUnadoptable(adopt: AdoptSlot, target: SetTarget, configPath: string, fetch: SecretCommandDeps["fetch"]): Promise<void> {
  if (target.kind === "local") {
    const appDir = dirname(configPath);
    guardedSecretPaths(configPath);
    const exposed = localSecretsExposure(configPath);
    if (exposed.length > 0) refuseProblems(exposed, appDir);
    const current = readGenerated(configPath);
    if (!current.ok) refuseProblems(current.error, appDir);
    if ((current.data[adopt.slot] ?? "") !== "") {
      refusePresent(adopt.slot, `holds a key in ${relative(appDir, localSecretPaths(configPath).generated)}`);
    }
    return;
  }
  await refuseRemotePresent(adopt, target.target, target.auth, fetch);
}

/** Refuses when the deployed Worker already holds the slot, or when its secret names cannot be read. */
async function refuseRemotePresent(adopt: AdoptSlot, target: SecretsTarget, auth: CfAuth, fetch: SecretCommandDeps["fetch"]): Promise<void> {
  const { scriptName } = target;
  const names = await readRemoteSecretNames(createCfClient(auth, fetch), auth.accountId, scriptName);
  if (!names.ok) {
    throw new CliError(
      "external",
      `reading the secret names of ${scriptName} failed: ${describeCfFailure(names.error, scriptName, { redactMessage: true })}`,
    );
  }
  if (names.data?.includes(adopt.slot)) refusePresent(adopt.slot, `exists on ${scriptName}`);
}

/** Writes the key to the absent slot, re-reading the Worker's names first: a slot generated while the prompt waited is never overwritten. */
async function adoptRemote(adopt: AdoptSlot, key: string, target: SecretsTarget, auth: CfAuth, fetch: SecretCommandDeps["fetch"]): Promise<string> {
  await refuseRemotePresent(adopt, target, auth, fetch);
  const written = await writeSecrets(createCfClient(auth, fetch), auth.accountId, target, { [adopt.slot]: key });
  if (!written.ok)
    throw new CliError("external", `${adopt.slot} was not adopted on ${target.scriptName}: ${describeSecretsWriteFailure(written.error, target)}`);
  return `adopted ${adopt.slot} on ${target.scriptName}${written.data.drafted ? DRAFTED : ""}`;
}

/** `--adopt`: fills one absent root slot with an existing key read from stdin, checking absence before the prompt and writing nothing on any refusal. */
async function runAdopt(
  name: string,
  definitions: SecretDefinitions,
  located: { file: string; config: WranglerConfig },
  configPath: string,
  flags: SetFlags,
  deps: SecretCommandDeps,
): Promise<string> {
  const adopt = adoptSlot(name, definitions);
  const remote = flags.env !== undefined || flags.remote;
  const target: SetTarget = remote ? await resolveTarget(located.config, flags.env, deps) : { kind: "local" };
  await refuseUnadoptable(adopt, target, configPath, deps.fetch);
  const where = target.kind === "local" ? basename(dirname(configPath)) : target.target.scriptName;
  const value = await readSecretInput({
    prompt: `${adopt.slot} for ${where}, the existing key to carry over (not echoed): `,
    ...(deps.input ? { input: deps.input } : {}),
    ...(deps.output ? { output: deps.output } : {}),
  });
  const key = adoptedKey(value, adopt);
  await refuseFixtureKey(key, adopt, configPath, flags.secrets);
  return target.kind === "local" ? adoptLocal(adopt, key, configPath) : adoptRemote(adopt, key, target.target, target.auth, deps.fetch);
}

/** `forge cf secret set NAME`: reads a provided value from stdin, validates it, then writes it to `provided.json` or, under `--env`/`--remote`, to that Worker; under `--adopt`, fills an absent root slot with an existing key instead; never echoes a value. @internal */
export async function runSecretSet(args: readonly string[], flags: SetFlags, deps: SecretCommandDeps, ctx?: CliContext): Promise<void> {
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
  const print = ctx?.io.stdout ?? ((message: string) => process.stdout.write(`${message}\n`));
  if (flags.adopt) {
    print(await runAdopt(name, definitions, located, configPath, flags, deps));
    return;
  }
  const definition = providedDefinition(name, definitions);
  const target: SetTarget = remote ? await resolveTarget(located.config, flags.env, deps) : { kind: "local" };
  if (target.kind === "local") {
    guardedSecretPaths(configPath);
    const exposed = localSecretsExposure(configPath);
    if (exposed.length > 0) refuseProblems(exposed, dirname(configPath));
  }
  const where = target.kind === "local" ? basename(dirname(configPath)) : target.target.scriptName;
  const value = await readSecretInput({
    prompt: `${name} for ${where} (not echoed): `,
    ...(deps.input ? { input: deps.input } : {}),
    ...(deps.output ? { output: deps.output } : {}),
  });
  await refuseUnusable(name, definition, value, target, configPath, flags.secrets);
  refuseTestingSecret(name, value, target);
  const done =
    target.kind === "local"
      ? writeLocal(name, value, configPath, definitions)
      : await writeRemote(name, value, target.target, target.auth, deps.fetch);
  print(done);
}
