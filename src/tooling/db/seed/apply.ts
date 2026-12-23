import { join, resolve } from "node:path";

import { confirm } from "../../cli/confirm";
import { CliError } from "../../cli/errors";
import { captureTimeTravelBookmark } from "../bookmark";
import { resolveConfirmPrinter } from "../context";
import { executeSql, queryRowsIfTable } from "../d1";
import { declaredSeeds } from "../declared";
import { refuseSchemaDrift, schemaDrift } from "../drift";
import { readTargetFacts } from "../migrate/apply";
import { ensureCompanionTables } from "../migrate/companions";
import { readMigrations } from "../migrate/files";
import { formatLintFinding } from "../migrate/lint";
import { acquireApplyLock } from "../migrate/lock";
import { planApply } from "../migrate/plan";
import { applyRecordedSql } from "../recorded";
import { quoteSqlLiteral } from "../sql";
import { isRemotePlace } from "../target";
import type { Bookmark, DbRunContext, DeclaredPath, LintFinding, RecordedChecksum, Seed, SeedOutcome, SeedPlan, SeedRecord } from "../types";
import { refuseSchemaChangingSeeds, seedName } from "./effect";
import { discoverSeeds, expandSeedEnv } from "./files";
import { lintSeed, lintSeeds } from "./lint";
import { planSeeds, recordSeedSql } from "./plan";

async function readSeedHistory(run: DbRunContext): Promise<SeedRecord[]> {
  const rows = await queryRowsIfTable(run.io, run.home, "SELECT source, name, sha256, applied_at FROM _forge_seed_history ORDER BY source, name");
  if (rows === null) return [];
  return rows.map((row) => ({
    source: String(row.source ?? ""),
    name: String(row.name),
    sha256: String(row.sha256),
    appliedAt: Number(row.applied_at),
  }));
}

/** The declared seeds directory `--dir` names, refused when config/db.config.ts declares none it matches. @internal */
export function selectSeedDir(run: DbRunContext, dir: string): DeclaredPath {
  const declared = declaredSeeds(run);
  const wanted = dir.startsWith("@") ? null : resolve(run.config.root, dir);
  const match = declared.find((entry) => entry.declared === dir || (wanted !== null && resolve(entry.path) === wanted));
  if (match !== undefined) return match;
  const names = declared.length === 0 ? "it declares none" : `name one of ${declared.map((entry) => entry.declared).join(", ")}`;
  throw new CliError("invalid-args", `--dir ${dir} names no seeds directory config/db.config.ts declares — ${names}`);
}

/** Every seed on disk: each declared directory's, in the order `config/db.config.ts` names them, or the one declared directory `--dir` names. @public */
export function readSeeds(run: DbRunContext, dir?: string | undefined): readonly Seed[] {
  const sources = dir === undefined ? declaredSeeds(run) : [selectSeedDir(run, dir)];
  return sources.flatMap((source) => discoverSeeds(run.io, source));
}

function refusePendingMigrations(run: DbRunContext, recorded: readonly RecordedChecksum[]): void {
  const plan = planApply({ discovered: readMigrations(run), applied: recorded.map((record) => record.appliedName) });
  if (plan.pending.length === 0) return;
  throw new CliError(
    "invalid-args",
    `${run.home.database} (${run.config.target.place}) has ${plan.pending.length} pending migration(s): ${plan.pending.map((m) => m.name).join(", ")}. Run \`forge db migrate\` first.`,
  );
}

const findingKey = (finding: LintFinding) => `${finding.file}:${finding.line}:${finding.rule}`;

function seedFindings(seeds: readonly Seed[], expanded: ReadonlyMap<Seed, string>): LintFinding[] {
  const written = lintSeeds(seeds);
  const seen = new Set(written.map(findingKey));
  const substituted = seeds.flatMap((seed) => lintSeed(seed.path, expanded.get(seed) ?? seed.sql));
  return [...written, ...substituted.filter((finding) => !seen.has(findingKey(finding)))];
}

function enforceSeedLint(run: DbRunContext, findings: readonly LintFinding[]): void {
  if (findings.length === 0) return;
  throw new CliError(
    "invalid-args",
    `${findings.length} lint finding(s) in the seeds, so nothing was seeded:\n${findings.map(formatLintFinding).join("\n")}`,
  );
}

async function confirmSeed(run: DbRunContext, plan: SeedPlan): Promise<void> {
  const place = run.config.target.place;
  await confirm({
    verb: "seed",
    what: `${run.home.database} (${place})`,
    detail: plan.apply.map(seedName).join(", "),
    consequence: "Seeds are ordinary SQL against a deployed database; the undo is `forge db bookmark restore`.",
    yes: run.yes,
    print: resolveConfirmPrinter(run),
    ...run.io.terminal,
    cancelMessage: "Seed canceled; the database is unchanged.",
  });
}

interface SeedApplyOptions {
  dir?: string | undefined;
  only?: string | undefined;
  rerun: boolean;
  bookmark: boolean;
}

/** Applies and records every seed that has not run, under the home's apply lock. @internal */
export async function runSeedApply(run: DbRunContext, options: SeedApplyOptions): Promise<SeedOutcome> {
  const release = acquireApplyLock(run.io, run.home, "seed");
  try {
    return await seedUnderLock(run, options);
  } finally {
    release();
  }
}

/** `runSeedApply` for a caller that already holds the home's apply lock. @internal */
export async function seedUnderLock(run: DbRunContext, options: SeedApplyOptions): Promise<SeedOutcome> {
  const remote = isRemotePlace(run.config.target.place);
  const say = run.json ? (line: string) => run.io.log(line) : run.print;
  let bookmark: Bookmark | undefined;
  const applied: string[] = [];
  let plan: SeedPlan;
  try {
    const facts = await readTargetFacts(run.io, run.home);
    refusePendingMigrations(run, facts.recorded);
    refuseSchemaDrift(run, schemaDrift(facts.recorded, facts.inventory));
    const seeds = readSeeds(run, options.dir);
    plan = planSeeds(seeds, await readSeedHistory(run), { only: options.only, rerun: options.rerun, place: run.config.target.place });
    for (const seed of plan.excluded) {
      run.io.log(
        `excluded from ${run.config.target.place}: ${seedName(seed)} — add \`-- forge:places ${run.config.target.place}\` on line 1 to include it`,
      );
    }
    const expanded = new Map(plan.apply.map((seed) => [seed, expandSeedEnv(seed.sql, run.io.env)]));
    enforceSeedLint(run, seedFindings(plan.apply, expanded));
    await refuseSchemaChangingSeeds(run, plan.apply, expanded, facts.inventory);
    if (remote && plan.apply.length > 0) await confirmSeed(run, plan);
    await ensureCompanionTables(run.io, run.home);
    if (remote && plan.apply.length > 0 && options.bookmark) {
      bookmark = await captureTimeTravelBookmark(run.io, run.home, undefined, run.config);
      say(`undo: ${bookmark.restoreCommand}`);
    }

    for (const seed of plan.apply) {
      await applyRecordedSql(run, run.home, {
        label: join("seed", seed.source.replace(/[^A-Za-z0-9_-]+/g, "_")),
        name: seed.name,
        sql: expanded.get(seed) ?? seed.sql,
        written: seed.sql,
        record: recordSeedSql(seed, run.io.now().getTime()),
        remove: true,
      });
      applied.push(seedName(seed));
    }
  } catch (error) {
    if (bookmark !== undefined) say(`the database may be part-seeded — undo with: ${bookmark.restoreCommand}`);
    throw error;
  }

  const outcome: SeedOutcome = {
    applied,
    skipped: plan.skip.map(seedName),
    changed: plan.changed.map(seedName),
    excluded: plan.excluded.map(seedName),
    ...(bookmark === undefined ? {} : { bookmark }),
  };
  if (plan.changed.length > 0 && !options.rerun) {
    for (const seed of plan.changed)
      say(`changed ${seedName(seed)} — applied before and edited since; re-run it with --rerun --only ${seedName(seed)}`);
    throw new CliError(
      "invalid-args",
      `${plan.changed.length} seed(s) changed since they were applied and were not run. Re-run each with --rerun --only <dir>:<name>.`,
    );
  }
  return outcome;
}

/** Reads which seeds would run, which are already in, and which changed since they ran. @internal */
export async function runSeedStatus(run: DbRunContext, options: { dir?: string | undefined }): Promise<SeedPlan> {
  return planSeeds(readSeeds(run, options.dir), await readSeedHistory(run), { rerun: false, place: run.config.target.place });
}

/** Forgets one directory's seed records, or every one. @internal */
export async function runSeedReset(run: DbRunContext, source?: DeclaredPath | undefined): Promise<void> {
  const where = source === undefined ? "" : ` WHERE source = ${quoteSqlLiteral(source.declared)}`;
  const release = acquireApplyLock(run.io, run.home, "seed");
  try {
    await ensureCompanionTables(run.io, run.home);
    await executeSql(run.io, run.home, `DELETE FROM _forge_seed_history${where};`);
  } finally {
    release();
  }
}
