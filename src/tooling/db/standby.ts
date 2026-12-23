import { CliError } from "../cli/errors";
import { clearLocalState } from "./home";
import { migrateUnderLock } from "./migrate/apply";
import { acquireApplyLock } from "./migrate/lock";
import { readSeeds, seedUnderLock } from "./seed/apply";
import type { DbRunContext, StandbyResetOptions, StandbyResetOutcome } from "./types";

/** Refuses a reset aimed at a place other than a standby database, or one that would seed from no seed, before anything asks or runs. @internal */
export function refuseStandbyReset(run: DbRunContext, options: StandbyResetOptions): void {
  if (run.config.target.place !== "standby") {
    throw new CliError(
      "invalid-args",
      `standby reset only builds a standby database, and --target names ${run.config.target.place} — pass --target standby[:<database>]`,
    );
  }
  const seed = options.seed && options.empty !== true;
  if (seed && readSeeds(run, options.dir).length === 0) {
    throw new CliError(
      "invalid-args",
      `standby reset found no seeds${options.dir === undefined ? " in any directory config/db.config.ts names" : ` in ${options.dir}`} — add one, or pass --no-seed to build the standby database with every table empty`,
    );
  }
}

/** Empties a standby database, applies every migration, then applies every seed, all under one hold of its apply lock. @public */
export async function runStandbyReset(run: DbRunContext, options: StandbyResetOptions): Promise<StandbyResetOutcome> {
  refuseStandbyReset(run, options);
  const release = acquireApplyLock(run.io, run.home, "standby reset");
  try {
    return await rebuildStandby(run, options);
  } finally {
    release();
  }
}

async function rebuildStandby(run: DbRunContext, options: StandbyResetOptions): Promise<StandbyResetOutcome> {
  const seed = options.seed && options.empty !== true;
  await clearLocalState(run.io, run.home);
  if (options.empty === true) return { database: run.home.database, applied: [], seeded: [], excluded: [] };

  const migrated = await migrateUnderLock(run, { dryRun: false, bookmark: false, rehearse: false });
  if (!seed) return { database: run.home.database, applied: migrated.applied, seeded: [], excluded: [] };

  const seeded = await seedUnderLock(run, { ...(options.dir === undefined ? {} : { dir: options.dir }), rerun: false, bookmark: false });
  return { database: run.home.database, applied: migrated.applied, seeded: seeded.applied, excluded: seeded.excluded };
}
