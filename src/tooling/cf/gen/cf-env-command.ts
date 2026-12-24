import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { listSecretBindingNames } from "../../../config/secrets";
import { createCommand } from "../../cli/command";
import { configExportName, loadConfigModule } from "../../cli/config-module";
import { CliError } from "../../cli/errors";
import { createScopedLogger } from "../../cli/log";
import { captureStreams, shellQuote } from "../../cli/proc";
import type { CommandBase, SpawnSync } from "../../cli/types";
import { findWranglerConfig, locateWranglerConfig } from "../config/locate";
import { loadWranglerConfig } from "../config/parse";
import { loadDeclaredSecrets } from "../secrets/remote";
import {
  collectBindings,
  collectNamedEnvBindings,
  collectNamedEnvSchemas,
  collectNamedEnvVars,
  collectPolicyVars,
  collectRateLimits,
  collectSecretNames,
  collectVars,
  emit,
  refuseOptionalVars,
} from "./cf-env-gen";
import { DEFAULT_OPTIONS } from "./cf-env-registry";
import type { Entry, GenOptions } from "./types";

/** Where `forge cf gen env` looks for its host-policy module when `--config` names none. @internal */
export const ENV_CONFIG_DEFAULT = "config/env.config.ts";

const GEN_ENV_FLAGS = {
  wrangler: { type: "string", description: "Path to the wrangler config. Defaults to wrangler.json, else wrangler.jsonc, as wrangler reads" },
  out: { type: "string", default: "src/app/env.schema.ts", description: "Output module path" },
  config: {
    type: "string",
    description: `Host-policy module exporting envConfig = defineEnvConfig({...}). Defaults to ${ENV_CONFIG_DEFAULT} where present`,
  },
} as const;

type GenEnvFlags = Readonly<{ wrangler?: string | undefined; out: string; config?: string | undefined }>;

/** The flag values a bare `forge cf gen env` run under `root` reads with, its wrangler config found as wrangler finds it. @internal */
export function defaultEnvFlags(root = "."): { wrangler: string; out: string; config?: string } {
  return { wrangler: findWranglerConfig(root, undefined) ?? "wrangler.jsonc", out: GEN_ENV_FLAGS.out.default };
}

/** Loads a `--config` module's `Partial<GenOptions>` merged over `DEFAULT_OPTIONS`, or the defaults when no path is given. @internal */
export async function loadOptions(root: string, configPath?: string): Promise<GenOptions> {
  if (!configPath) return DEFAULT_OPTIONS;
  const loaded = await loadConfigModule<Partial<GenOptions>>({
    root,
    path: configPath,
    explicit: true,
    what: "env config",
    exportName: configExportName(defineEnvConfig.name),
  });
  return { ...DEFAULT_OPTIONS, ...loaded?.value };
}

/** Types the `envConfig` export of a `config/env.config.ts`. @public */
export function defineEnvConfig(config: Partial<GenOptions>): Partial<GenOptions> {
  return config;
}

/** The `forge cf gen env` invocation that rewrites the same module: every flag given a value other than its default, in declaration order. @internal */
export function regenerateCommand(flags: GenEnvFlags, root = "."): string {
  const word = (value: string) => (/^[A-Za-z0-9_./-]+$/.test(value) ? value : shellQuote(value));
  const defaults = { ...defaultEnvFlags(root), config: ENV_CONFIG_DEFAULT };
  const given = Object.keys(GEN_ENV_FLAGS).flatMap((name) => {
    const value = flags[name as keyof typeof GEN_ENV_FLAGS];
    return value === undefined || value === defaults[name as keyof typeof GEN_ENV_FLAGS] ? [] : [`--${name} ${word(value)}`];
  });
  return ["forge cf gen env", ...given].join(" ");
}

function formatSchema(text: string, outPath: string, root: string, spawn?: SpawnSync): string | undefined {
  const result = captureStreams(process.execPath, ["fmt", "--no-script", "--stdin-filepath", outPath], { cwd: root, input: text }, spawn);
  return result.code === 0 && result.exited ? result.stdout : undefined;
}

async function declaredOptionalSecrets(wranglerPath: string): Promise<readonly string[]> {
  const definitions = await loadDeclaredSecrets(wranglerPath, undefined);
  return definitions === undefined ? [] : listSecretBindingNames(definitions).optional;
}

/** Renders the env-schema module `forge cf gen env` writes under `root`, formatted unless `bun fmt` failed. @internal */
export async function renderEnvSchema(
  root: string,
  flags: GenEnvFlags,
  spawn?: SpawnSync,
): Promise<{ text: string; entries: Entry[]; formatted: boolean; configured: boolean }> {
  const wranglerPath = resolve(root, locateWranglerConfig(root, flags.wrangler, "--wrangler"));
  const cfg = loadWranglerConfig(wranglerPath).config;

  const configPath = resolve(root, flags.config ?? ENV_CONFIG_DEFAULT);
  const configured = existsSync(configPath);
  if (!configured && flags.config !== undefined) {
    throw new CliError(
      "invalid-args",
      `--config ${flags.config} does not exist; name the host-policy module, or drop --config to use ${ENV_CONFIG_DEFAULT} where present`,
    );
  }
  const options = await loadOptions(root, configured ? configPath : undefined);

  refuseOptionalVars(cfg.vars ?? {}, options);
  const envSchemas = collectNamedEnvSchemas(cfg, options);
  const optionalSecrets = await declaredOptionalSecrets(wranglerPath);
  const secretNames = [...new Set([...collectSecretNames(cfg), ...optionalSecrets])];
  const declared = [...collectBindings(cfg, options), ...collectVars(secretNames, cfg.vars ?? {}, options, envSchemas, new Set(optionalSecrets))];
  const bound = [...declared, ...collectNamedEnvBindings(cfg, new Set(declared.map((entry) => entry.name)), options)];
  const named = [...bound, ...collectNamedEnvVars(cfg, new Set(bound.map((entry) => entry.name)), options)];
  const entries = [...named, ...collectPolicyVars(new Set(named.map((entry) => entry.name)), options)];
  const raw = emit(entries, regenerateCommand(flags, root), collectRateLimits(cfg));
  const formatted = formatSchema(raw, resolve(root, flags.out), root, spawn);
  return { text: formatted ?? raw, entries, formatted: formatted !== undefined, configured };
}

/** Builds the env-schema generator command: read wrangler → collect → emit → format. @public */
export function createGenEnvCommand(spawn?: SpawnSync): CommandBase {
  const log = createScopedLogger("cf gen env");

  return createCommand({
    name: "env",
    description:
      "Generate an env-schema module from wrangler.jsonc bindings, vars and `secrets.required`, and each optional secret the secrets declaration beside it holds",
    flags: GEN_ENV_FLAGS,
    args: { kind: "none" },
    async run(_args, flags) {
      const root = process.cwd();
      const outPath = resolve(root, flags.out);
      const { text, entries, formatted, configured } = await renderEnvSchema(root, flags, spawn);
      if (!configured) log.info(`no config at ${ENV_CONFIG_DEFAULT}; using built-in defaults`);
      writeFileSync(outPath, text);
      if (!formatted) log.warn(`bun fmt failed; ${outPath} is unformatted`);

      log.info(`wrote ${entries.length} entries to ${outPath}`);
    },
  });
}
