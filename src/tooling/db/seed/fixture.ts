import { dirname, join, resolve } from "node:path";

import { CliError } from "../../cli/errors";
import { executeFile, queryBatches, queryOne } from "../d1";
import { declaredSeeds } from "../declared";
import { sha256 } from "../digest";
import { insertStatement } from "../literal";
import { readSchemaInputs } from "../schema/compose";
import { loadDesired, withScratchLocks } from "../schema/scratch";
import { rowCountSelect, tableInfoSelect, toColumnInfo } from "../sql";
import type { DbRunContext, Home, Place, SeedFixtureOptions, SeedFixtureOutcome } from "../types";
import { parseSeedPlaces, seedVariablesIn } from "./files";

function resolveDeclaredPath(run: DbRunContext, path: string): string {
  if (!path.endsWith(".sql")) throw new CliError("invalid-args", `${path} is not a .sql file, and a seeds directory holds nothing else`);
  const resolved = resolve(run.config.root, path);
  const sources = declaredSeeds(run);
  if (sources.some((source) => dirname(resolved) === resolve(source.path))) return resolved;
  const named = sources.map((source) => source.declared).join(", ");
  throw new CliError(
    "invalid-args",
    `${path} is not directly in any seeds directory \`config/db.config.ts\` names${named === "" ? "" : ` (${named})`} — a seed forge does not read is a file nothing applies`,
  );
}

function formatPlacesLine(places: readonly Place[] | undefined, path: string): string {
  if (places === undefined) return "";
  if (places.length === 0) {
    throw new CliError("invalid-args", "places names no place — leave it out to seed local and standby, or name the places the fixture runs on");
  }
  const line = `-- forge:places ${places.join(",")}\n`;
  parseSeedPlaces(line, path);
  return line;
}

async function declaredColumns(run: DbRunContext, home: Home, tables: readonly string[]): Promise<Map<string, string[]>> {
  const batches = await queryBatches(run.io, home, tables.map(tableInfoSelect));
  const columns = new Map<string, string[]>();
  tables.forEach((table, index) => {
    const names = toColumnInfo(batches[index] ?? []).map((column) => column.name);
    if (names.length === 0)
      throw new CliError("invalid-args", `the declared schema has no table \`${table}\` — the fixture names one it does not create`);
    columns.set(table, names);
  });
  return columns;
}

/** Composes a seed file from rows in memory, proving every one loads into the declared schema before the file is written; a relative `path` is the root's. @public */
export async function composeSeedFixture(run: DbRunContext, options: SeedFixtureOptions): Promise<SeedFixtureOutcome> {
  const path = resolveDeclaredPath(run, options.path);
  const places = formatPlacesLine(options.places, options.path);
  const states = readSchemaInputs(run).states;
  const proven = await withScratchLocks(run, ["fixture"], "seed fixture", async () =>
    proveFixture(run, await loadDesired(run, states, "fixture"), options, places),
  );
  run.io.mkdir(dirname(path));
  run.io.writeText(path, proven.sql);
  return { path, sha256: sha256(proven.sql), sql: proven.sql, tables: proven.tables };
}

async function proveFixture(
  run: DbRunContext,
  home: Home,
  options: SeedFixtureOptions,
  places: string,
): Promise<Pick<SeedFixtureOutcome, "sql" | "tables">> {
  const foreignKeys = Number((await queryOne(run.io, home, "SELECT foreign_keys FROM pragma_foreign_keys")).foreign_keys ?? 0);
  if (foreignKeys !== 1) {
    throw new CliError(
      "invalid-args",
      "the scratch database has foreign keys off, so a row pointing at nothing would load — the fixture proves nothing without them",
    );
  }

  const columns = await declaredColumns(run, home, options.tables);
  const statements: string[] = [];
  const tables = options.tables.map((table) => {
    const declared = columns.get(table) ?? [];
    const rows = options.rows[table] ?? [];
    const missing = declared.filter((column) => rows.some((row) => !Object.hasOwn(row, column)));
    if (missing.length > 0) {
      throw new CliError(
        "invalid-args",
        `${table} declares ${missing.join(", ")}, which the rows given here do not carry — add the column to them`,
      );
    }
    const dropped = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((column) => !declared.includes(column));
    for (const row of rows) statements.push(insertStatement(table, declared, row, { orIgnore: true }));
    return { name: table, rows: rows.length, dropped };
  });

  const sql = `${places}${statements.join("\n")}\n`;

  const variables = seedVariablesIn(sql);
  if (variables.length > 0) {
    throw new CliError(
      "invalid-args",
      `the rows hold ${variables.join(", ")}, which \`seed apply\` substitutes from the environment — reword the value, or the file will not say what it says here`,
    );
  }

  const staged = join(home.dir, "fixture.sql");
  run.io.writeText(staged, sql);
  try {
    await executeFile(run.io, home, staged);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CliError("invalid-args", `the fixture does not load into the declared schema — a row is refused by a constraint:\n${detail}`);
  }

  const counted = await queryBatches(run.io, home, options.tables.map(rowCountSelect));
  options.tables.forEach((table, index) => {
    const loaded = Number(counted[index]?.[0]?.rows ?? 0);
    const authored = (options.rows[table] ?? []).length;
    if (loaded !== authored) {
      throw new CliError(
        "invalid-args",
        `${table}: ${authored} row(s) are given here and ${loaded} loaded — two of them share a key, and OR IGNORE dropped one`,
      );
    }
  });

  return { sql, tables };
}
