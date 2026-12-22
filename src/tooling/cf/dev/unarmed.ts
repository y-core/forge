import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { listDeployments } from "../config/environment";
import { findWranglerConfig } from "../config/locate";
import { loadWranglerConfig } from "../config/parse";
import type { DeployHazard, WranglerConfig } from "../types";
import { DEV_ONLY_BINDINGS, isArmedDirectory, isArmedFile } from "./armed";
import { DEV_CONDITION, FORGE_DEV_DEFINE, isDevModule } from "./conditions";

/** Why no option relaxes a refusal: the detail line every armed-deploy hazard carries. @internal */
export const UNARMED_DETAIL = "no deploy may carry a development setting or an armed artifact, and no option permits one";

const ARMED_RULE = "forge-cf-armed-never-deployed";
const AMBIENT_RULE = "forge-cf-no-ambient-dev-condition";
const SELECTOR_RULE = "forge-cf-wrangler-args-forge-owned";

/** An armed-deploy hazard, carrying `UNARMED_DETAIL` unless given its own detail. @internal */
export const hazard = (message: string, detail: readonly string[] = [UNARMED_DETAIL]): DeployHazard => ({ message, detail, rule: ARMED_RULE });

const ENV_FILE = /^\.env(?:\..+)?$/;
const ENV_FILE_CONDITIONS = /^\s*(?:export\s+)?WRANGLER_BUILD_CONDITIONS\s*=(.*)$/;
const ENV_FILE_SELECTOR = /^\s*(?:export\s+)?(CLOUDFLARE_ENV|WRANGLER_CI_OVERRIDE_NAME)\s*=(.*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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

function envFilePaths(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => ENV_FILE.test(name))
    .sort()
    .map((file) => resolve(root, file));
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
          "wrangler reads `.env`, `.env.local` and `.env.<env>[.local]` into its own environment, so a deploy inherits the condition as it would an exported one",
          `drop \`${DEV_CONDITION}\` from it`,
        ],
      },
    ];
  });
}

/** An env file that sets `CLOUDFLARE_ENV` or `WRANGLER_CI_OVERRIDE_NAME`, which wrangler reads and forge's checks do not. @internal */
export function envFileSelectorHazards(root: string): DeployHazard[] {
  return envFilePaths(root).flatMap((file) => {
    const rel = relative(root, file);
    return (readText(file) ?? "").split("\n").flatMap((line, at) => {
      const match = ENV_FILE_SELECTOR.exec(line);
      if (match === null || (match[2] ?? "").trim().replace(/^["']|["']$/g, "") === "") return [];
      return [
        {
          message: `\`${rel}\` sets \`${match[1]}\`, which selects the Worker wrangler uploads without forge's checks reading it`,
          file: rel,
          line: at + 1,
          rule: SELECTOR_RULE,
          detail: [`drop it from \`${rel}\`, and set it in the shell, where forge's checks read it`],
        },
      ];
    });
  });
}

/** The `forge-cf-no-ambient-dev-condition` hazards: `forge-dev` in `WRANGLER_BUILD_CONDITIONS`, from the shell or any env file wrangler loads into a deploy. @internal */
export function environmentHazards(root: string, env: Readonly<Record<string, string | undefined>>): DeployHazard[] {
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
  return [...shell, ...envFilePaths(root).flatMap((file) => envFileHazards(root, file))];
}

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

/** The `forge-cf-armed-never-deployed` hazards in one worker config, `file` relative to `root`: an armed define, alias, build, main, assets, var or preview. @internal */
export function configHazards(root: string, file: string, config: WranglerConfig): DeployHazard[] {
  const configDir = dirname(resolve(root, file));
  const messages = [
    ...listDeployments(config).flatMap((deployment) => deploymentMessages(root, configDir, deployment)),
    ...devOnlyVarMessages(config),
    ...previewsMessages(config),
  ];
  return messages.map((message) => ({ message, file, rule: ARMED_RULE, detail: [UNARMED_DETAIL] }));
}

/** The worker config wrangler deploys from `root`, or why forge cannot judge it. @internal */
export function locateWorkerConfig(root: string, named: string | undefined): { file: string; config: WranglerConfig } | DeployHazard {
  if (existsSync(join(root, ".wrangler", "deploy", "config.json"))) {
    return hazard("`.wrangler/deploy/config.json` redirects wrangler to a config a build tool generated, which forge cf deploy does not judge", [
      "delete it, or deploy the Worker's own config",
    ]);
  }
  const file = findWranglerConfig(root, named);
  if (file === null) {
    return hazard("no `wrangler.json`, `wrangler.jsonc` or `wrangler.toml` here, so there is no deploy config to judge", [
      "run it from the Worker's directory, or name the config with `--config <path>` where the command takes one",
    ]);
  }
  if (!existsSync(resolve(root, file))) return hazard(`\`${file}\` not found`, []);
  if (file.endsWith(".toml")) {
    return hazard(`\`${file}\` is a TOML config, which forge does not read`, ["convert it to `wrangler.jsonc`, which every forge command reads"]);
  }
  try {
    return { file, config: loadWranglerConfig(resolve(root, file)).config };
  } catch (error) {
    return hazard(`\`${file}\` is not parseable: ${error instanceof Error ? error.message : String(error)}`, []);
  }
}
