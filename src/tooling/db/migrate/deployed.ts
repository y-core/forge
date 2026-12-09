import { resolve } from "node:path";

import type { ApplyMigrate } from "../../cf/apply/types";
import { loadWranglerConfig } from "../../cf/config/parse";
import { d1Entries } from "../config";
import { withDbRun } from "../context";
import { formatTarget } from "../target";
import type { DbContextOverrides } from "../types";
import { runMigrate } from "./apply";

/** The migration runner `forge cf apply` calls, planning or applying the remote D1 migrations and skipping a config that declares no D1 database. @public */
export function createDeployedMigrate(overrides: DbContextOverrides = {}): ApplyMigrate {
  return async (input) => {
    if (d1Entries(loadWranglerConfig(resolve(input.root, input.config)).config, null).length === 0) {
      return { kind: "skipped", reason: `${input.config} declares no d1_databases` };
    }
    const flags = { target: "remote", db: undefined, config: input.config, env: undefined, root: input.root, json: !input.commit, yes: true };
    return withDbRun(flags, input.ctx, overrides, async (run) => {
      const outcome = await runMigrate(run, { dryRun: !input.commit, bookmark: true, rehearse: false });
      const where = { database: run.home.database, target: formatTarget(run.config.target) };
      return input.commit ? { kind: "applied", ...where, applied: outcome.applied } : { kind: "planned", ...where, pending: outcome.pending ?? [] };
    });
  };
}
