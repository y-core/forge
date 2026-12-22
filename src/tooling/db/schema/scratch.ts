import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { CliError } from "../../cli/errors";
import { executeFile } from "../d1";
import { sha256 } from "../digest";
import { clearLocalState, synthesizeHome } from "../home";
import { applyMigrations } from "../migrate/applier";
import { acquireApplyLock } from "../migrate/lock";
import type { DbConfig, DbIo, DbRunContext, Home, Migration } from "../types";
import { isSchemaModel } from "./snapshot";
import { SCHEMA_MODEL_VERSION } from "./types";
import type { DesiredState, SchemaModel, ScratchSide } from "./types";

/** The config every compose scratch is synthesized from: the app's, with the target forced to `local`. @internal */
export function localScratchConfig(config: DbConfig): DbConfig {
  return { ...config, target: { place: "local", database: null } };
}

function scratchDir(config: DbConfig, side: ScratchSide): string {
  return join(config.root, ".forge", "scratch", "compose", side);
}

/** Claims one scratch side for this run, so a concurrent run cannot clear and reload it while this one reads it, returning the call that gives it back. @internal */
export function acquireScratchLock(run: DbRunContext, side: ScratchSide, verb: string): () => void {
  return acquireApplyLock(run.io, { dir: scratchDir(localScratchConfig(run.config), side) }, verb);
}

/** Runs `work` holding each named scratch side's lock, giving every one back however it ends. @internal */
export async function withScratchLocks<T>(run: DbRunContext, sides: readonly ScratchSide[], verb: string, work: () => Promise<T>): Promise<T> {
  const releases: (() => void)[] = [];
  try {
    for (const side of sides) releases.push(acquireScratchLock(run, side, verb));
    return await work();
  } finally {
    for (const release of releases.reverse()) release();
  }
}

/** A fresh, empty scratch database for one side. @internal */
export async function composeScratchHome(run: DbRunContext, side: ScratchSide): Promise<Home> {
  const config = localScratchConfig(run.config);
  const home = synthesizeHome(config, run.io, {
    label: `scratch:compose-${side}`,
    database: `${run.config.entry.databaseName}-compose-${side}`,
    dir: scratchDir(config, side),
  });
  await clearLocalState(run.io, home);
  return home;
}

/** Replays the merged migrations into an empty scratch database exactly as an apply would, naming the file that fails. @internal */
export async function replayBaseline(run: DbRunContext, migrations: readonly Migration[]): Promise<Home> {
  const home = await composeScratchHome(run, "baseline");
  try {
    await applyMigrations(run, home, migrations, { label: join("compose", "baseline"), record: false });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliError("invalid-args", `the baseline replay failed — a migration on disk does not apply to an empty database:\n${detail}`);
  }
  return home;
}

/** Loads every declared schema into one empty scratch database in the order `config/db.config.ts` names them, naming the one that does not execute. @internal */
export async function loadDesired(run: DbRunContext, desired: readonly DesiredState[], side: ScratchSide = "desired"): Promise<Home> {
  const dir = scratchDir(localScratchConfig(run.config), side);
  const filesDir = join(dir, "files");
  run.io.remove(filesDir);
  run.io.mkdir(filesDir);
  const home = await composeScratchHome(run, side);
  for (const state of desired) {
    const file = join(filesDir, `${state.source.replace(/[^A-Za-z0-9_-]+/g, "_")}.sql`);
    run.io.writeText(file, state.text);
    try {
      await executeFile(run.io, home, file);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new CliError("invalid-args", `${state.path} does not execute against an empty database:\n${detail}`);
    }
  }
  return home;
}

/** The installed forge's version, for the compose stamp. @internal */
export function forgeVersion(io: DbIo): string {
  try {
    const manifest = JSON.parse(io.readText(fileURLToPath(new URL("../../../../package.json", import.meta.url)))) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

/** The cache key for one side's model: the model version, the wrangler that built it, and a digest of that side's inputs. @internal */
export function scratchModelKey(wrangler: string, inputsDigest: string): string {
  return sha256(`${SCHEMA_MODEL_VERSION}\0${wrangler}\0${inputsDigest}`).slice(0, 16);
}

/** A side's model from its cache when the key matches, else from `produce`, which is then cached; one model is kept per side. @internal */
export async function cachedSchemaModel(
  run: DbRunContext,
  side: ScratchSide,
  key: string,
  cache: boolean,
  produce: () => Promise<SchemaModel>,
): Promise<SchemaModel> {
  const cacheDir = join(scratchDir(localScratchConfig(run.config), side), "cache");
  const path = join(cacheDir, key, "model.json");
  if (cache && run.io.exists(path)) {
    try {
      const parsed: unknown = JSON.parse(run.io.readText(path));
      if (isSchemaModel(parsed)) return parsed;
    } catch {}
  }
  const model = await produce();
  if (run.io.exists(cacheDir)) for (const entry of run.io.readDir(cacheDir)) if (entry !== key) run.io.remove(join(cacheDir, entry));
  run.io.mkdir(join(cacheDir, key));
  run.io.writeText(path, `${JSON.stringify(model)}\n`);
  return model;
}
