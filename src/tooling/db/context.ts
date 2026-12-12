import { resolve } from "node:path";
import process from "node:process";

import { D1_WRITE_PERMISSION } from "../cf/api/endpoints";
import { resolveCfAuth } from "../cf/auth";
import { readDeployment } from "../cf/config/environment";
import type { CfAuth } from "../cf/types";
import { CliError } from "../cli/errors";
import type { CliContext } from "../cli/types";
import { stylePlain } from "../term/color";
import { d1Entries, resolveDbConfig } from "./config";
import { DEFAULT_DB_CONFIG, loadHostConfig, migrationsDirRefusal } from "./declared";
import { resolveHome } from "./home";
import { realDbIo } from "./io";
import { isRemotePlace } from "./target";
import type { DbConfig, DbContextOverrides, DbIo, DbRunContext, SharedDbFlags } from "./types";

/** The flags every `forge db` verb declares, spelled once. @internal */
export const SHARED_DB_FLAGS = {
  target: {
    type: "string" as const,
    short: "t",
    description: "Which database: place[:database], place being local, standby, remote or preview",
    default: "local",
  },
  db: { type: "string" as const, description: "The d1_databases binding or database_name, when the config declares more than one" },
  config: { type: "string" as const, short: "c", description: "Path to wrangler.jsonc", default: "wrangler.jsonc" },
  env: { type: "string" as const, short: "e", description: "Wrangler environment: the config's `env.<name>` block" },
  root: { type: "string" as const, description: "Application root. Defaults to the current directory" },
  json: { type: "boolean" as const, description: "Print the result as a JSON document instead of a report. The only thing written to stdout" },
  yes: { type: "boolean" as const, description: "Skip the confirmation a destructive verb asks. Required in a non-interactive run" },
};

/** The flag that points a `forge db` or `forge auth` verb at the local state `forge cf dev --tests` serves. @internal */
export const TESTS_DB_FLAG = {
  tests: {
    type: "boolean" as const,
    description:
      "Act on the local database `forge cf dev --tests` serves: the tests profile's state directory, cleared when it starts, through `env.test`'s D1 entry. Only with --target local",
  },
};

function deployedCredentials(config: DbConfig, io: DbIo): Promise<CfAuth> {
  const read = readDeployment(config.config, config.env);
  const accountId = read.ok ? read.data.effective.account_id : undefined;
  return resolveCfAuth({ env: io.env, scope: D1_WRITE_PERMISSION, accountId, fetch: io.fetch });
}

/** Resolves the shared flags into a run context. @public */
export async function resolveDbContext(flags: SharedDbFlags, ctx?: CliContext, overrides: DbContextOverrides = {}): Promise<DbRunContext> {
  const root = resolve(flags.root ?? process.cwd());
  const json = Boolean(flags.json);
  const print = (line: string) => (ctx?.io.stdout ?? console.log)(line);
  const io = overrides.io ?? realDbIo((line) => (ctx?.io.stderr ?? console.error)(line));
  const config = resolveDbConfig({ root, config: flags.config, db: flags.db, env: flags.env, target: flags.target, tests: flags.tests === true });
  const auth = isRemotePlace(config.target.place) ? await deployedCredentials(config, io) : null;
  const home = resolveHome(config, io, auth, flags.tests === true);
  const host = overrides.host ?? (await loadHostConfig(root, DEFAULT_DB_CONFIG, false));
  const run: DbRunContext = { config, home, io, host, json, yes: Boolean(flags.yes), style: json ? stylePlain : (ctx?.out ?? stylePlain), print };
  const entry = d1Entries(config.config, config.env).find((candidate) => candidate.binding === config.entry.binding);
  const refusal = migrationsDirRefusal(run, entry?.migrations_dir, entry?.migrations_pattern);
  if (refusal !== null) throw new CliError("invalid-args", refusal);
  return run;
}

/** The lifetime of one `forge db` verb: every handle it opened over local state is released before it returns. @public */
export async function withDbRun<T>(
  flags: SharedDbFlags,
  ctx: CliContext | undefined,
  overrides: DbContextOverrides,
  body: (run: DbRunContext) => Promise<T>,
): Promise<T> {
  const run = await resolveDbContext(flags, ctx, overrides);
  try {
    return await body(run);
  } finally {
    await run.io.closeD1(null);
  }
}

/** Names the run's database and its home, as `<database> (<label>)`, for a message. @internal */
export function describeDbLocation(run: DbRunContext): string {
  return `${run.home.database} (${run.home.label})`;
}

/** Where a confirmation prints: stderr under `--json`, else stdout. @public */
export function resolveConfirmPrinter(run: DbRunContext): (line: string) => void {
  return run.json ? (line) => run.io.log(line) : run.print;
}
