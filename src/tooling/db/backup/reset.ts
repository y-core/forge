import { join } from "node:path";

import { CliError } from "../../cli/errors";
import { sharedD1Databases } from "../config";
import { persistRoot } from "../home";
import { acquireApplyLock } from "../migrate/lock";
import { classifyTable } from "../sql";
import { isRemotePlace } from "../target";
import type { DbRunContext } from "../types";
import { compareRowCounts, liveRowCounts, readLocalDump, readLocalDumpBytes, resolveDumpSource } from "./dumps";
import type { ResetOptions, ResetOutcome, ResetPlan } from "./types";

/** How old a dump may be for a reset to rely on it. @internal */
export const RESET_DUMP_MAX_AGE_MS = 24 * 60 * 60_000;

function appRowTotal(counts: ReadonlyMap<string, number>): number {
  return [...counts].filter(([name]) => classifyTable(name) === "app").reduce((total, [, count]) => total + count, 0);
}

/** Checks a reset before it asks, through to the R2 dump that proves its rows recoverable. @public */
export async function prepareReset(run: DbRunContext, options: ResetOptions): Promise<ResetPlan> {
  const { io, home, config } = run;
  if (isRemotePlace(config.target.place)) {
    throw new CliError(
      "invalid-args",
      `${config.target.place} cannot be reset from here — return a deployed database to a point in time with \`forge db bookmark restore\`, or replace it with \`wrangler d1 create\``,
    );
  }

  const declared = sharedD1Databases(config.config);
  if (config.target.place === "local" && declared.length > 1) {
    throw new CliError(
      "invalid-args",
      `${config.configPath} declares ${declared.length} d1 databases across its environments (${declared.join(", ")}) and the miniflare state filename is a hash — this tool cannot reset one of several`,
    );
  }

  if (options.expect !== home.database) {
    throw new CliError("invalid-args", `--expect ${options.expect} does not name this target, which is ${home.database}`);
  }

  const state = join(persistRoot(home), "d1", "miniflare-D1DatabaseObject");
  if (!io.exists(state)) return { database: home.database, state: null, rows: 0, backedUpBy: null };

  const counts = await liveRowCounts(run, home);
  const rows = appRowTotal(counts);

  let backedUpBy: string | null = null;
  if (rows > 0 && !options.allowUnbacked) {
    const unbacked = "Run `forge db backup` first, or pass --allow-unbacked if this database is genuinely disposable";
    const source = resolveDumpSource(run, { bucket: options.bucket, prefix: options.prefix });
    const sidecar = await readLocalDump(run, source, options.dump).catch((error: unknown) => {
      throw error instanceof CliError ? new CliError("invalid-args", `${home.database} holds ${rows} rows and ${error.message}`) : error;
    });
    const age = io.now().getTime() - Date.parse(sidecar.takenAt);
    const stale = compareRowCounts(sidecar, counts);
    if (!Number.isFinite(age) || age < 0) stale.unshift(`its takenAt ${JSON.stringify(sidecar.takenAt)} is not an instant in the past`);
    else if (age > RESET_DUMP_MAX_AGE_MS)
      stale.unshift(`it was taken ${sidecar.takenAt}, more than ${RESET_DUMP_MAX_AGE_MS / 3_600_000} hours ago`);
    await readLocalDumpBytes(run, source, sidecar).catch((error: unknown) => {
      if (!(error instanceof CliError)) throw error;
      stale.unshift(error.message);
    });
    if (stale.length > 0) {
      throw new CliError(
        "invalid-args",
        `${sidecar.key} no longer describes ${home.database}, so it does not prove these ${rows} rows are recoverable:\n  ${stale.join("\n  ")}\n${unbacked}`,
      );
    }
    backedUpBy = sidecar.key;
  }

  return { database: home.database, state, rows, backedUpBy };
}

async function removeUnchangedState(run: DbRunContext, plan: ResetPlan, state: string): Promise<void> {
  const release = acquireApplyLock(run.io, run.home, "reset");
  try {
    const rows = appRowTotal(await liveRowCounts(run, run.home));
    if (rows !== plan.rows) {
      throw new CliError(
        "invalid-args",
        `${plan.database} holds ${rows} rows where ${plan.rows} were checked before the confirmation, so nothing was removed — run \`forge db reset\` again`,
      );
    }
    await run.io.closeD1(run.home);
    run.io.remove(state);
  } finally {
    release();
  }
}

/** Removes the state directory a prepared reset named, if any, under the apply lock and only while its rows still number what was checked, and reports. @public */
export async function executeReset(run: DbRunContext, plan: ResetPlan): Promise<ResetOutcome> {
  if (plan.state !== null) await removeUnchangedState(run, plan, plan.state);
  return { database: plan.database, rows: plan.rows, removed: plan.state, backedUpBy: plan.backedUpBy };
}
