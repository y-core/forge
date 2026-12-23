import { listRootSlots, listSecretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { isLocalEnvironment, listDeployments } from "../config/environment";
import type { ResolvedDeployment } from "../config/types";
import type { WranglerConfig, WranglerEnvironmentConfig } from "../types";
import type { SecretsConfigProblem, ServedSecrets } from "./types";

/** Whether a value is one a root's selector may hold: the slot it names. @internal */
export function isSelectorValue(value: unknown): value is "A" | "B" {
  return value === "A" || value === "B";
}

function requiredList(secrets: unknown): string[] {
  const required = (secrets as { required?: unknown } | null | undefined)?.required;
  return Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : [];
}

function rootSlots(definitions: SecretDefinitions): Map<string, { root: string; slot: string }> {
  const slots = new Map<string, { root: string; slot: string }>();
  for (const [root, definition] of Object.entries(definitions)) {
    if (definition.kind !== "root") continue;
    for (const slot of listRootSlots(root)) slots.set(slot, { root, slot });
  }
  return slots;
}

function requiredProblems(prefix: string, required: readonly string[], definitions: SecretDefinitions, local: boolean): SecretsConfigProblem[] {
  const names = listSecretBindingNames(definitions);
  const { optional } = names;
  const expected = local ? [...names.required, ...optional] : names.required;
  const stated = new Set(required);
  const declared = new Set(expected);
  const slots = rootSlots(definitions);
  const missing = expected
    .filter((name) => !stated.has(name))
    .map((name): SecretsConfigProblem => {
      const slot = slots.get(name);
      return slot === undefined ? { kind: "unrequired", prefix, name } : { kind: "missing-slot", prefix, ...slot };
    });
  const extra = required
    .filter((name) => !declared.has(name))
    .map((name): SecretsConfigProblem => ({ kind: optional.includes(name) ? "optional-required" : "undeclared", prefix, name }));
  return [...missing, ...extra];
}

function varProblems(prefix: string, vars: Readonly<Record<string, unknown>>, definitions: SecretDefinitions): SecretsConfigProblem[] {
  const { required, optional, selectors } = listSecretBindingNames(definitions);
  const badSelectors = selectors
    .filter((selector) => !isSelectorValue(vars[selector]))
    .map((selector): SecretsConfigProblem => ({ kind: "bad-selector", prefix, selector }));
  const shadows = [...required, ...optional]
    .filter((name) => Object.hasOwn(vars, name))
    .map((name): SecretsConfigProblem => ({ kind: "var-shadows-secret", prefix, name }));
  return [...badSelectors, ...shadows];
}

/** Every way each deployment's `secrets.required` and `vars` disagree with the declaration — wrangler inherits neither into an environment. @public */
export function assessSecretsConfig(config: WranglerConfig, definitions: SecretDefinitions): SecretsConfigProblem[] {
  return listDeployments(config).flatMap(({ env, prefix, effective }) => {
    const vars = (effective.vars ?? {}) as Readonly<Record<string, unknown>>;
    const block: SecretsConfigProblem[] =
      effective.secrets === undefined
        ? [{ kind: "no-secrets-block", prefix }]
        : requiredProblems(prefix, requiredList(effective.secrets), definitions, isLocalEnvironment(env));
    return [...block, ...varProblems(prefix, vars, definitions)];
  });
}

function fixBlock(block: WranglerEnvironmentConfig, definitions: SecretDefinitions, local: boolean): WranglerEnvironmentConfig {
  const { required, optional, selectors } = listSecretBindingNames(definitions);
  const vars = { ...(block.vars as Record<string, unknown> | undefined) };
  for (const selector of selectors) if (!Object.hasOwn(vars, selector)) vars[selector] = "A";
  const secrets = { ...(block.secrets as Record<string, unknown> | undefined), required: local ? [...required, ...optional] : [...required] };
  return { ...block, secrets, ...(Object.keys(vars).length === 0 ? {} : { vars }) };
}

function isBlock(value: unknown): value is WranglerEnvironmentConfig {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The config with every block's `secrets.required` set to the declared required names in order, each local block's (`env.dev`, `env.test`) followed by the optional ones, and each missing selector added as `"A"`; no var is removed. @internal */
export function repairSecretsConfig(config: WranglerConfig, definitions: SecretDefinitions): WranglerConfig {
  const fixed = fixBlock(config, definitions, false) as WranglerConfig;
  if (config.env === undefined) return fixed;
  const env = Object.fromEntries(
    Object.entries(config.env).map(([name, block]) => [name, isBlock(block) ? fixBlock(block, definitions, isLocalEnvironment(name)) : block]),
  );
  return { ...fixed, env };
}

/** The secret names the block `forge cf dev` serves would bind from its environment, and whether that block is the local `env.dev` or `env.test`. @internal */
export function readServedSecrets(config: WranglerConfig, served: ResolvedDeployment): ServedSecrets {
  return { required: new Set(requiredList(served.effective.secrets)), local: isLocalEnvironment(served.env) && config.env !== undefined };
}

function withSelector(block: WranglerEnvironmentConfig, selector: string, to: "A" | "B"): WranglerEnvironmentConfig {
  return { ...block, vars: { ...(block.vars as Record<string, unknown> | undefined), [selector]: to } };
}

/** The config with `selector` set to `to` in each block `prefixes` names, `""` the top level and `env.<name>.` an environment; nothing else changes. @internal */
export function flipSelectorConfig(config: WranglerConfig, prefixes: readonly string[], selector: string, to: "A" | "B"): WranglerConfig {
  let flipped = config;
  for (const prefix of prefixes) {
    if (prefix === "") {
      flipped = withSelector(flipped, selector, to) as WranglerConfig;
      continue;
    }
    const name = prefix.slice("env.".length, -1);
    const block = flipped.env?.[name];
    if (!isBlock(block)) continue;
    flipped = { ...flipped, env: { ...flipped.env, [name]: withSelector(block, selector, to) } };
  }
  return flipped;
}

function where(prefix: string): string {
  return prefix === "" ? "the top level" : `\`${prefix.slice(0, -1)}\``;
}

/** One line naming the problem and the block it is in. @internal */
export function describeSecretsProblem(problem: SecretsConfigProblem): string {
  const at = where(problem.prefix);
  switch (problem.kind) {
    case "no-secrets-block":
      return `${at} has no \`secrets\` block — wrangler does not inherit one into an environment`;
    case "unrequired":
      return `${at} does not list the declared secret \`${problem.name}\` in \`secrets.required\``;
    case "undeclared":
      return `${at} lists \`${problem.name}\` in \`secrets.required\`, which the secrets declaration does not declare`;
    case "optional-required":
      return `${at} lists \`${problem.name}\` in \`secrets.required\`, which the secrets declaration marks optional — a deploy would fail once it is retired`;
    case "missing-slot":
      return `${at} does not list \`${problem.slot}\`, a slot of the key root \`${problem.root}\`, in \`secrets.required\``;
    case "bad-selector":
      return `${at} does not set the var \`${problem.selector}\` to "A" or "B"`;
    case "var-shadows-secret":
      return `${at} declares \`${problem.name}\` in \`vars\`, which Cloudflare would write over the secret of that name`;
  }
}

/** The other way to settle a `secrets.required` problem, which also reconciles the Cloudflare account. @internal */
export const SECRETS_SYNC_ALTERNATIVE =
  "or run `forge cf sync --commit`, which writes `secrets.required` into the config and also reconciles the Cloudflare account";

function describeSecretsFix(problem: SecretsConfigProblem): string {
  const at = where(problem.prefix);
  switch (problem.kind) {
    case "no-secrets-block":
      return isLocalEnvironment(problem.prefix.slice("env.".length, -1))
        ? `give ${at} a \`secrets\` block whose \`required\` lists every declared secret, the optional ones included`
        : `give ${at} a \`secrets\` block whose \`required\` lists every declared secret not marked optional`;
    case "unrequired":
      return `add \`${problem.name}\` to ${at}'s \`secrets.required\``;
    case "undeclared":
      return `remove \`${problem.name}\` from ${at}'s \`secrets.required\`, or declare it`;
    case "optional-required":
      return `remove \`${problem.name}\` from ${at}'s \`secrets.required\``;
    case "missing-slot":
      return `add \`${problem.slot}\` to ${at}'s \`secrets.required\``;
    case "bad-selector":
      return `set ${at}'s var \`${problem.selector}\` to "A" or "B"`;
    case "var-shadows-secret":
      return `remove \`${problem.name}\` from ${at}'s \`vars\`: Cloudflare deletes a secret when a var takes its name`;
  }
}

/** The hand edit that settles one problem, and `forge cf sync --commit` beside it only for a `secrets.required` problem, never a var or a selector. @internal */
export function describeSecretsRemedy(problem: SecretsConfigProblem): string {
  const edit = describeSecretsFix(problem);
  return problem.kind === "var-shadows-secret" || problem.kind === "bad-selector" ? edit : `${edit}; ${SECRETS_SYNC_ALTERNATIVE}`;
}

/** Whether the config `forge cf sync --commit` writes back no longer has `problem`. @internal */
export function isSettledBySync(problem: SecretsConfigProblem, config: WranglerConfig, definitions: SecretDefinitions): boolean {
  const line = describeSecretsProblem(problem);
  return !assessSecretsConfig(repairSecretsConfig(config, definitions), definitions).some((left) => describeSecretsProblem(left) === line);
}

/** What settles one problem of `config`: `forge cf sync --commit` where the config it writes no longer has the problem, else the hand edit. @internal */
export function describeSettlement(problem: SecretsConfigProblem, config: WranglerConfig, definitions: SecretDefinitions): string {
  return isSettledBySync(problem, config, definitions) ? "run `forge cf sync --commit`, which sets it" : describeSecretsFix(problem);
}
