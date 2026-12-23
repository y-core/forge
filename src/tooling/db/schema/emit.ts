import { compareCodePoints } from "../../../storage/db/schema";
import { CliError } from "../../cli/errors";
import { quoteSqlIdentifier } from "../sql";
import { bareSqlName, readQualifiedObjectName, scanSql, splitCreateTableBody, sqlIdentifierKey } from "./normalize";
import { closingSqlParen, isSqlName, isSqlPunct, isSqlWord, spokenSqlTokens } from "./nullability";
import type { SchemaDiff, SchemaModel, SchemaRename, SchemaTable, SqlToken } from "./types";

const REBUILD_TABLE_PREFIX = "_forge_new_";

/** Tables ordered so every table follows the tables it references; a cycle falls back to name order. @internal */
export function orderTablesByForeignKeys(tables: readonly SchemaTable[]): SchemaTable[] {
  const names = new Set(tables.map((table) => sqlIdentifierKey(table.name)));
  const remaining = new Map(tables.map((table) => [sqlIdentifierKey(table.name), table]));
  const ordered: SchemaTable[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter((table) =>
        table.foreignKeys.every(
          (fk) =>
            sqlIdentifierKey(fk.table) === sqlIdentifierKey(table.name) ||
            !names.has(sqlIdentifierKey(fk.table)) ||
            !remaining.has(sqlIdentifierKey(fk.table)),
        ),
      )
      .sort((a, b) => compareCodePoints(a.name, b.name));
    const next = ready[0] ?? [...remaining.values()].sort((a, b) => compareCodePoints(a.name, b.name))[0];
    if (next === undefined) break;
    ordered.push(next);
    remaining.delete(sqlIdentifierKey(next.name));
  }
  return ordered;
}

/** Every table that has to be rebuilt alongside `roots`: each one, and every table whose FOREIGN KEY points at one of them, transitively. @internal */
export function rebuildClosure(baseline: SchemaModel, roots: readonly string[]): string[] {
  const closure = new Map(roots.map((name) => [sqlIdentifierKey(name), name]));
  let grew = true;
  while (grew) {
    grew = false;
    for (const table of baseline.tables) {
      if (closure.has(sqlIdentifierKey(table.name))) continue;
      if (table.foreignKeys.some((fk) => closure.has(sqlIdentifierKey(fk.table)))) {
        closure.set(sqlIdentifierKey(table.name), table.name);
        grew = true;
      }
    }
  }
  return [...closure.values()];
}

function describeParents(names: readonly string[]): string {
  return names.length === 0 ? "no table" : names.join(", ");
}

function repointReferences(table: SchemaTable, body: number, rebuilt: ReadonlySet<string>): string {
  const sql = table.sql.slice(body);
  const tokens = scanSql(sql).filter((token) => token.kind !== "comment" && token.kind !== "space");
  const edits: { start: number; end: number; text: string }[] = [];
  const repointed: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const word = tokens[i];
    if (word === undefined || word.kind !== "word" || word.text.toUpperCase() !== "REFERENCES") continue;
    const target = readQualifiedObjectName(tokens, i + 1);
    if (target === null) continue;
    const name = [...rebuilt].find((candidate) => sqlIdentifierKey(candidate) === sqlIdentifierKey(target.name));
    if (name === undefined) continue;
    edits.push({ start: target.start, end: target.end, text: quoteSqlIdentifier(`${REBUILD_TABLE_PREFIX}${name}`) });
    repointed.push(name);
  }
  // SQLite read the model's keys itself, so a spelling this scan misses shows here: a child left on the old parent is emptied when that is dropped.
  const owed = table.foreignKeys.map((fk) => sqlIdentifierKey(fk.table)).filter((name) => rebuilt.has(name));
  if (repointed.sort(compareCodePoints).join("\0") !== owed.sort(compareCodePoints).join("\0")) {
    throw new CliError(
      "invalid-args",
      `the rebuild of ${table.name} repoints references to ${describeParents(repointed)} where its foreign keys name ${describeParents(owed)} — this is a forge bug, and nothing was written`,
    );
  }
  let out = sql;
  for (const edit of edits.reverse()) out = `${out.slice(0, edit.start)}${edit.text}${out.slice(edit.end)}`;
  return out;
}

function qualifiesWith(tokens: readonly SqlToken[], i: number, key: string): boolean {
  const token = tokens[i];
  if (!isSqlName(token)) return false;
  const parts = token.kind === "word" ? token.text.split(".") : [bareSqlName(token)];
  const followed = isSqlPunct(tokens[i + 1], ".") ? parts : parts.slice(0, -1);
  return followed.some((part) => sqlIdentifierKey(part) === key);
}

function selfNamingClause(table: SchemaTable): string | null {
  const key = sqlIdentifierKey(table.name);
  for (const { source } of splitCreateTableBody(table.sql).clauses) {
    const tokens = spokenSqlTokens(source);
    const at = tokens.findIndex((_, i) => qualifiesWith(tokens, i, key));
    if (at === -1) continue;
    const check = tokens.findIndex((token, i) => isSqlWord(token, "CHECK") && i < at && closingSqlParen(tokens, i + 1) > at);
    return check === -1 ? source : source.slice(tokens[check]?.start, tokens[closingSqlParen(tokens, check + 1)]?.end);
  }
  return null;
}

function refuseSelfNaming(table: SchemaTable): void {
  const clause = selfNamingClause(table);
  if (clause === null) return;
  throw new CliError(
    "invalid-args",
    `${table.name} has to be rebuilt, and ${clause} names the table itself, which SQLite cannot resolve while the copy has another name — write the column without the \`${table.name}.\` in the declared schema; nothing was written`,
  );
}

function createStatement(sql: string): string {
  const trimmed = sql.trim();
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
}

function renameStatements(renames: readonly SchemaRename[]): string[] {
  return renames.map((rename) =>
    rename.kind === "table"
      ? `ALTER TABLE ${quoteSqlIdentifier(rename.from)} RENAME TO ${quoteSqlIdentifier(rename.to)};`
      : `ALTER TABLE ${quoteSqlIdentifier(rename.table)} RENAME COLUMN ${quoteSqlIdentifier(rename.from)} TO ${quoteSqlIdentifier(rename.to)};`,
  );
}

/** The SQL that takes the baseline to the desired model, in the one order every step is safe in. @internal */
export function emitMigrationSql(diff: SchemaDiff, baseline: SchemaModel, desired: SchemaModel, renames: readonly SchemaRename[] = []): string {
  const desiredTable = new Map(desired.tables.map((table) => [sqlIdentifierKey(table.name), table]));
  const baselineTable = new Map(baseline.tables.map((table) => [sqlIdentifierKey(table.name), table]));
  const rebuiltRoots = [...diff.tables.filter((change) => change.kind === "rebuild").map((change) => change.name), ...diff.dropDependents];
  const dropped = new Map(diff.tables.filter((change) => change.kind === "drop").map((change) => [sqlIdentifierKey(change.name), change.name]));
  const closure = rebuildClosure(baseline, rebuiltRoots).filter(
    (name) => !dropped.has(sqlIdentifierKey(name)) && desiredTable.has(sqlIdentifierKey(name)),
  );
  const rebuilt = new Set(closure.map(sqlIdentifierKey));
  const rebuilding = rebuilt.size > 0;
  const created = new Set(diff.tables.filter((change) => change.kind === "create").map((change) => sqlIdentifierKey(change.name)));

  const out: string[] = [];
  out.push(...renameStatements(renames));

  const viewsToDrop = rebuilding ? baseline.views.map((view) => view.name) : [...diff.views.dropped, ...diff.views.changed];
  const triggersToDrop = rebuilding ? baseline.triggers.map((trigger) => trigger.name) : [...diff.triggers.dropped, ...diff.triggers.changed];
  for (const name of viewsToDrop) out.push(`DROP VIEW IF EXISTS ${quoteSqlIdentifier(name)};`);
  for (const name of triggersToDrop) out.push(`DROP TRIGGER IF EXISTS ${quoteSqlIdentifier(name)};`);
  const baselineIndex = new Map(baseline.indexes.map((index) => [sqlIdentifierKey(index.name), index]));
  for (const name of [...diff.indexes.dropped, ...diff.indexes.changed]) {
    if (rebuilt.has(sqlIdentifierKey(baselineIndex.get(sqlIdentifierKey(name))?.table ?? ""))) continue;
    out.push(`DROP INDEX IF EXISTS ${quoteSqlIdentifier(name)};`);
  }

  for (const table of orderTablesByForeignKeys(desired.tables.filter((candidate) => created.has(sqlIdentifierKey(candidate.name)))))
    out.push(createStatement(table.sql));

  for (const change of diff.tables) {
    if (change.kind !== "alter" || rebuilt.has(sqlIdentifierKey(change.name))) continue;
    for (const name of change.dropped) out.push(`ALTER TABLE ${quoteSqlIdentifier(change.name)} DROP COLUMN ${quoteSqlIdentifier(name)};`);
    for (const column of change.added) out.push(`ALTER TABLE ${quoteSqlIdentifier(change.name)} ADD COLUMN ${column.definitionSource};`);
  }

  const ordered = orderTablesByForeignKeys(
    closure.map((name) => desiredTable.get(sqlIdentifierKey(name))).filter((found): found is SchemaTable => found !== undefined),
  );
  const replacementOf = (table: SchemaTable) => quoteSqlIdentifier(`${REBUILD_TABLE_PREFIX}${table.name}`);
  // Every replacement exists before the first copy, since two tables that reference each other each need the other's to insert into.
  for (const table of ordered) {
    refuseSelfNaming(table);
    const parts = splitCreateTableBody(table.sql);
    out.push(createStatement(`CREATE TABLE ${replacementOf(table)} ${repointReferences(table, parts.open, rebuilt)}`));
  }
  for (const table of ordered) {
    const was = baselineTable.get(sqlIdentifierKey(table.name));
    // A generated column reads as its computed values, which one made ordinary has to be given; only the target may not be generated.
    const before = new Set((was?.columns ?? []).map((column) => sqlIdentifierKey(column.name)));
    const columns = table.columns
      .filter((column) => column.hidden === 0 && before.has(sqlIdentifierKey(column.name)))
      .map((column) => quoteSqlIdentifier(column.name))
      .join(", ");
    if (columns !== "") out.push(`INSERT INTO ${replacementOf(table)} (${columns}) SELECT ${columns} FROM ${quoteSqlIdentifier(table.name)};`);
  }
  for (const table of [...ordered].reverse()) out.push(`DROP TABLE ${quoteSqlIdentifier(table.name)};`);
  for (const table of orderTablesByForeignKeys(baseline.tables.filter((candidate) => dropped.has(sqlIdentifierKey(candidate.name)))).reverse())
    out.push(`DROP TABLE IF EXISTS ${quoteSqlIdentifier(table.name)};`);
  for (const table of ordered) out.push(`ALTER TABLE ${replacementOf(table)} RENAME TO ${quoteSqlIdentifier(table.name)};`);

  const wantIndex = new Set([...diff.indexes.created, ...diff.indexes.changed].map(sqlIdentifierKey));
  let indexed = false;
  for (const index of desired.indexes) {
    const want =
      wantIndex.has(sqlIdentifierKey(index.name)) || created.has(sqlIdentifierKey(index.table)) || rebuilt.has(sqlIdentifierKey(index.table));
    if (!want) continue;
    out.push(createStatement(index.sql));
    indexed = true;
  }
  const wantView = new Set(
    (rebuilding ? desired.views.map((view) => view.name) : [...diff.views.created, ...diff.views.changed]).map(sqlIdentifierKey),
  );
  for (const view of desired.views) if (wantView.has(sqlIdentifierKey(view.name))) out.push(createStatement(view.sql));
  // Dropping a view drops the INSTEAD OF triggers on it, which the diff counts as unchanged.
  const triggerless = new Set([...created, ...diff.views.changed.map(sqlIdentifierKey)]);
  const wantTrigger = new Set(
    (rebuilding ? desired.triggers.map((trigger) => trigger.name) : [...diff.triggers.created, ...diff.triggers.changed]).map(sqlIdentifierKey),
  );
  for (const trigger of desired.triggers) {
    if (wantTrigger.has(sqlIdentifierKey(trigger.name)) || triggerless.has(sqlIdentifierKey(trigger.table))) out.push(createStatement(trigger.sql));
  }

  if (out.length === 0) return "";
  if (indexed) out.push("PRAGMA optimize;");
  return `PRAGMA defer_foreign_keys = true;\n\n${out.join("\n\n")}\n`;
}
