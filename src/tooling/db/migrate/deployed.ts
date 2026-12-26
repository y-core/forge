import { relative, resolve } from "node:path";

import { D1_DATABASE_ID } from "../../cf/api/endpoints";
import type { ApplyMigrate, ApplyMigrateInput } from "../../cf/apply/types";
import { findWranglerConfig } from "../../cf/config/locate";
import { loadWranglerConfig } from "../../cf/config/parse";
import type { D1DatabaseConfig } from "../../cf/types";
import { CliError } from "../../cli/errors";
import { shellQuote } from "../../cli/proc";
import { d1Entries, listEntries } from "../config";
import { withDbRun } from "../context";
import { formatTarget } from "../target";
import type { DbContextOverrides } from "../types";
import { runMigrate } from "./apply";

function uniqueName({ binding, database_name: name }: D1DatabaseConfig, entries: readonly D1DatabaseConfig[]): string {
  const matches = entries.filter((other) => other.binding === name || other.database_name === name).length;
  return name !== undefined && matches === 1 ? name : binding;
}

function describeManualSteps(input: ApplyMigrateInput, entries: readonly D1DatabaseConfig[]): string {
  const file = relative(input.root, resolve(input.root, input.config));
  const config = shellQuote(file);
  // A placeholder id two entries share is no identity: sync creates a database for each.
  const identify = (entry: D1DatabaseConfig) =>
    entry.database_id !== undefined && D1_DATABASE_ID.test(entry.database_id) ? entry.database_id : (entry.database_name ?? entry.binding);
  const distinct = new Map(entries.map((entry) => [identify(entry), entry]));
  const deploy = findWranglerConfig(input.root, undefined) === file ? "" : `, once ${file} is the config it finds, since it takes no other`;
  return [
    `\`forge cf sync --commit --config ${config}\``,
    `\`forge cf sync zone --commit --wrangler ${config}\` if you declare a zone`,
    ...[...distinct.values()].map((entry) => `\`forge db migrate --target remote:${uniqueName(entry, entries)} --config ${config}\``),
    `then \`forge cf deploy\`${deploy}`,
  ].join(", ");
}

/** The migration runner `forge cf apply` calls, planning or applying the remote D1 migrations and skipping a config that declares no D1 database. @public */
export function createDeployedMigrate(overrides: DbContextOverrides = {}): ApplyMigrate {
  return async (input) => {
    const entries = d1Entries(loadWranglerConfig(resolve(input.root, input.config)).config, null);
    if (entries.length === 0) {
      return { kind: "skipped", reason: `${input.config} declares no d1_databases` };
    }
    if (entries.length > 1) {
      throw new CliError(
        "invalid-args",
        `${input.config} declares ${entries.length} d1_databases, and \`forge cf apply\` migrates one: ${listEntries(entries)} — run its steps by hand instead: ${describeManualSteps(input, entries)}`,
      );
    }
    const flags = { target: "remote", db: undefined, config: input.config, env: undefined, root: input.root, json: !input.commit, yes: true };
    return withDbRun(flags, input.ctx, overrides, async (run) => {
      const outcome = await runMigrate(run, { dryRun: !input.commit, bookmark: true, rehearse: false });
      const where = { database: run.home.database, target: formatTarget(run.config.target) };
      return input.commit ? { kind: "applied", ...where, applied: outcome.applied } : { kind: "planned", ...where, pending: outcome.pending ?? [] };
    });
  };
}
