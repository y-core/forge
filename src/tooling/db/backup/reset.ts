import { join } from "node:path";

import { bytesToHex, utf8Encode } from "../../../crypto/primitives/bytes";
import { hmacSign, importHmacKey } from "../../../crypto/primitives/hmac";
import type { D1BackupHazard } from "../../../storage/backup/types";
import { CliError } from "../../cli/errors";
import { sharedD1Databases } from "../config";
import { persistRoot } from "../home";
import { acquireApplyLock } from "../migrate/lock";
import { classifyTable } from "../sql";
import { isRemotePlace } from "../target";
import type { DbRunContext } from "../types";
import { describeHazard } from "./describe";
import { compareRowCounts, liveRowCounts, readLocalDump, readLocalDumpBytes, resolveDumpSource } from "./dumps";
import type { ResetOptions, ResetOutcome, ResetPlan } from "./types";

/** How old a dump may be for a reset to rely on it. @internal */
export const RESET_DUMP_MAX_AGE_MS = 24 * 60 * 60_000;

function appRowTotal(counts: ReadonlyMap<string, number>): number {
  return [...counts].filter(([name]) => classifyTable(name) === "app").reduce((total, [, count]) => total + count, 0);
}

// Miniflare's own index of the directory, which holds no app rows.
const MINIFLARE_METADATA = "metadata.sqlite";

const MINIFLARE_D1_KEY = "miniflare-D1DatabaseObject";

/** The file miniflare keeps the local database `id` in, named as workerd names a Durable Object's. @internal */
export async function localDatabaseFile(id: string): Promise<string> {
  const key = await importHmacKey(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8Encode(MINIFLARE_D1_KEY))));
  const name = (await hmacSign(key, id)).slice(0, 16);
  const check = (await hmacSign(key, name)).slice(0, 16);
  return `${bytesToHex(name)}${bytesToHex(check)}.sqlite`;
}

function countedFile({ config: { entry }, home }: DbRunContext): Promise<string> {
  return localDatabaseFile(entry.previewDatabaseId ?? entry.databaseId ?? (home.synthesized ? `${home.database}-local` : entry.binding));
}

function refuseUncountedFiles(run: DbRunContext, state: string, counted: string): void {
  const files = run.io.exists(state) ? run.io.readDir(state).filter((name) => name.endsWith(".sqlite") && name !== MINIFLARE_METADATA) : [];
  if (files.length < 2) return;
  const { database } = run.home;
  const others = files.filter((name) => name !== counted).sort();
  const which = files.includes(counted)
    ? `${counted} is ${database}, and the rest may hold rows, such as those of an earlier database_id: move or delete ${others.join(", ")}`
    : `none of them has the name expected for ${database}, so check what each holds before you move or delete one: ${others.join(", ")}`;
  throw new CliError(
    "invalid-args",
    `${state} holds ${files.length} database files, and a reset removes them all though only ${database} was counted, so nothing was removed — ${which}. Then run \`forge db reset\` again`,
  );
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

  const declared = sharedD1Databases(config.config, home.label === "tests");
  if (config.target.place === "local" && declared.length > 1) {
    throw new CliError(
      "invalid-args",
      `${config.configPath} declares ${declared.length} d1 databases across its environments (${declared.join(", ")}) and the miniflare state filename is a hash — this tool cannot reset one of several`,
    );
  }

  if (options.expect !== home.database) {
    throw new CliError("invalid-args", `--expect ${options.expect} does not name this target, which is ${home.database}`);
  }

  const state = join(persistRoot(home), "d1", MINIFLARE_D1_KEY);
  if (!io.exists(state)) return { database: home.database, state: null, rows: 0, backedUpBy: null, hazards: [] };

  const counts = await liveRowCounts(run, home);
  // After the count, because opening the database creates its file when a changed `database_id` left only the old one.
  refuseUncountedFiles(run, state, await countedFile(run));
  const rows = appRowTotal(counts);

  let backedUpBy: string | null = null;
  let hazards: readonly D1BackupHazard[] = [];
  if (rows > 0 && !options.skipBackupCheck) {
    const unbacked = "Run `forge db backup` first, or pass --skip-backup-check if this database is genuinely disposable";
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
    const refused = sidecar.hazards.filter((hazard) => hazard.kind === "oversized");
    if (refused.length > 0) {
      throw new CliError(
        "invalid-args",
        `${sidecar.key} does not prove these ${rows} rows are recoverable:\n  ${refused.map(describeHazard).join("\n  ")}\nShorten or split those rows and run \`forge db backup\` again, or pass --skip-backup-check if this database is genuinely disposable`,
      );
    }
    backedUpBy = sidecar.key;
    hazards = sidecar.hazards;
  }

  return { database: home.database, state, rows, backedUpBy, hazards };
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
    const counted = await countedFile(run);
    await run.io.closeD1(run.home);
    // Nothing is awaited between this check and the removal, so no file can appear between them in this process.
    refuseUncountedFiles(run, state, counted);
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
