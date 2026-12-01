import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { listDeployments } from "../config/environment";
import type { DeployHazard, WranglerConfig } from "../types";
import { DEV_ONLY_BINDINGS, isArmedDirectory, isArmedFile } from "./armed";
import { DEV_CONDITION, FORGE_DEV_DEFINE, isDevModule } from "./conditions";

/** Why no option relaxes a refusal: the detail line every armed-deploy hazard carries. @internal */
export const UNARMED_DETAIL = "no deploy may carry a development setting or an armed artifact, and no option permits one";

const ARMED_RULE = "forge-cf-armed-never-deployed";
const AMBIENT_RULE = "forge-cf-no-ambient-dev-condition";

const ENV_FILE = /^\.env(?:\..+)?$/;
const ENV_FILE_CONDITIONS = /^\s*(?:export\s+)?WRANGLER_BUILD_CONDITIONS\s*=(.*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a `WRANGLER_BUILD_CONDITIONS` value, quoted or not, lists `forge-dev`. */
function listsDevCondition(value: string): boolean {
  const unquoted = value.trim().replace(/^["']|["']$/g, "");
  return unquoted
    .split(",")
    .map((condition) => condition.trim())
    .includes(DEV_CONDITION);
}

function readText(file: string): string | undefined {
  try {
    return statSync(file).isFile() ? readFileSync(file, "utf-8") : undefined;
  } catch {
    return undefined;
  }
}

/** The env files wrangler may load: each named one, then every root `.env*`, sorted, each once. */
function envFilePaths(root: string, envFiles: readonly string[]): string[] {
  const rootEntries = existsSync(root)
    ? readdirSync(root)
        .filter((name) => ENV_FILE.test(name))
        .sort()
    : [];
  return [...new Set([...envFiles, ...rootEntries].map((file) => resolve(root, file)))];
}

function envFileHazards(root: string, file: string): DeployHazard[] {
  const text = readText(file);
  if (text === undefined) return [];
  const rel = relative(root, file);
  return text.split("\n").flatMap((line, at) => {
    const value = ENV_FILE_CONDITIONS.exec(line)?.[1];
    if (value === undefined || !listsDevCondition(value)) return [];
    return [
      {
        message: `\`${rel}\` sets \`WRANGLER_BUILD_CONDITIONS\` with \`${DEV_CONDITION}\`, and wrangler loads it into every deploy`,
        file: rel,
        line: at + 1,
        rule: AMBIENT_RULE,
        detail: [
          "wrangler reads `.env`, `.env.local` and `.env.<env>[.local]`, or each `--env-file`, into its own environment, so a deploy inherits the condition as it would an exported one",
          `drop \`${DEV_CONDITION}\` from it`,
        ],
      },
    ];
  });
}

/** Rule E: `forge-dev` in `WRANGLER_BUILD_CONDITIONS`, from the shell or from any env file wrangler loads into a deploy. @internal */
export function environmentHazards(root: string, env: Readonly<Record<string, string | undefined>>, envFiles: readonly string[]): DeployHazard[] {
  const shell: DeployHazard[] = listsDevCondition(env.WRANGLER_BUILD_CONDITIONS ?? "")
    ? [
        {
          message: `\`WRANGLER_BUILD_CONDITIONS\` carries \`${DEV_CONDITION}\`, so a deploy from this shell bundles every development module`,
          rule: AMBIENT_RULE,
          detail: [
            `\`forge cf dev\` sets \`${DEV_CONDITION}\` in its child process only, so an exported variable that carries it is one a deploy inherits`,
            `unset \`WRANGLER_BUILD_CONDITIONS\`, or drop \`${DEV_CONDITION}\` from it`,
          ],
        },
      ]
    : [];
  return [...shell, ...envFilePaths(root, envFiles).flatMap((file) => envFileHazards(root, file))];
}

/** Rules F, G, J and H for one deployment's keys, each message opening with the key it names. */
function deploymentMessages(root: string, configDir: string, deployment: ReturnType<typeof listDeployments>[number]): string[] {
  const { prefix, stated, effective, inherited } = deployment;
  const messages: string[] = [];
  if (isRecord(effective.define) && Object.hasOwn(effective.define, FORGE_DEV_DEFINE.name)) {
    messages.push(`\`${prefix}define\` sets \`${FORGE_DEV_DEFINE.name}\`, which arms every development module`);
  }
  // `alias` is carried from the top level, so an environment's own block is read as written, never as the copy.
  const alias = inherited.has("alias") ? stated.alias : effective.alias;
  for (const [key, value] of isRecord(alias) ? Object.entries(alias) : []) {
    if (typeof value === "string" && isDevModule(value)) messages.push(`\`${prefix}alias.${key}\` substitutes the development module \`${value}\``);
  }
  const command = !inherited.has("build") && isRecord(effective.build) ? effective.build.command : undefined;
  if (typeof command === "string" && [DEV_CONDITION, FORGE_DEV_DEFINE.name, "cf build --dev"].some((armed) => command.includes(armed))) {
    messages.push(`\`${prefix}build.command\` builds the Worker armed`);
  }
  const main = inherited.has("main") ? undefined : effective.main;
  if (typeof main === "string" && isArmedFile(root, resolve(configDir, main)))
    messages.push(`\`${prefix}main\` reads an armed artifact — \`${main}\``);
  const assets = inherited.has("assets") ? undefined : effective.assets?.directory;
  if (typeof assets === "string" && isArmedDirectory(root, resolve(configDir, assets)))
    messages.push(`\`${prefix}assets.directory\` holds an armed artifact`);
  return messages;
}

/** Rule K: a development-only binding declared as a plain var, at the top level or in any environment. */
function devOnlyVarMessages(config: WranglerConfig): string[] {
  const blocks: [string, unknown][] = [
    ["", config.vars],
    ...Object.entries(config.env ?? {}).map(([name, env]): [string, unknown] => [`env.${name}.`, env.vars]),
  ];
  return blocks.flatMap(([prefix, vars]) =>
    isRecord(vars)
      ? DEV_ONLY_BINDINGS.filter((key) => Object.hasOwn(vars, key)).map(
          (key) => `\`${prefix}vars.${key}\` deploys the development-only binding \`${key}\``,
        )
      : [],
  );
}

/** Rules F and K for each `previews` block, whose `define` and `vars` `wrangler preview` builds and uploads in place of the deployment's own. */
function previewsMessages(config: WranglerConfig): string[] {
  const blocks: [string, unknown][] = [
    ["", config.previews],
    ...Object.entries(config.env ?? {}).map(([name, env]): [string, unknown] => [`env.${name}.`, env.previews]),
  ];
  return blocks.flatMap(([prefix, previews]) => {
    if (!isRecord(previews)) return [];
    const { define, vars } = previews;
    return [
      ...(isRecord(define) && Object.hasOwn(define, FORGE_DEV_DEFINE.name)
        ? [`\`${prefix}previews.define\` sets \`${FORGE_DEV_DEFINE.name}\`, which arms every development module`]
        : []),
      ...(isRecord(vars) ? DEV_ONLY_BINDINGS.filter((key) => Object.hasOwn(vars, key)) : []).map(
        (key) => `\`${prefix}previews.vars.${key}\` deploys the development-only binding \`${key}\``,
      ),
    ];
  });
}

/** Rules F, G, H, J and K over one worker config, `file` relative to `root`. @internal */
export function configHazards(root: string, file: string, config: WranglerConfig): DeployHazard[] {
  const configDir = dirname(resolve(root, file));
  const messages = [
    ...listDeployments(config).flatMap((deployment) => deploymentMessages(root, configDir, deployment)),
    ...devOnlyVarMessages(config),
    ...previewsMessages(config),
  ];
  return messages.map((message) => ({ message, file, rule: ARMED_RULE, detail: [UNARMED_DETAIL] }));
}
