import { CliError } from "../../cli/errors";
import { sha256 } from "../digest";
import { sqlColumnAffinity } from "../sql";
import type { SqlAffinity } from "../types";
import { bareSqlName, mentionsSqlIdentifier, sqlIdentifierEquals, sqlIdentifierKey } from "./normalize";
import {
  closingSqlParen,
  isSqlName,
  isSqlPrimaryKeyAt,
  isSqlPunct,
  isSqlWord,
  splitSqlAtDepthZero,
  spokenSqlTokens,
  sqlColumnHasNonNullDefault,
  sqlColumnRefusesOwnNull,
  sqlTokensAtDepthZero,
  unwrapSqlParens,
} from "./nullability";
import type {
  DataDependentStep,
  NamedChanges,
  RebuildReason,
  SchemaColumn,
  SchemaDiff,
  SchemaForeignKey,
  SchemaIndex,
  SchemaModel,
  SchemaRename,
  SchemaTable,
  SqlToken,
  TableChange,
} from "./types";

const RENAME = /^([^.:]+)(?:\.([^.:]+))?:([^.:]+)$/;

/** Parses one `--rename`: `old:new` for a table, `table.old:new` for a column. @internal */
export function parseSchemaRename(spec: string): SchemaRename {
  const match = RENAME.exec(spec.trim());
  if (match === null) throw new CliError("invalid-args", `--rename ${spec} is not \`table:new\` or \`table.column:new\``);
  const [, first, column, to] = match;
  if (column === undefined) return { kind: "table", from: first ?? "", to: to ?? "" };
  return { kind: "column", table: first ?? "", from: column, to: to ?? "" };
}

/** Why the renames cannot apply to this baseline — a `from` that is not there — or nothing. @internal */
export function checkSchemaRenames(baseline: SchemaModel, renames: readonly SchemaRename[]): string[] {
  const problems: string[] = [];
  for (const rename of renames) {
    if (rename.kind === "table") {
      if (!baseline.tables.some((table) => sqlIdentifierEquals(table.name, rename.from))) {
        problems.push(`--rename ${rename.from}:${rename.to} names no table \`${rename.from}\` in the baseline — already renamed, so drop the flag`);
      }
      continue;
    }
    const table = baseline.tables.find((candidate) => sqlIdentifierEquals(candidate.name, rename.table));
    if (table === undefined) {
      problems.push(`--rename ${rename.table}.${rename.from}:${rename.to} names no table \`${rename.table}\` in the baseline`);
    } else if (!table.columns.some((column) => sqlIdentifierEquals(column.name, rename.from))) {
      problems.push(
        `--rename ${rename.table}.${rename.from}:${rename.to} names no column \`${rename.from}\` on \`${rename.table}\` — already renamed, so drop the flag`,
      );
    }
  }
  return problems;
}

function refusesNullUndefaulted(column: SchemaColumn): boolean {
  const tokens = spokenSqlTokens(column.definitionSource);
  // A table-level key holds its columns NOT NULL under STRICT and WITHOUT ROWID, which only `notnull` says.
  return (column.notnull || sqlColumnRefusesOwnNull(tokens)) && !sqlColumnHasNonNullDefault(tokens);
}

function keywordsOf(column: SchemaColumn): string {
  // Each string and quoted name is blanked, so that `DEFAULT 'UNIQUE'` declares no key.
  return spokenSqlTokens(column.definition)
    .map((token) => (token.kind === "word" || token.kind === "punct" ? token.text : "?"))
    .join(" ");
}

/** Why SQLite would refuse `ALTER TABLE … ADD COLUMN` for this column, or null when it would accept it. @internal */
export function refuseAddColumn(column: SchemaColumn): string | null {
  const d = keywordsOf(column);
  if (/\bPRIMARY KEY\b/.test(d)) return "a PRIMARY KEY column cannot be added";
  if (/\bUNIQUE\b/.test(d)) return "a UNIQUE column cannot be added";
  if (refusesNullUndefaulted(column)) return "a column that refuses NULL with no non-NULL DEFAULT cannot be added";
  if (/\bDEFAULT\s*\(/.test(d) || /\bDEFAULT\s+CURRENT_(TIME|DATE|TIMESTAMP)\b/.test(d))
    return "a column whose DEFAULT is not a constant cannot be added";
  if (/\bREFERENCES\b/.test(d) && /\bDEFAULT\b/.test(d) && !/\bDEFAULT\s+NULL\b/.test(d))
    return "a REFERENCES column whose DEFAULT is not NULL cannot be added";
  if (/\bSTORED\b/.test(d) && /\bAS\s*\(/.test(d)) return "a STORED generated column cannot be added";
  return null;
}

/** Why SQLite would refuse `ALTER TABLE … DROP COLUMN` for this column, or null when it would accept it. @internal */
export function refuseDropColumn(table: SchemaTable, name: string, model: SchemaModel): string | null {
  const column = table.columns.find((candidate) => sqlIdentifierEquals(candidate.name, name));
  if (column === undefined) return null;
  if (column.pk > 0) return "a PRIMARY KEY column cannot be dropped";
  if (column.hidden !== 0) return "a generated column cannot be dropped";
  if (/\bUNIQUE\b/.test(keywordsOf(column))) return "a UNIQUE column cannot be dropped";
  const index = model.indexes.find(
    (candidate) =>
      sqlIdentifierEquals(candidate.table, table.name) &&
      (candidate.columns.some((covered) => sqlIdentifierEquals(covered, name)) || mentionsSqlIdentifier(candidate.normalized, name)),
  );
  if (index !== undefined) return `index ${index.name} covers it`;
  if (table.foreignKeys.some((fk) => fk.from.some((from) => sqlIdentifierEquals(from, name)))) return "a FOREIGN KEY column cannot be dropped";
  const constraint = table.constraints.find((text) => mentionsSqlIdentifier(text, name));
  if (constraint !== undefined) return `a table constraint names it: ${constraint}`;
  const trigger = model.triggers.find((candidate) => mentionsSqlIdentifier(candidate.normalized, name));
  if (trigger !== undefined) return `trigger ${trigger.name} names it`;
  const view = model.views.find((candidate) => mentionsSqlIdentifier(candidate.normalized, name));
  if (view !== undefined) return `view ${view.name} names it`;
  return null;
}

function namedChanges<T extends { name: string; normalized: string }>(baseline: readonly T[], desired: readonly T[]): NamedChanges {
  const before = new Map(baseline.map((item) => [sqlIdentifierKey(item.name), item]));
  const after = new Map(desired.map((item) => [sqlIdentifierKey(item.name), item]));
  const key = (item: T) => sqlIdentifierKey(item.name);
  return {
    created: desired.filter((item) => !before.has(key(item))).map((item) => item.name),
    dropped: baseline.filter((item) => !after.has(key(item))).map((item) => item.name),
    changed: desired.filter((item) => before.has(key(item)) && before.get(key(item))?.normalized !== item.normalized).map((item) => item.name),
  };
}

const REHEARSE = "rehearse it on `standby` first";

function unnamedConstraint(clause: string): SqlToken[] {
  const tokens = spokenSqlTokens(clause);
  // A quoted name may hold spaces, so it is passed over as a token.
  return isSqlWord(tokens[0], "CONSTRAINT") ? tokens.slice(2) : tokens;
}

function checksOf(definition: string): string[] {
  const tokens = spokenSqlTokens(definition);
  return tokens.flatMap((token, i) => {
    if (!isSqlWord(token, "CHECK") || !isSqlPunct(tokens[i + 1], "(")) return [];
    return [definition.slice(token.start, tokens[closingSqlParen(tokens, i + 1)]?.end)];
  });
}

function generatedAs(column: SchemaColumn): string | null {
  if (column.hidden === 0) return null;
  const tokens = spokenSqlTokens(column.definition);
  const at = tokens.findIndex((token, i) => isSqlWord(token, "AS") && isSqlPunct(tokens[i + 1], "("));
  return column.definition.slice(tokens[at]?.start, tokens[closingSqlParen(tokens, at + 1)]?.end);
}

function namesIn(sql: string): string[] {
  return spokenSqlTokens(sql)
    .filter(isSqlName)
    .map((token) => sqlIdentifierKey(bareSqlName(token)));
}

interface Recollation {
  readonly column: string;
  readonly from: string;
  readonly to: string;
}

function recollatedColumns(baseline: SchemaTable, desired: SchemaTable): ReadonlyMap<string, Recollation> {
  const before = new Map(baseline.columns.map((column) => [sqlIdentifierKey(column.name), collationOf(column)]));
  return new Map(
    desired.columns.flatMap((column): [string, Recollation][] => {
      const key = sqlIdentifierKey(column.name);
      const [from, to] = [before.get(key), collationOf(column)];
      return from === undefined || from === to ? [] : [[key, { column: column.name, from, to }]];
    }),
  );
}

const COMPARISON_WORDS = ["IS", "IN", "BETWEEN", "CASE", "NULLIF", "MIN", "MAX"];
const PATTERN_WORDS = ["LIKE", "GLOB", "REGEXP", "MATCH"];
// A word before a parenthesis that is no function, or one whose arguments SQLite compares by their collation.
const COLLATING_CALLS = [
  ...COMPARISON_WORDS,
  ...PATTERN_WORDS,
  "CHECK",
  "AS",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "WHEN",
  "THEN",
  "ELSE",
  "FROM",
  "ESCAPE",
];

const isOneOf = (token: SqlToken | undefined, words: readonly string[]): boolean => words.some((word) => isSqlWord(token, word));

function isFunctionArgument(tokens: readonly SqlToken[], i: number): boolean {
  if (!["(", ","].some((mark) => isSqlPunct(tokens[i - 1], mark)) || ![")", ","].some((mark) => isSqlPunct(tokens[i + 1], mark))) return false;
  let open = i - 1;
  while (open >= 0 && !(isSqlPunct(tokens[open], "(") && closingSqlParen(tokens, open) > i)) open -= 1;
  const call = tokens[open - 1];
  return isSqlName(call) && !isOneOf(call, COLLATING_CALLS);
}

function namesCompared(tokens: readonly SqlToken[]): string[] {
  const compares = tokens.some((token) => (token.kind === "punct" && /[<>=]/.test(token.text)) || isOneOf(token, COMPARISON_WORDS));
  if (!compares) return [];
  return tokens.flatMap((token, i) => {
    if (!isSqlName(token) || isFunctionArgument(tokens, i)) return [];
    // A null test, a pattern match, a `||` and a `COLLATE` of its own each leave the column's collation out.
    const next = isSqlWord(tokens[i + 1], "NOT") || isSqlWord(tokens[i + 1], "IS") ? i + 2 : i + 1;
    const nullTest =
      isOneOf(tokens[next], ["NULL", "ISNULL", "NOTNULL"]) || (isSqlWord(tokens[next], "NOT") && isSqlWord(tokens[next + 1], "NULL"));
    const joined = [tokens[i - 1], tokens[i + 1]].some((mark) => isSqlPunct(mark, "||"));
    if (nullTest || joined || isOneOf(tokens[next], [...PATTERN_WORDS, "COLLATE"])) return [];
    return [sqlIdentifierKey(bareSqlName(token))];
  });
}

function recomputedColumns(baseline: SchemaTable, desired: SchemaTable): ReadonlySet<string> {
  const before = new Map(baseline.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const recollated = recollatedColumns(baseline, desired);
  const recomputed = new Set<string>();
  // A generated column may read one declared after it, so the walk repeats until it adds none.
  for (let size = -1; size !== recomputed.size;) {
    size = recomputed.size;
    for (const column of desired.columns) {
      const key = sqlIdentifierKey(column.name);
      const [was, reads] = [before.get(key), generatedAs(column)];
      if (reads === null) continue;
      const kept = was !== undefined && generatedAs(was) === reads && storedAffinity(baseline, was) === storedAffinity(desired, column);
      const compared = namesCompared(spokenSqlTokens(reads));
      if (!kept || namesIn(reads).some((name) => recomputed.has(name)) || compared.some((name) => recollated.has(name))) recomputed.add(key);
    }
  }
  return recomputed;
}

const MAKES_BLOB = /\b(?:\w*BLOB|UNHEX|JSONB\w*)\b|\bX ?'/i;

function typeHeld(baseline: SchemaTable, desired: SchemaTable, column: SchemaColumn): string[] {
  const type = columnTypeKey(column.type);
  if (!baseline.strict || !desired.strict || type === "ANY") return [];
  const reads = generatedAs(column) ?? "";
  const names = namesIn(reads);
  const readsBlob = desired.columns.some((other) => names.includes(sqlIdentifierKey(other.name)) && storedAffinity(desired, other) === "BLOB");
  // A TEXT column takes every value but a blob.
  return type === "TEXT" && !readsBlob && !MAKES_BLOB.test(reads) ? [] : [`STRICT ${type}`];
}

function computedSteps(
  baseline: SchemaTable,
  desired: SchemaTable,
  was: SchemaColumn | undefined,
  column: SchemaColumn,
  recomputed: ReadonlySet<string>,
): DataDependentStep[] {
  if (column.hidden === 0) return [];
  const kept = recomputed.has(sqlIdentifierKey(column.name)) ? undefined : was;
  const had = kept === undefined ? [] : checksOf(kept.definition);
  const refused = [
    // A value kept from an ANY column was held to no type.
    ...(kept === undefined || columnTypeKey(kept.type) === "ANY" ? typeHeld(baseline, desired, column) : []),
    ...(column.notnull && kept?.notnull !== true ? ["NOT NULL"] : []),
    ...checksOf(column.definition).filter((check) => !had.includes(check)),
  ];
  return refused.map((constraint) => ({ kind: "computed", table: desired.name, column: column.name, constraint }));
}

function heldChecks(baseline: SchemaTable, desired: SchemaTable, recomputed: ReadonlySet<string>): string[] {
  const before = new Map(baseline.columns.map((column) => [sqlIdentifierKey(column.name), checksOf(column.definition)]));
  return [
    ...desired.columns
      .filter((column) => !recomputed.has(sqlIdentifierKey(column.name)))
      .flatMap((column) => checksOf(column.definition).filter((check) => before.get(sqlIdentifierKey(column.name))?.includes(check) === true)),
    ...desired.constraints.filter((clause) => baseline.constraints.includes(clause)).flatMap(checksOf),
  ];
}

/** A declared column type with case and runs of whitespace folded. @internal */
export const columnTypeKey = (type: string): string => type.toUpperCase().replace(/\s+/g, " ").trim();

/** The affinity `table` stores `column` under: STRICT keeps an `ANY` value as given, where another table reads the word as NUMERIC. @internal */
export function storedAffinity(table: SchemaTable, column: SchemaColumn): SqlAffinity {
  return table.strict && columnTypeKey(column.type) === "ANY" ? "BLOB" : sqlColumnAffinity(column.type);
}

function dataDependentSteps(baseline: SchemaTable, desired: SchemaTable, common: readonly string[]): DataDependentStep[] {
  const before = new Map(baseline.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const after = new Map(desired.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const table = desired.name;
  const steps: DataDependentStep[] = [];
  for (const key of common) {
    const b = before.get(key);
    const a = after.get(key);
    if (b === undefined || a === undefined || a.hidden !== 0) continue;
    if (!b.notnull && a.notnull) steps.push({ kind: "not-null", table, column: a.name, defaulted: a.defaultExpr !== null });
    const had = checksOf(b.definition);
    for (const check of checksOf(a.definition)) {
      if (!had.includes(check)) steps.push({ kind: "column-check", table, column: a.name, check });
    }
    if (desired.strict && columnTypeKey(b.type) !== columnTypeKey(a.type))
      steps.push({ kind: "strict-type", table, column: a.name, from: b.type, to: a.type });
    const [from, to] = [storedAffinity(baseline, b), storedAffinity(desired, a)];
    if (!desired.strict && from !== to) steps.push({ kind: "affinity", table, column: a.name, from, to });
  }
  for (const check of desired.constraints.filter((c) => isSqlWord(unnamedConstraint(c)[0], "CHECK") && !baseline.constraints.includes(c))) {
    steps.push({ kind: "table-check", table, column: null, check });
  }
  if (!baseline.strict && desired.strict) steps.push({ kind: "becomes-strict", table, column: null });
  return steps;
}

function collationOf(column: SchemaColumn): string {
  const top = sqlTokensAtDepthZero(spokenSqlTokens(column.definitionSource));
  const named = top[top.findIndex((token) => isSqlWord(token, "COLLATE")) + 1];
  return top.some((token) => isSqlWord(token, "COLLATE")) && named !== undefined ? bareSqlName(named).toUpperCase() : "BINARY";
}

interface KeyTerm {
  readonly column: string | null;
  readonly collated: boolean;
}

function keyTerm(term: readonly SqlToken[]): KeyTerm {
  let [inner, collated] = [term, false];
  // SQLite reads a column through its parentheses, and each may hold a `COLLATE` or a direction of its own.
  for (let size = -1; size !== inner.length;) {
    size = inner.length;
    inner = unwrapSqlParens(inner);
    if (isOneOf(inner.at(-1), ["ASC", "DESC"])) inner = inner.slice(0, -1);
    if (!isSqlWord(inner.at(-2), "COLLATE")) continue;
    [inner, collated] = [inner.slice(0, -2), true];
  }
  const [name, ...rest] = inner;
  // SQLite takes a string for a column's name here, so `UNIQUE ('a')` is a key over `a`.
  const named = rest.length === 0 && (name?.kind === "string" || isSqlName(name));
  return { column: named ? sqlIdentifierKey(bareSqlName(name)) : null, collated };
}

interface KeyCollation {
  readonly keyed: readonly string[];
  readonly terms: readonly string[];
  readonly expressions: readonly string[];
}

function keyCollation(tokens: readonly SqlToken[]): KeyCollation {
  const open = tokens.findIndex((token) => isSqlPunct(token, "("));
  const close = closingSqlParen(tokens, open);
  const terms = splitSqlAtDepthZero(tokens.slice(open + 1, close), ",");
  const read = terms.map(keyTerm);
  return {
    keyed: read.flatMap(({ column }) => (column === null ? [] : [column])),
    terms: read.flatMap(({ column, collated }) => (column === null || collated ? [] : [column])),
    expressions: [...terms.flatMap(namesCompared), ...namesCompared(tokens.slice(close + 1))],
  };
}

interface UniqueKey {
  readonly columns: readonly string[] | null;
  readonly reads: readonly string[];
  readonly collated: KeyCollation;
  readonly identity: string;
  readonly constraint: string;
}

function constraintKey(clause: string): UniqueKey[] {
  const tokens = spokenSqlTokens(clause);
  const at = tokens.findIndex((token, i) => isSqlWord(token, "UNIQUE") || isSqlPrimaryKeyAt(tokens, i));
  const open = isSqlWord(tokens[at], "UNIQUE") ? at + 1 : at + 2;
  if (at === -1 || !isSqlPunct(tokens[open], "(")) return [];
  const terms = splitSqlAtDepthZero(tokens.slice(open + 1, closingSqlParen(tokens, open)), ",").map(keyTerm);
  const names = terms.flatMap(({ column }) => (column === null ? [] : [column]));
  const collated = terms.some((term) => term.collated);
  // Null where the key says more than its columns, each compared under its own collation.
  return [{ columns: collated ? null : names, reads: names, collated: keyCollation(tokens.slice(at)), identity: clause, constraint: clause }];
}

function indexKey(index: SchemaIndex): UniqueKey {
  const plain = !index.partial && index.columns.every((name) => name !== "") && !/\bCOLLATE\b/.test(index.normalized);
  const reads = namesIn(index.normalized.slice(index.normalized.indexOf("(")));
  const collated = keyCollation(spokenSqlTokens(index.normalized));
  return {
    columns: plain ? index.columns.map(sqlIdentifierKey) : null,
    reads,
    collated,
    identity: index.normalized,
    constraint: `UNIQUE INDEX ${index.name}`,
  };
}

function uniqueKeys(table: SchemaTable, model: SchemaModel): UniqueKey[] {
  const spelled = new Map(table.columns.map((column) => [sqlIdentifierKey(column.name), column.name]));
  const plain = (kind: string, columns: readonly string[]): UniqueKey => ({
    columns,
    reads: columns,
    collated: { keyed: columns, terms: columns, expressions: [] },
    identity: JSON.stringify([kind, ...columns]),
    constraint: `${kind} (${columns.map((key) => spelled.get(key) ?? key).join(", ")})`,
  });
  const isPrimary = (clause: string) => isSqlPrimaryKeyAt(unnamedConstraint(clause), 0);
  const inConstraints = (kind: string, clauses: readonly string[]) =>
    clauses.flatMap(constraintKey).map((key) => (key.columns === null ? key : plain(kind, key.columns)));
  // A table's own clause may give a term a collation, which `pk` does not say and a rowid alias, always an integer, ignores.
  const stated = rowidAlias(table) !== undefined ? [] : inConstraints("PRIMARY KEY", table.constraints.filter(isPrimary));
  const primary = [...table.columns]
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => sqlIdentifierKey(column.name));
  const declared = table.columns.flatMap((column) => {
    const top = sqlTokensAtDepthZero(spokenSqlTokens(column.definitionSource).slice(1));
    return top.some((token) => isSqlWord(token, "UNIQUE")) ? [[sqlIdentifierKey(column.name)]] : [];
  });
  return [
    ...(stated.length > 0 || primary.length === 0 ? stated : [plain("PRIMARY KEY", primary)]),
    ...declared.map((columns) => plain("UNIQUE", columns)),
    ...inConstraints(
      "UNIQUE",
      table.constraints.filter((clause) => !isPrimary(clause)),
    ),
    ...model.indexes.filter((index) => index.unique && sqlIdentifierEquals(index.table, table.name)).map(indexKey),
  ];
}

function keyColumns(model: SchemaModel, fk: SchemaForeignKey): string[] {
  const parent = model.tables.find((table) => sqlIdentifierEquals(table.name, fk.table));
  const primary = (parent?.columns ?? []).filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk);
  return fk.to.map((name, i) => name ?? primary[i]?.name ?? "");
}

function referenceKey(model: SchemaModel, fk: SchemaForeignKey): string {
  return JSON.stringify([fk.table, ...fk.from, ...keyColumns(model, fk)].map(sqlIdentifierKey));
}

function rowidAlias(table: SchemaTable): string | undefined {
  const alias = table.columns.find((column) => isRowidAlias(table, column));
  return alias === undefined ? undefined : sqlIdentifierKey(alias.name);
}

function coversKey(old: UniqueKey, key: UniqueKey): boolean {
  if (key.columns === null) return old.identity === key.identity;
  return old.columns?.every((column) => key.columns?.includes(column)) === true;
}

function keyDependentSteps(baseline: SchemaTable, desired: SchemaTable, from: SchemaModel, to: SchemaModel): DataDependentStep[] {
  const table = desired.name;
  const before = new Map(baseline.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const after = new Map(desired.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const steps: DataDependentStep[] = [];
  // A key over a column every existing row will hold NULL in is satisfied, and SQLite fills an added rowid alias with a fresh key.
  const addedUnfilled = (key: string) => {
    const column = after.get(key);
    if (column === undefined || before.has(key) || column.hidden !== 0) return false;
    return isRowidAlias(desired, column) || !sqlColumnHasNonNullDefault(spokenSqlTokens(column.definitionSource));
  };
  const recomputed = recomputedColumns(baseline, desired);
  const recollated = recollatedColumns(baseline, desired);
  for (const [key, column] of after) steps.push(...computedSteps(baseline, desired, before.get(key), column, recomputed));
  for (const check of heldChecks(baseline, desired, recomputed)) {
    const names = namesIn(check);
    const column = after.get(names.find((name) => recomputed.has(name)) ?? "");
    const changed = recollated.get(namesCompared(spokenSqlTokens(check)).find((name) => recollated.has(name)) ?? "");
    if (column !== undefined) steps.push({ kind: "computed", table, column: column.name, constraint: check });
    else if (changed !== undefined) steps.push({ kind: "check-collation", table, ...changed, check });
  }

  const anewIn = (reads: readonly string[]): string | undefined => {
    const column = after.get(reads.find((name) => recomputed.has(name)) ?? "");
    return column === undefined ? undefined : `${table}.${column.name}`;
  };
  const had = uniqueKeys(baseline, from);
  const keys = uniqueKeys(desired, to);
  // A rowid alias holds a different integer in each row, which no collation makes equal.
  const aliases = [rowidAlias(baseline), rowidAlias(desired)];
  for (const key of keys) {
    // A key that held says nothing of the values a column computes anew.
    const held = had.some((old) => coversKey(old, key) && anewIn(old.reads) === undefined);
    const distinct = key.collated.keyed.some((column) => column === aliases[0] && !recomputed.has(column));
    if (held || distinct || key.columns?.some(addedUnfilled) === true) continue;
    const stood = had.some((old) => old.identity === key.identity);
    steps.push({ kind: "unique", table, column: null, constraint: key.constraint, ...(stood ? { anew: anewIn(key.reads) } : {}) });
  }

  const became = aliases[1] === aliases[0] ? undefined : after.get(aliases[1] ?? "");
  const formerly = before.get(aliases[1] ?? "");
  // Only STRICT keeps text and fractions out of a column that is no alias, and only NOT NULL keeps out NULL.
  const integers = formerly?.notnull === true && baseline.strict && ["INT", "INTEGER"].includes(columnTypeKey(formerly.type));
  if (became !== undefined && formerly !== undefined && !integers) steps.push({ kind: "becomes-rowid", table, column: became.name });

  const stoodIn = (was: SchemaTable, fk: SchemaForeignKey) => was.foreignKeys.some((old) => referenceKey(from, old) === referenceKey(to, fk));
  for (const fk of desired.foreignKeys) {
    const columns = fk.from.map(sqlIdentifierKey);
    const anew = anewIn(columns);
    const stood = stoodIn(baseline, fk);
    if ((stood && anew === undefined) || columns.some(addedUnfilled)) continue;
    steps.push({ kind: "foreign-key", table, column: null, from: fk.from, parent: fk.table, to: keyColumns(to, fk), ...(stood ? { anew } : {}) });
  }

  for (const child of to.tables) {
    const was = from.tables.find((candidate) => sqlIdentifierEquals(candidate.name, child.name));
    if (was === undefined) continue;
    const childAnew = recomputedColumns(was, child);
    for (const fk of child.foreignKeys.filter((candidate) => sqlIdentifierEquals(candidate.table, table))) {
      const key = keyColumns(to, fk);
      const anew = anewIn(key.map(sqlIdentifierKey));
      // A reference that is new, or whose own columns are computed anew, is named with the child's own steps.
      if (anew === undefined || !stoodIn(was, fk) || fk.from.some((name) => childAnew.has(sqlIdentifierKey(name)))) continue;
      steps.push({ kind: "foreign-key", table: child.name, column: null, from: fk.from, parent: fk.table, to: key, anew });
    }
  }

  const parentKey = new Set(
    to.tables.flatMap((child) =>
      child.foreignKeys.filter((fk) => sqlIdentifierEquals(fk.table, table)).flatMap((fk) => keyColumns(to, fk).map(sqlIdentifierKey)),
    ),
  );
  for (const [key, changed] of recollated) {
    // BINARY tells apart every value another collation does, so only a reference or an index's own expression can turn on it.
    const compared =
      !aliases.includes(key) && (changed.to !== "BINARY" || parentKey.has(key)) && keys.some(({ collated }) => collated.terms.includes(key));
    if (compared || keys.some(({ collated }) => collated.expressions.includes(key))) steps.push({ kind: "key-collation", table, ...changed });
  }

  for (const [key, column] of after) {
    if (before.has(key) || column.hidden !== 0) continue;
    for (const check of checksOf(column.definition)) {
      if (namesIn(check).some((name) => name !== key && after.has(name))) steps.push({ kind: "added-check", table, column: column.name, check });
    }
  }
  return steps;
}

/** One row-dependent step as the advisory line compose prints for it. @internal */
export function formatDataDependentStep(step: DataDependentStep): string {
  switch (step.kind) {
    case "not-null": {
      const filled = step.defaulted ? " (the DEFAULT does not fill it in)" : "";
      return `${step.table}.${step.column} becomes NOT NULL — the rebuild copies existing rows as they are, so one holding NULL fails it${filled}; ${REHEARSE}`;
    }
    case "column-check":
      return `${step.table}.${step.column} gains ${step.check} — every existing value must already satisfy it; ${REHEARSE}`;
    case "strict-type":
      return `${step.table}.${step.column} changes type from ${step.from} to ${step.to} on a STRICT table — the rebuild converts each existing value that converts, so \`'007'\` under INTEGER becomes \`7\`, and fails on one that does not; ${REHEARSE}`;
    case "affinity":
      return `${step.table}.${step.column} changes affinity from ${step.from} to ${step.to} — the rebuild converts each existing value that affinity can take, so \`'007'\` under INTEGER becomes \`7\`; ${REHEARSE}`;
    case "table-check":
      return `${step.table} gains ${step.check} — every existing row must already satisfy it; ${REHEARSE}`;
    case "becomes-strict":
      return `${step.table} becomes STRICT — the rebuild converts each existing value its column's declared type can take, and fails on one it cannot; ${REHEARSE}`;
    case "becomes-rowid":
      return `${step.table}.${step.column} becomes INTEGER PRIMARY KEY, which holds integers alone — an existing value that is not one fails the copy, and a NULL takes a number another row may hold; ${REHEARSE}`;
    case "unique":
      return step.anew === undefined
        ? `${step.table} gains ${step.constraint} — two existing rows that hold the same key fail it; ${REHEARSE}`
        : `${step.table} keeps ${step.constraint}, and ${step.anew} under it is computed anew — two existing rows that come to hold the same key fail it; ${REHEARSE}`;
    case "foreign-key":
      return step.anew === undefined
        ? `${step.table} (${step.from.join(", ")}) now references ${step.parent} (${step.to.join(", ")}) — an existing value with no row there fails it; ${REHEARSE}`
        : `${step.table} (${step.from.join(", ")}) still references ${step.parent} (${step.to.join(", ")}), and ${step.anew} is computed anew — an existing value left with no row there fails it; ${REHEARSE}`;
    case "key-collation":
      return `${step.table}.${step.column} changes collation from ${step.from} to ${step.to} under a key — existing values that satisfied the key may not under ${step.to}; ${REHEARSE}`;
    case "check-collation":
      return `${step.table}.${step.column} changes collation from ${step.from} to ${step.to} under ${step.check} — an existing value that satisfied it may not under ${step.to}; ${REHEARSE}`;
    case "added-check":
      return `${step.table}.${step.column} is added with ${step.check} — every existing row must already satisfy it; ${REHEARSE}`;
    case "computed":
      return `${step.table}.${step.column} is generated under ${step.constraint} — the value it computes for every existing row must satisfy it; ${REHEARSE}`;
  }
}

/** Whether `column` is the table's rowid alias, which SQLite never holds NULL in; `INTEGER PRIMARY KEY DESC` is not one. @internal */
export function isRowidAlias(table: SchemaTable, column: SchemaColumn): boolean {
  const clause = table.constraints.map(unnamedConstraint).find((tokens) => isSqlPrimaryKeyAt(tokens, 0)) ?? [];
  // The terms are counted, since `PRIMARY KEY (id, id)` is no alias and SQLite reports one column for it.
  const sole = column.pk === 1 && splitSqlAtDepthZero(clause.slice(3, closingSqlParen(clause, 2)), ",").length === 1;
  return sole && !table.withoutRowid && columnTypeKey(column.type) === "INTEGER" && !/\bPRIMARY KEY\s+DESC\b/.test(keywordsOf(column));
}

function compareTable(
  baseline: SchemaTable,
  desired: SchemaTable,
  baselineModel: SchemaModel,
  refusals: string[],
  dataDependent: DataDependentStep[],
): TableChange | null {
  const before = new Map(baseline.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const after = new Map(desired.columns.map((column) => [sqlIdentifierKey(column.name), column]));
  const added = desired.columns.filter((column) => !before.has(sqlIdentifierKey(column.name)));
  const removed = baseline.columns.filter((column) => !after.has(sqlIdentifierKey(column.name))).map((column) => column.name);
  const madeGenerated = baseline.columns
    .filter((column) => column.hidden === 0 && (after.get(sqlIdentifierKey(column.name))?.hidden ?? 0) !== 0)
    .map((column) => column.name);
  const dropped = [...removed, ...madeGenerated];
  const common = baseline.columns.filter((column) => after.has(sqlIdentifierKey(column.name))).map((column) => sqlIdentifierKey(column.name));
  const commonAfter = desired.columns.filter((column) => before.has(sqlIdentifierKey(column.name))).map((column) => sqlIdentifierKey(column.name));

  const reasons: RebuildReason[] = [];
  if (common.some((key) => before.get(key)?.definition !== after.get(key)?.definition)) reasons.push("column-changed");
  const lastCommon =
    commonAfter.length === 0 ? -1 : desired.columns.findIndex((column) => sqlIdentifierKey(column.name) === commonAfter[commonAfter.length - 1]);
  if (common.join("\0") !== commonAfter.join("\0") || added.some((column) => desired.columns.indexOf(column) < lastCommon))
    reasons.push("reordered");
  if (baseline.constraints.join("\0") !== desired.constraints.join("\0")) reasons.push("constraints-changed");
  if (baseline.strict !== desired.strict || baseline.withoutRowid !== desired.withoutRowid) reasons.push("options-changed");
  if (added.some((column) => refuseAddColumn(column) !== null)) reasons.push("add-column-unsupported");
  if (removed.some((name) => refuseDropColumn(baseline, name, baselineModel) !== null)) reasons.push("drop-column-unsupported");

  for (const column of added) {
    // SQLite fills a NULL rowid alias with a fresh rowid, so a rebuild's copy gives each existing row a key.
    if (column.hidden === 0 && !isRowidAlias(desired, column) && refusesNullUndefaulted(column)) {
      refusals.push(
        `${desired.name}.${column.name} refuses NULL with no non-NULL DEFAULT on a table that already exists — add it nullable or with a constant DEFAULT, fill it with a seed, then make it refuse NULL in a later compose`,
      );
    }
  }

  if (reasons.length === 0 && added.length === 0 && dropped.length === 0) return null;
  if (reasons.length === 0) return { kind: "alter", name: desired.name, added, dropped };
  dataDependent.push(...dataDependentSteps(baseline, desired, common));
  return { kind: "rebuild", name: desired.name, reasons, dropped };
}

/** Everything that separates the baseline from the desired model, table by table and object by object. @internal */
export function diffSchemaModels(baseline: SchemaModel, desired: SchemaModel): SchemaDiff {
  const before = new Map(baseline.tables.map((table) => [sqlIdentifierKey(table.name), table]));
  const after = new Map(desired.tables.map((table) => [sqlIdentifierKey(table.name), table]));
  const tables: TableChange[] = [];
  const refusals: string[] = [];
  const destructive: string[] = [];
  const dataDependent: DataDependentStep[] = [];

  for (const table of desired.tables) {
    const was = before.get(sqlIdentifierKey(table.name));
    if (was === undefined) {
      tables.push({ kind: "create", name: table.name });
      continue;
    }
    const change = compareTable(was, table, baseline, refusals, dataDependent);
    dataDependent.push(...keyDependentSteps(was, table, baseline, desired));
    if (change === null) continue;
    tables.push(change);
    if ((change.kind === "alter" || change.kind === "rebuild") && change.dropped.length > 0) {
      destructive.push(`${table.name}: drops column${change.dropped.length === 1 ? "" : "s"} ${change.dropped.join(", ")}`);
    }
  }
  const dropDependents = new Map<string, string>();
  for (const table of baseline.tables) {
    const key = sqlIdentifierKey(table.name);
    if (after.has(key)) continue;
    tables.push({ kind: "drop", name: table.name });
    const children = baseline.tables.filter(
      (child) =>
        sqlIdentifierKey(child.name) !== key &&
        after.has(sqlIdentifierKey(child.name)) &&
        child.foreignKeys.some((fk) => sqlIdentifierKey(fk.table) === key),
    );
    const dangling = children.filter((child) =>
      after.get(sqlIdentifierKey(child.name))?.foreignKeys.some((fk) => sqlIdentifierKey(fk.table) === key),
    );
    for (const child of dangling) refusals.push(`${child.name} references ${table.name}, which is dropped — remove the REFERENCES first`);
    for (const child of children) dropDependents.set(sqlIdentifierKey(child.name), child.name);
    const names = children.map((child) => child.name);
    const rebuilt =
      names.length === 0 ? "" : `; ${names.join(", ")} ${names.length === 1 ? "references it and is" : "reference it and are"} rebuilt first`;
    destructive.push(`${table.name}: drops the table${rebuilt}`);
  }

  return {
    tables,
    indexes: namedChanges(baseline.indexes, desired.indexes),
    triggers: namedChanges(baseline.triggers, desired.triggers),
    views: namedChanges(baseline.views, desired.views),
    destructive,
    refusals,
    dataDependent,
    dropDependents: [...dropDependents.values()],
  };
}

/** True when the diff would emit nothing. @internal */
export function schemaDiffIsEmpty(diff: SchemaDiff): boolean {
  const named = (changes: NamedChanges) => changes.created.length + changes.dropped.length + changes.changed.length;
  return diff.tables.length === 0 && named(diff.indexes) + named(diff.triggers) + named(diff.views) === 0;
}

/** Every object the diff drops outright, by name: tables, indexes, triggers and views, never a column. @internal */
export function droppedObjectNames(diff: SchemaDiff): string[] {
  return [
    ...diff.tables.filter((change) => change.kind === "drop").map((change) => change.name),
    ...diff.indexes.dropped,
    ...diff.triggers.dropped,
    ...diff.views.dropped,
  ];
}

/** Twelve hex characters naming one whole plan, why it drops what it drops, and the approval lines it writes, renames included. @internal */
export function destructivePlanDigest(diff: SchemaDiff, causes: readonly string[], approvals: readonly string[]): string {
  return sha256([...describeSchemaDiff(diff), ...causes, ...approvals].join("\n")).slice(0, 12);
}

/** The diff as the lines a plan prints, one per change. @internal */
export function describeSchemaDiff(diff: SchemaDiff): string[] {
  const lines: string[] = [];
  for (const change of diff.tables) {
    if (change.kind === "create") lines.push(`create table ${change.name}`);
    else if (change.kind === "drop") lines.push(`drop table ${change.name}`);
    else if (change.kind === "alter") {
      for (const column of change.added) lines.push(`add column ${change.name}.${column.name}`);
      for (const name of change.dropped) lines.push(`drop column ${change.name}.${name}`);
    } else lines.push(`rebuild table ${change.name} (${change.reasons.join(", ")})`);
  }
  const named = (type: string, changes: NamedChanges) => {
    for (const name of changes.created) lines.push(`create ${type} ${name}`);
    for (const name of changes.changed) lines.push(`replace ${type} ${name}`);
    for (const name of changes.dropped) lines.push(`drop ${type} ${name}`);
  };
  named("index", diff.indexes);
  named("trigger", diff.triggers);
  named("view", diff.views);
  return lines;
}
