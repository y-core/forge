import { resolve } from "node:path";

import {
  declaresEnvironment,
  isLocalEnvironment,
  listDeployments,
  localServeCommand,
  readDeployment,
  TEST_ENVIRONMENT,
} from "../cf/config/environment";
import { loadWranglerConfig } from "../cf/config/parse";
import type { D1DatabaseConfig, WranglerConfig } from "../cf/types";
import { CliError } from "../cli/errors";
import { DATABASE_NAME, describeTargetGrammar, formatTarget, isRemotePlace, parseTarget, refuseRemote } from "./target";
import type { D1Entry, DbConfig, DbConfigRequest, DbTarget } from "./types";

/** The refusal for an `--env` naming no `env.<name>` block. @internal */
export function createUndeclaredEnvError(env: string): CliError {
  return new CliError("invalid-args", `--env ${env} names no \`env.${env}\` block in the wrangler config`);
}

/** The d1 entries wrangler binds for an environment, refusing one that declares none. @internal */
export function d1Entries(config: WranglerConfig, env: string | null): D1DatabaseConfig[] {
  const read = readDeployment(config, env);
  if (env === null) return read.ok ? (read.data.effective.d1_databases ?? []) : [];
  // Stricter than wrangler, which falls back to the top level with no `env` table: a mistyped name must never reach the top-level database.
  if (!read.ok || config.env === undefined) throw createUndeclaredEnvError(env);
  const entries = read.data.effective.d1_databases;
  if (entries === undefined) {
    throw new CliError(
      "invalid-args",
      `--env ${env} names an environment that declares no d1_databases, and wrangler does not inherit the top level's — restate the entries under \`env.${env}.d1_databases\``,
    );
  }
  return entries;
}

/** The config a local handle opens through: the run's d1 and r2 entries flattened out of any environment, and no binding that needs the Worker's code. @internal */
export function platformProxyConfig(config: WranglerConfig, env: string | null): Record<string, unknown> {
  // The migration paths are relative to the app's config, and a platform proxy reads neither.
  const d1 = d1Entries(config, env).map(({ migrations_dir, migrations_pattern, ...entry }) => entry);
  const read = readDeployment(config, env);
  if (!read.ok) throw createUndeclaredEnvError(String(env));
  const { name, compatibility_date, compatibility_flags, r2_buckets } = read.data.effective;
  return {
    ...(name === undefined ? {} : { name }),
    ...(compatibility_date === undefined ? {} : { compatibility_date }),
    ...(compatibility_flags === undefined ? {} : { compatibility_flags }),
    d1_databases: d1,
    ...(r2_buckets === undefined ? {} : { r2_buckets }),
  };
}

/** The table wrangler records its own applied migrations in for the run's entry: its `migrations_table`, else `d1_migrations`. @internal */
export function wranglerHistoryTable(config: DbConfig): string {
  return d1Entries(config.config, config.env).find((c) => c.binding === config.entry.binding)?.migrations_table ?? "d1_migrations";
}

/** Every distinct database one local state directory holds: those of the top level and every environment but `env.test`, or of `env.test` alone when `tests` is set. A name declared under several ids is named with each. @internal */
export function sharedD1Databases(config: WranglerConfig, tests = false): string[] {
  const names = new Map<string, string>();
  for (const { env, effective } of listDeployments(config)) {
    if ((env === TEST_ENVIRONMENT) !== tests) continue;
    // Wrangler keeps a local database under this id, so two ids are two files whatever the names say.
    for (const entry of effective.d1_databases ?? [])
      names.set(entry.preview_database_id ?? entry.database_id ?? entry.binding, entry.database_name ?? entry.binding);
  }
  const declared = [...names.values()];
  return [...names].map(([id, name]) => (declared.indexOf(name) === declared.lastIndexOf(name) ? name : `${name} (${id})`));
}

/** The d1 entries by binding and database name, for a message. @internal */
export function listEntries(entries: readonly D1DatabaseConfig[]): string {
  return entries.map((e) => `${e.binding}${e.database_name ? ` (${e.database_name})` : ""}`).join(", ");
}

/** Picks the d1 entry a run acts on, refusing an ambiguous choice. @internal */
export function selectD1Entry(entries: readonly D1DatabaseConfig[], db: string | null, configPath: string): D1DatabaseConfig {
  if (entries.length === 0) throw new CliError("invalid-args", `${configPath} declares no d1_databases — nothing for forge db to manage`);
  if (db === null) {
    const [only] = entries;
    if (entries.length === 1 && only !== undefined) return only;
    throw new CliError(
      "invalid-args",
      `${configPath} declares ${entries.length} d1_databases — name one with --db <binding|database_name>: ${listEntries(entries)}`,
    );
  }
  const matches = entries.filter((e) => e.binding === db || e.database_name === db);
  const [match] = matches;
  if (match === undefined) {
    throw new CliError("invalid-args", `--db ${db} matches no d1_databases binding or database_name in ${configPath}`);
  }
  if (matches.length > 1) {
    throw new CliError("invalid-args", `--db ${db} matches ${matches.length} d1_databases in ${configPath}: ${listEntries(matches)}`);
  }
  return match;
}

/** Normalizes one config entry into the shape every verb reads, refusing a `database_name` that is not a D1 database name. @internal */
export function toD1Entry(entry: D1DatabaseConfig, configPath: string): D1Entry {
  const databaseName = entry.database_name ?? entry.binding;
  // The name becomes part of a backup directory's name, and of the path a standby database lives under.
  if (!DATABASE_NAME.test(databaseName)) {
    throw new CliError(
      "invalid-args",
      `${configPath} declares database_name ${JSON.stringify(databaseName)} on binding ${entry.binding}, which is not a database name — 1 to 64 characters of letters, digits, underscore and hyphen, starting with a letter or a digit`,
    );
  }
  return { binding: entry.binding, databaseName, databaseId: entry.database_id ?? null, previewDatabaseId: entry.preview_database_id ?? null };
}

function resolveRequestEnv(config: WranglerConfig, env: string | undefined, tests: boolean): string | null {
  if (!tests) return env ?? null;
  if (env !== undefined && env !== TEST_ENVIRONMENT) {
    throw new CliError("invalid-args", `--tests acts on the database \`env.test\` binds, which \`forge cf dev --tests\` serves; drop --env ${env}`);
  }
  if (declaresEnvironment(config, TEST_ENVIRONMENT)) return TEST_ENVIRONMENT;
  throw new CliError(
    "invalid-args",
    "--tests acts on the database `env.test` binds, which the wrangler config does not declare: declare `env.test`, as `forge cf dev --tests` requires",
  );
}

function refuseRemoteLocalEnvironment(env: string | null, target: DbTarget, spec: string): void {
  if (!isLocalEnvironment(env) || !isRemotePlace(target.place)) return;
  const tests = env === TEST_ENVIRONMENT;
  throw new CliError(
    "invalid-args",
    `--target ${spec} is refused for \`env.${env}\`, which only \`${localServeCommand(env)}\` serves and nothing deploys — use ${tests ? "--tests (local)" : "--target local"} instead`,
  );
}

function refuseTestsElsewhere(target: DbTarget, tests: boolean): void {
  if (!tests || target.place === "local") return;
  throw new CliError("invalid-args", `--tests names the local database \`forge cf dev --tests\` serves; drop --target ${formatTarget(target)}`);
}

/** Loads the wrangler config, picks the database and target, and refuses a remote place with no real id. @internal */
export function resolveDbConfig(request: DbConfigRequest): DbConfig {
  const target = parseTarget(request.target);
  if (target === null) throw new CliError("invalid-args", describeTargetGrammar(request.target));
  refuseTestsElsewhere(target, request.tests === true);

  const root = resolve(request.root);
  const configPath = resolve(root, request.config);
  const loaded = loadWranglerConfig(configPath);
  const env = resolveRequestEnv(loaded.config, request.env, request.tests === true);
  refuseRemoteLocalEnvironment(env, target, request.target);
  const entries = d1Entries(loaded.config, env);
  const entryNamedByTarget = target.place === "standby" ? null : target.database;
  const chosen = selectD1Entry(entries, request.db ?? entryNamedByTarget, configPath);
  if (request.db !== undefined && entryNamedByTarget !== null && selectD1Entry(entries, entryNamedByTarget, configPath) !== chosen) {
    throw new CliError(
      "invalid-args",
      `--target ${request.target} and --db ${request.db} name different d1_databases entries in ${configPath} — name the database once, or the same one in both`,
    );
  }
  const entry = toD1Entry(chosen, configPath);

  const refusal = refuseRemote(target.place, target.place === "preview" ? entry.previewDatabaseId : entry.databaseId);
  if (refusal !== null) throw new CliError("invalid-args", refusal);

  return { root, configPath, config: loaded.config, env, entry, target };
}
