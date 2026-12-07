import type { Dirent } from "node:fs";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { listSecretBindingNames } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { listDeployments } from "../config/environment";
import type { WranglerConfig } from "../types";
import { envFileKeys } from "./env-file";
import type { StraySecretFile } from "./types";

const DEV_VARS = ".dev.vars";
const SECRETS_LOCAL_JSON = ".secrets.local.json";
const ENV_FILE = ".env";

function isDevVars(lower: string): boolean {
  return lower === DEV_VARS || lower.startsWith(`${DEV_VARS}.`);
}

type EntryKind = "file" | "dangling" | "other";

function entryKind(configDir: string, entry: Dirent): EntryKind {
  if (entry.isFile()) return "file";
  if (!entry.isSymbolicLink()) return "other";
  const link = join(configDir, entry.name);
  if (!existsSync(link)) return "dangling";
  return statSync(link).isFile() ? "file" : "other";
}

function varNames(config: WranglerConfig): Set<string> {
  return new Set(listDeployments(config).flatMap(({ effective }) => Object.keys(effective.vars ?? {})));
}

function envFileStrays(file: string, definitions: SecretDefinitions, secrets: ReadonlySet<string>, vars: ReadonlySet<string>): StraySecretFile[] {
  return envFileKeys(readFileSync(file, "utf-8")).flatMap((name): StraySecretFile[] => {
    if (secrets.has(name)) return [{ file, key: name, reason: Object.hasOwn(definitions, name) ? "env-holds-secret" : "env-holds-slot" }];
    if (vars.has(name)) return [{ file, key: name, reason: "env-holds-var" }];
    return [];
  });
}

/** Every file beside a wrangler config that is a second source of secret values — `.dev.vars*` and `.secrets.local.json` outright, a `.env*` per declared or `vars` key, each name matched in any letter case; a symlink counts as the file it resolves to, and a dangling one fails closed — naming keys, never values. @public */
export function detectStraySecretFiles(configDir: string, definitions: SecretDefinitions, config: WranglerConfig): StraySecretFile[] {
  const secrets = new Set(listSecretBindingNames(definitions).required);
  const vars = varNames(config);
  const kinds = new Map(readdirSync(configDir, { withFileTypes: true }).map((entry) => [entry.name, entryKind(configDir, entry)]));
  const names = [...kinds.keys()].filter((name) => kinds.get(name) !== "other").sort();
  return names.flatMap((name): StraySecretFile[] => {
    const file = join(configDir, name);
    const lower = name.toLowerCase();
    if (isDevVars(lower)) return [{ file, key: null, reason: "dev-vars" }];
    if (lower === SECRETS_LOCAL_JSON) return [{ file, key: null, reason: "secrets-local-json" }];
    if (!lower.startsWith(ENV_FILE)) return [];
    if (kinds.get(name) === "dangling") return [{ file, key: null, reason: "env-unreadable" }];
    return envFileStrays(file, definitions, secrets, vars);
  });
}
