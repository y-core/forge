import { D1_LIMITS } from "../../../storage/db/limits";
import { sqlStatementSpans } from "../backup/split";
import { sha256 } from "../digest";
import { parseMigrationHeader } from "../schema/header";
import {
  bareSqlName,
  maskSqlProse,
  readQualifiedObjectName,
  splitCreateTableBody,
  sqlIdentifierKey,
  unquoteSqlIdentifier,
} from "../schema/normalize";
import {
  isSqlName,
  isSqlPrimaryKeyAt,
  isSqlWord,
  sqlCheckNullRefusals,
  sqlColumnHasNonNullDefault,
  sqlColumnNullRefusals,
  sqlColumnRefusesOwnNull,
  splitSqlAtDepthZero,
  spokenSqlTokens,
} from "../schema/nullability";
import type { CreateTableParts, SqlToken } from "../schema/types";
import { sqlLineAt } from "../sql";
import type { LintFinding, LintRule, Migration, SqlStatement } from "../types";

const CREATE_TRIGGER = /^\s*CREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i;

/** Splits SQL into statements at each `;`, a trigger's `BEGIN … END` body kept whole, each beside its text with comments, literals and quoted names masked. @internal */
export function splitSqlStatements(sql: string): SqlStatement[] {
  return sqlStatementSpans(sql).flatMap(({ start, end, terminated }) => {
    const raw = sql.slice(start, end);
    const masked = maskSqlProse(raw, { identifiers: true });
    return terminated || masked.trim() !== "" ? [{ raw, masked, offset: start }] : [];
  });
}

const ALTER_TABLE = /\bALTER\s+TABLE\b/i;
const ADD_COLUMN = /\bADD\s+(COLUMN\s+)?/i;

interface LintContext {
  statement: SqlStatement;
  before: readonly SqlStatement[];
  file: string;
  central: boolean;
  superseded: ReadonlySet<string>;
}

const NOTHING_SUPERSEDED: ReadonlySet<string> = new Set();

interface Check {
  rule: LintRule;
  message: string;
  find: (context: LintContext) => number;
}

interface CheckHit {
  at: number;
  message: string;
}

interface DetailedCheck {
  rule: LintRule;
  findEach: (context: LintContext) => readonly CheckHit[];
}

function checkHits(check: Check | DetailedCheck, context: LintContext): readonly CheckHit[] {
  if ("findEach" in check) return check.findEach(context);
  const at = check.find(context);
  return at === -1 ? [] : [{ at, message: check.message }];
}

function hasTopLevelWhere(masked: string, from: number): boolean {
  const pattern = /[()]|\bWHERE\b/gi;
  pattern.lastIndex = from;
  let depth = 0;
  for (let match = pattern.exec(masked); match !== null; match = pattern.exec(masked)) {
    if (match[0] === "(") depth += 1;
    else if (match[0] === ")") depth -= 1;
    else if (depth === 0) return true;
  }
  return false;
}

function unboundedAt(masked: string, verb: RegExp): number {
  if (CREATE_TRIGGER.test(masked)) return -1;
  const at = masked.search(verb);
  if (at === -1) return -1;
  return hasTopLevelWhere(masked, at) ? -1 : at;
}

function statementVerbAt(masked: string): number {
  const leading = /^\s*([A-Za-z]+)/.exec(masked);
  if (leading?.[1] === undefined) return -1;
  const start = leading[0].length - leading[1].length;
  if (leading[1].toUpperCase() !== "WITH") return start;
  const pattern = /[()]|\b(?:SELECT|INSERT|REPLACE|UPDATE|DELETE)\b/gi;
  pattern.lastIndex = leading[0].length;
  let depth = 0;
  for (let match = pattern.exec(masked); match !== null; match = pattern.exec(masked)) {
    if (match[0] === "(") depth += 1;
    else if (match[0] === ")") depth -= 1;
    else if (depth === 0) return match.index;
  }
  return -1;
}

function unboundedUpdateAt(masked: string): number {
  const at = statementVerbAt(masked);
  if (at === -1 || !/^UPDATE\b/i.test(masked.slice(at))) return -1;
  return hasTopLevelWhere(masked, at) ? -1 : at;
}

function leadingKeywordAt(statement: string, pattern: RegExp): number {
  const match = pattern.exec(statement);
  if (match === null) return -1;
  return match.index + match[0].length - (match[1]?.length ?? 0);
}

function namedTable(raw: string, pattern: RegExp): string | null {
  const match = pattern.exec(raw);
  const token = match?.[1];
  if (token === undefined) return null;
  return sqlIdentifierKey(token.replace(/^["`[]|["`\]]$/g, ""));
}

function createdTables(statements: readonly SqlStatement[]): Set<string> {
  const names = new Set<string>();
  for (const statement of statements) {
    const name = namedTable(
      statement.raw,
      /\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)/i,
    );
    if (name !== null) names.add(name);
  }
  return names;
}

const DROP_TABLE = /^\s*DROP\s+TABLE\b/i;

function droppedTables(sql: string): Set<string> {
  const names = new Set<string>();
  for (const statement of splitSqlStatements(sql)) {
    if (!DROP_TABLE.test(statement.masked)) continue;
    const name = namedTable(statement.raw, /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)/i);
    if (name !== null) names.add(name);
  }
  return names;
}

const REBUILD_PREFIX = /^_forge_new_/;

const PRAGMA = /^\s*(PRAGMA)\s+/i;

const D1_PRAGMAS: ReadonlySet<string> = new Set([
  "table_list",
  "table_info",
  "table_xinfo",
  "index_list",
  "index_info",
  "index_xinfo",
  "quick_check",
  "foreign_key_check",
  "foreign_key_list",
  "case_sensitive_like",
  "ignore_check_constraints",
  "legacy_alter_table",
  "recursive_triggers",
  "reverse_unordered_selects",
  "optimize",
  "defer_foreign_keys",
]);

function pragmaName(masked: string): string | null {
  return /^\s*PRAGMA\s+(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)/i.exec(masked)?.[1]?.toLowerCase() ?? null;
}

const CREATE_TABLE = /^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE\b/i;

const AUTH_TABLE_PREFIX = "auth_";

interface AuthForeignKey {
  at: number;
  columns: readonly string[];
  parent: string;
  action: string | null;
}

interface BodyClause {
  kind: "column" | "constraint";
  tokens: readonly SqlToken[];
}

function onDeleteAction(tokens: readonly SqlToken[]): string | null {
  const on = tokens.findIndex((token, i) => isSqlWord(token, "ON") && isSqlWord(tokens[i + 1], "DELETE"));
  if (on === -1) return null;
  const verb = tokens[on + 2]?.text.toUpperCase() ?? "";
  return verb === "SET" || verb === "NO" ? `${verb} ${tokens[on + 3]?.text.toUpperCase() ?? ""}` : verb;
}

function authKeyAt(tokens: readonly SqlToken[], references: number, end: number, columns: readonly string[], at: number): AuthForeignKey[] {
  const named = readQualifiedObjectName(tokens, references + 1);
  if (named === null) return [];
  const parent = named.name.replace(REBUILD_PREFIX, "");
  if (!sqlIdentifierKey(parent).startsWith(AUTH_TABLE_PREFIX)) return [];
  return [{ at, columns, parent, action: onDeleteAction(tokens.slice(references + 1, end)) }];
}

function columnAuthKeys(tokens: readonly SqlToken[]): AuthForeignKey[] {
  const head = tokens[0];
  if (head === undefined) return [];
  const references = tokens.flatMap((token, i) => (isSqlWord(token, "REFERENCES") ? [i] : []));
  return references.flatMap((r, n) =>
    authKeyAt(tokens, r, references[n + 1] ?? tokens.length, [unquoteSqlIdentifier(head.text)], tokens[r]?.start ?? head.start),
  );
}

function listedColumns(tokens: readonly SqlToken[], open: number): string[] {
  const close = tokens.findIndex((token, i) => i > open && token.kind === "punct" && token.text === ")");
  return tokens
    .slice(open + 1, close === -1 ? tokens.length : close)
    .filter(isSqlName)
    .map(bareSqlName);
}

function tableAuthKeys(tokens: readonly SqlToken[]): AuthForeignKey[] {
  const foreign = tokens.findIndex((token, i) => isSqlWord(token, "FOREIGN") && isSqlWord(tokens[i + 1], "KEY"));
  if (foreign === -1) return [];
  const references = tokens.findIndex((token, i) => i > foreign && isSqlWord(token, "REFERENCES"));
  if (references === -1) return [];
  return authKeyAt(tokens, references, tokens.length, listedColumns(tokens, foreign + 2), tokens[foreign]?.start ?? 0);
}

function constraintRefusesNull(tokens: readonly SqlToken[]): string[] {
  const primary = tokens.findIndex((_, i) => isSqlPrimaryKeyAt(tokens, i));
  if (primary !== -1) return listedColumns(tokens, primary + 2);
  return sqlCheckNullRefusals(tokens);
}

function addedColumn(tokens: readonly SqlToken[]): SqlToken[] | null {
  const table = tokens.findIndex((token) => isSqlWord(token, "TABLE"));
  const add = tokens.findIndex((token, i) => i > table + 1 && isSqlWord(token, "ADD"));
  if (add === -1) return null;
  return splitSqlAtDepthZero(tokens.slice(isSqlWord(tokens[add + 1], "COLUMN") ? add + 2 : add + 1), ",")[0] ?? null;
}

function addColumnRefusingNullAt(raw: string): number {
  const column = addedColumn(spokenSqlTokens(raw));
  const head = column?.[0];
  if (column === null || head === undefined || sqlColumnHasNonNullDefault(column)) return -1;
  return sqlColumnRefusesOwnNull(column) ? head.start : -1;
}

function alteredOrCreatedTable(tokens: readonly SqlToken[]): string {
  const table = tokens.findIndex((token) => isSqlWord(token, "TABLE"));
  const exists = isSqlWord(tokens[table + 1], "IF") && isSqlWord(tokens[table + 2], "NOT") && isSqlWord(tokens[table + 3], "EXISTS");
  const name = readQualifiedObjectName(tokens, table + (exists ? 4 : 1))?.name ?? "";
  return name.replace(REBUILD_PREFIX, "");
}

function authKeyFault(key: AuthForeignKey, notNull: ReadonlySet<string>): string | null {
  if (key.action === "CASCADE") return null;
  if (key.action === null) return "no ON DELETE clause, which is NO ACTION";
  if (key.action !== "SET NULL") return `ON DELETE ${key.action}`;
  const held = key.columns.filter((column) => notNull.has(sqlIdentifierKey(column)));
  return held.length === 0 ? null : `ON DELETE SET NULL on ${held.join(", ")}, which cannot hold NULL`;
}

interface TableAuthKeys {
  table: string;
  keys: readonly AuthForeignKey[];
  notNull: ReadonlySet<string>;
}

function authKeyHits({ table, keys, notNull }: TableAuthKeys): CheckHit[] {
  return keys.flatMap((key) => {
    const fault = authKeyFault(key, notNull);
    if (fault === null) return [];
    const message =
      `${table} (${key.columns.join(", ")}) references ${key.parent} with ${fault}, so D1 refuses the delete of an ${key.parent} row ` +
      "that purgeAuthEphemera or an admin remove makes — declare ON DELETE CASCADE, or ON DELETE SET NULL on a nullable column";
    return [{ at: key.at, message }];
  });
}

function bodyClauses(raw: string, parts: CreateTableParts): BodyClause[] {
  let cursor = parts.open + 1;
  return parts.clauses.map((clause) => {
    const start = raw.indexOf(clause.raw, cursor);
    cursor = start + clause.raw.length;
    return { kind: clause.kind, tokens: spokenSqlTokens(clause.raw, start) };
  });
}

function createTableAuthKeys(raw: string): TableAuthKeys | null {
  let parts: CreateTableParts;
  try {
    parts = splitCreateTableBody(raw);
  } catch {
    return null;
  }
  const clauses = bodyClauses(raw, parts);
  const notNull = new Set(
    clauses
      .flatMap(({ kind, tokens }) => (kind === "constraint" ? constraintRefusesNull(tokens) : sqlColumnNullRefusals(tokens)))
      .map(sqlIdentifierKey),
  );
  const keys = clauses.flatMap(({ kind, tokens }) => (kind === "column" ? columnAuthKeys(tokens) : tableAuthKeys(tokens)));
  return { table: alteredOrCreatedTable(spokenSqlTokens(raw)), keys, notNull };
}

function addColumnAuthKeys(raw: string): TableAuthKeys | null {
  const tokens = spokenSqlTokens(raw);
  const column = addedColumn(tokens);
  if (column === null) return null;
  return {
    table: alteredOrCreatedTable(tokens),
    keys: columnAuthKeys(column),
    notNull: new Set(sqlColumnNullRefusals(column).map(sqlIdentifierKey)),
  };
}

function statementAuthKeys(statement: SqlStatement): TableAuthKeys | null {
  if (CREATE_TABLE.test(statement.masked)) return createTableAuthKeys(statement.raw);
  if (ALTER_TABLE.test(statement.masked) && ADD_COLUMN.test(statement.masked)) return addColumnAuthKeys(statement.raw);
  return null;
}

function centralAuthKeyHits({ table, keys }: TableAuthKeys): CheckHit[] {
  return keys.map((key) => ({
    at: key.at,
    message:
      `${table} (${key.columns.join(", ")}) references ${key.parent}, but the app composes @y-core/forge/auth/relying/schema.sql, so its ` +
      "accounts live in the auth host's database and no auth table here can hold the key — keep a plain user_id with no foreign key, " +
      "and remove the app's rows for each deleted user in syncAuthDeletions (AUTH_CENTRAL.md §7)",
  }));
}

const CHECKS: readonly (Check | DetailedCheck)[] = [
  {
    rule: "drop-no-if-exists",
    message: "DROP without IF EXISTS fails the whole migration when the object is already gone — write DROP … IF EXISTS",
    find: ({ statement, before }) => {
      const at = statement.masked.search(/\bDROP\s+(TABLE|INDEX|VIEW|TRIGGER)\b(?!\s+IF\s+EXISTS\b)/i);
      if (at === -1) return -1;
      // A rebuild drops the table it has just copied into `_forge_new_<name>`, and that table is known to be there.
      const dropped = namedTable(statement.raw, /\bDROP\s+TABLE\s+("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)/i);
      if (dropped !== null && [...createdTables(before)].some((name) => REBUILD_PREFIX.test(name) && name.replace(REBUILD_PREFIX, "") === dropped))
        return -1;
      return at;
    },
  },
  {
    rule: "unbounded-update",
    message: "UPDATE with no WHERE rewrites every row in the table",
    find: ({ statement }) => unboundedUpdateAt(statement.masked),
  },
  {
    rule: "unbounded-delete",
    message: "DELETE with no WHERE empties the table",
    find: ({ statement }) => unboundedAt(statement.masked, /\bDELETE\s+FROM\b/i),
  },
  {
    rule: "virtual-table",
    message: "CREATE VIRTUAL TABLE leaves the database unbackupable — D1's export throws on a virtual table",
    find: ({ statement }) => statement.masked.search(/\bCREATE\s+VIRTUAL\s+TABLE\b/i),
  },
  {
    rule: "autoincrement",
    message: "AUTOINCREMENT needs sqlite_sequence carried alongside the rows, which no backup artifact does — use INTEGER PRIMARY KEY",
    find: ({ statement }) => statement.masked.search(/\bAUTOINCREMENT\b/i),
  },
  {
    rule: "explicit-transaction",
    message: "forge applies each migration in its own transaction, and a nested BEGIN or COMMIT fails inside it",
    find: ({ statement }) => leadingKeywordAt(statement.masked, /^\s*(BEGIN|COMMIT|ROLLBACK|END)\b/i),
  },
  {
    rule: "attach-database",
    message: "D1 is one database — ATTACH and DETACH are not supported",
    find: ({ statement }) => leadingKeywordAt(statement.masked, /^\s*(ATTACH|DETACH)\b/i),
  },
  {
    rule: "add-column-not-null-no-default",
    message:
      "ADD COLUMN of a column that refuses NULL, with no non-NULL DEFAULT, fails on any table that already has rows — add it nullable or with a constant DEFAULT",
    find: ({ statement }) =>
      ALTER_TABLE.test(statement.masked) && ADD_COLUMN.test(statement.masked) ? addColumnRefusingNullAt(statement.raw) : -1,
  },
  {
    rule: "add-column-non-constant-default",
    message:
      "ADD COLUMN with a DEFAULT that is not a constant — CURRENT_TIME, CURRENT_DATE, CURRENT_TIMESTAMP or a parenthesized expression — is refused by SQLite",
    find: ({ statement }) => {
      const s = statement.masked;
      if (!ALTER_TABLE.test(s) || s.search(ADD_COLUMN) === -1) return -1;
      return s.search(/\bDEFAULT\s*(\(|CURRENT_(TIME|DATE|TIMESTAMP)\b)/i);
    },
  },
  {
    rule: "add-column-constrained",
    message: "ADD COLUMN with PRIMARY KEY or UNIQUE is refused by SQLite — a constrained column is a table rebuild",
    find: ({ statement }) => {
      const s = statement.masked;
      if (!ALTER_TABLE.test(s) || s.search(ADD_COLUMN) === -1) return -1;
      return s.search(/\b(PRIMARY\s+KEY|UNIQUE)\b/i);
    },
  },
  {
    rule: "alter-column-unsupported",
    message: "D1's SQLite has no ALTER COLUMN — changing a column is a table rebuild, which `forge db migrate compose` emits from schema.sql",
    find: ({ statement }) => (ALTER_TABLE.test(statement.masked) ? statement.masked.search(/\bALTER\s+COLUMN\b/i) : -1),
  },
  {
    rule: "pragma-unsupported",
    message: "D1 always enforces foreign keys and ignores PRAGMA foreign_keys — only defer_foreign_keys relaxes them, inside a transaction",
    find: ({ statement }) => (pragmaName(statement.masked) === "foreign_keys" ? leadingKeywordAt(statement.masked, PRAGMA) : -1),
  },
  {
    rule: "pragma-unsupported",
    message: "D1 refuses this PRAGMA with SQLITE_AUTH, so the migration fails where it runs",
    find: ({ statement }) => {
      const name = pragmaName(statement.masked);
      return name === null || name === "foreign_keys" || D1_PRAGMAS.has(name) ? -1 : leadingKeywordAt(statement.masked, PRAGMA);
    },
  },
  {
    rule: "table-too-wide",
    message: `a table of more than ${D1_LIMITS.columns} columns, which D1 refuses — split it into tables joined on its key`,
    find: ({ statement }) => {
      if (!CREATE_TABLE.test(statement.masked)) return -1;
      let columns: number;
      try {
        columns = splitCreateTableBody(statement.raw).clauses.filter((clause) => clause.kind === "column").length;
      } catch {
        return -1;
      }
      return columns > D1_LIMITS.columns ? statement.masked.search(/\bCREATE\b/i) : -1;
    },
  },
  {
    rule: "auth-key-blocks-delete",
    findEach: ({ statement, central }) => {
      const found = central ? null : statementAuthKeys(statement);
      return found === null ? [] : authKeyHits(found);
    },
  },
  {
    rule: "auth-key-without-auth-schema",
    findEach: ({ statement, central, superseded }) => {
      if (!central) return [];
      const found = statementAuthKeys(statement);
      return found === null || superseded.has(sqlIdentifierKey(found.table)) ? [] : centralAuthKeyHits(found);
    },
  },
];

function lintEachStatement(
  file: string,
  sql: string,
  rules: readonly LintRule[] | null,
  central: boolean,
  superseded: ReadonlySet<string> = NOTHING_SUPERSEDED,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const statements = splitSqlStatements(sql);
  for (const [i, statement] of statements.entries()) {
    const context: LintContext = { statement, before: statements.slice(0, i), file, central, superseded };
    for (const check of CHECKS) {
      if (rules !== null && !rules.includes(check.rule)) continue;
      for (const hit of checkHits(check, context))
        findings.push({ rule: check.rule, file, line: sqlLineAt(sql, statement.offset + hit.at), message: hit.message });
    }
  }
  return findings;
}

function lintComposedMigration(file: string, sql: string, central: boolean, superseded: ReadonlySet<string> = NOTHING_SUPERSEDED): LintFinding[] {
  const header = parseMigrationHeader(sql);
  const findings: LintFinding[] = [];
  if (header.stamp === null) {
    findings.push({
      rule: "generated-edited",
      file,
      line: 1,
      message: "a migration with no compose stamp — `forge db migrate compose` writes every migration; change schema.sql and compose it",
    });
  } else if (header.stamp.body !== sha256(header.covered)) {
    findings.push({
      rule: "generated-edited",
      file,
      line: 2,
      message: "a generated migration was edited after compose wrote it — edit schema.sql and compose again",
    });
  }
  findings.push(...lintEachStatement(file, sql, null, central, superseded));
  return findings;
}

/** Checks one migration's SQL against every rule, reporting the line each finding sits on. @public */
export function lintMigration(file: string, sql: string): LintFinding[] {
  return lintComposedMigration(file, sql, false);
}

/** Checks one migration of an app that composes `auth/relying`, where any foreign key to an `auth_` table is the finding. @internal */
export function lintCentralMigration(file: string, sql: string): LintFinding[] {
  return lintComposedMigration(file, sql, true);
}

/** Checks the pending migrations of an app that composes `auth/relying`, passing a foreign key to an `auth_` table whose own table a later migration in the chain drops. @internal */
export function lintCentralMigrations(migrations: readonly Migration[]): LintFinding[] {
  const linted: LintFinding[][] = [];
  const later = new Set<string>();
  for (const migration of [...migrations].reverse()) {
    linted.unshift(lintComposedMigration(migration.path, migration.sql, true, new Set(later)));
    for (const name of droppedTables(migration.sql)) later.add(name);
  }
  return linted.flat();
}

/** Checks one of a central-mode app's own schema files for a foreign key to an `auth_` table, the only rule that reads desired state. @internal */
export function lintCentralSchema(file: string, sql: string): LintFinding[] {
  return lintEachStatement(file, sql, ["auth-key-without-auth-schema"], true);
}

/** Runs a named subset of the migration rules over any SQL. @internal */
export function lintStatements(file: string, sql: string, rules: readonly LintRule[]): LintFinding[] {
  return lintEachStatement(file, sql, rules, false);
}

/** Checks every discovered migration, naming each finding by the file it came from. @public */
export function lintMigrations(migrations: readonly Migration[]): LintFinding[] {
  return migrations.flatMap((migration) => lintMigration(migration.path, migration.sql));
}

/** Each migration and seed lint rule, to the register id its finding prints. @internal */
export const MIGRATION_LINT_RULES: Readonly<Record<LintRule, string>> = {
  "drop-no-if-exists": "forge-db-drop-if-exists",
  "unbounded-update": "forge-db-update-bounded",
  "unbounded-delete": "forge-db-delete-bounded",
  "virtual-table": "forge-db-no-virtual-table",
  autoincrement: "forge-db-no-autoincrement",
  "explicit-transaction": "forge-db-migration-no-transaction",
  "attach-database": "forge-db-no-attach",
  "add-column-not-null-no-default": "forge-db-add-column-null-or-default",
  "add-column-non-constant-default": "forge-db-add-column-constant-default",
  "add-column-constrained": "forge-db-add-column-unconstrained",
  "alter-column-unsupported": "forge-db-no-alter-column",
  "pragma-unsupported": "forge-db-pragma-supported",
  "table-too-wide": "forge-db-table-column-limit",
  "auth-key-blocks-delete": "forge-db-auth-key-cascades",
  "auth-key-without-auth-schema": "forge-db-auth-key-central",
  "generated-edited": "forge-db-migration-composed",
  "seed-insert-not-idempotent": "forge-db-seed-insert-idempotent",
};

/** Renders one finding as the single line the CLI prints for it, its register id in brackets. @internal */
export function formatLintFinding(finding: LintFinding): string {
  return `${finding.file}:${finding.line} ${finding.rule} [${MIGRATION_LINT_RULES[finding.rule]}] — ${finding.message}`;
}
