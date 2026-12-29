// Generated from src/testing/d1/mod.ts by `bun run gen:bundles` — do not edit.

// src/testing/d1/home.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
async function openInHome(config, open2) {
  const home = mkdtempSync(join(tmpdir(), "forge-test-d1-"));
  const removeHome = () => {
    process.off("exit", removeHome);
    rmSync(home, { recursive: true, force: true });
  };
  process.on("exit", removeHome);
  const configPath = join(home, "wrangler.jsonc");
  try {
    writeFileSync(configPath, config);
    const { binding, dispose } = await open2(configPath, join(home, "state"));
    return { binding, dispose: () => dispose().finally(removeHome) };
  } catch (error) {
    removeHome();
    throw error;
  }
}

// src/testing/d1/migrations.ts
import { existsSync as existsSync2, readdirSync, readFileSync } from "node:fs";
import { join as join3, resolve as resolve3 } from "node:path";
import process2 from "node:process";

// src/storage/db/schema.ts
var PLATFORM_TABLE_PREFIXES = ["sqlite_", "_cf_"];
var MANAGED_TABLE_PREFIXES = ["_forge_", ...PLATFORM_TABLE_PREFIXES];
function excludeNamePrefixes(column, prefixes) {
  return prefixes.map((prefix) => `${column} NOT LIKE '${prefix.replaceAll("_", "\\_")}%' ESCAPE '\\'`).join(" AND ");
}
var INVENTORY_SELECT = `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE ${excludeNamePrefixes("name", PLATFORM_TABLE_PREFIXES)} ORDER BY type, name`;

// src/tooling/db/backup/split.ts
var WORD_START = /[A-Za-z_\u0080-\uFFFF]/;
var WORD = /[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*/y;
var WANTS_OPERAND = new Set(
  "ALL AND AS BETWEEN BY CASE COLLATE DELETE DISTINCT ELSE ESCAPE EXCEPT FROM GROUP HAVING IN INDEXED INSERT INTERSECT INTO IS JOIN LIMIT NOT OF OFFSET ON OR ORDER REPLACE RETURNING SELECT SET TABLE THEN UNION UPDATE USING VALUES WHEN WHERE".split(
    " "
  )
);
var OPERATOR_NAMES = /* @__PURE__ */ new Set(["GLOB", "LIKE", "MATCH", "REGEXP"]);
function pastQuoted(sql, index, quote) {
  let at = index;
  do {
    const close = sql.indexOf(quote, at + 1);
    if (close === -1) return sql.length;
    at = close + 1;
  } while (sql[at] === quote);
  return at;
}
function pastMarker(sql, from, marker) {
  const at = sql.indexOf(marker, from);
  return at === -1 ? sql.length : at + marker.length;
}
function opensTrigger(lead) {
  const [create, second, third] = lead;
  return create === "CREATE" && (second === "TRIGGER" || (second === "TEMP" || second === "TEMPORARY") && third === "TRIGGER");
}
function scanTrigger() {
  const open2 = [];
  let parens = 0;
  let wantsOperand = false;
  let afterDot = false;
  let afterSemicolon = false;
  const closes = () => {
    const top = open2.at(-1);
    return top?.kind === "BEGIN" ? afterSemicolon : top?.kind === "CASE" && top.parens === parens && !wantsOperand;
  };
  return {
    word(word) {
      const bare = !afterDot;
      const next = bare && (WANTS_OPERAND.has(word) || OPERATOR_NAMES.has(word) && !wantsOperand);
      if (bare && word === "CASE") open2.push({ kind: "CASE", parens });
      else if (bare && word === "BEGIN" && open2.length === 0 && !wantsOperand) open2.push({ kind: "BEGIN", parens });
      else if (bare && word === "END" && closes()) open2.pop();
      wantsOperand = next;
      afterDot = false;
      afterSemicolon = false;
    },
    mark(char) {
      if (char === "(") parens += 1;
      else if (char === ")") parens -= 1;
      else if (char === ";") while (open2.at(-1)?.kind === "CASE") open2.pop();
      if (char === ";") parens = 0;
      wantsOperand = char !== ")" && char !== "" && !/[0-9]/.test(char);
      afterDot = char === ".";
      afterSemicolon = char === ";";
    },
    inside: () => open2.length > 0
  };
}
function sqlStatementSpans(sql) {
  const spans = [];
  let start = 0;
  let index = 0;
  let useful = false;
  let lead = [];
  let trigger = scanTrigger();
  const token = (word) => {
    useful = true;
    if (lead.length < 3) lead.push(word);
  };
  const quoted2 = (end) => {
    token("");
    trigger.mark("");
    index = end;
  };
  const finish = (end, terminated) => {
    spans.push({ start, end, terminated, useful });
    start = end + 1;
    useful = false;
    lead = [];
    trigger = scanTrigger();
  };
  while (index < sql.length) {
    const char = sql[index] ?? "";
    const next = sql[index + 1];
    if (char === "'" || char === '"' || char === "`") quoted2(pastQuoted(sql, index, char));
    else if (char === "[") quoted2(pastMarker(sql, index + 1, "]"));
    else if (char === "-" && next === "-") index = pastMarker(sql, index, "\n");
    else if (char === "/" && next === "*") index = pastMarker(sql, index + 2, "*/");
    else if (WORD_START.test(char)) {
      WORD.lastIndex = index;
      const word = (WORD.exec(sql)?.[0] ?? char).toUpperCase();
      token(word);
      trigger.word(word);
      index = WORD.lastIndex;
    } else if (char === ";" && !(opensTrigger(lead) && trigger.inside())) {
      finish(index, true);
      index += 1;
    } else {
      if (char !== ";" && !/\s/.test(char)) token("");
      if (!/\s/.test(char)) trigger.mark(char);
      index += 1;
    }
  }
  finish(sql.length, false);
  return spans;
}
function cutSqlStatements(sql) {
  return sqlStatementSpans(sql).filter((span) => span.useful).map((span) => sql.slice(span.start, span.end).trim());
}

// src/tooling/db/declared.ts
import { createRequire as createRequire2 } from "node:module";
import { dirname, isAbsolute, join as join2, relative, resolve as resolve2 } from "node:path";

// src/validation/validation.ts
import * as v from "valibot";

// src/tooling/cli/config-module.ts
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
function configExportName(helperName) {
  return `${helperName.charAt(6).toLowerCase()}${helperName.slice(7)}`;
}
async function loadConfigModule(request) {
  const { root, path, explicit, what, exportName, option = "--config" } = request;
  const resolved = resolve(root, path);
  if (!existsSync(resolved)) {
    if (explicit) throw new Error(`No ${what} at \`${path}\` \u2014 ${option} names a module that does not exist.`);
    return void 0;
  }
  delete createRequire(import.meta.url).cache[resolved];
  const module = await import(pathToFileURL(resolved).href);
  const value = module[exportName];
  if (value === void 0) {
    throw new Error(`\`${path}\` has no \`${exportName}\` export \u2014 a ${what} module must export the value it holds as \`${exportName}\`.`);
  }
  return { value };
}

// src/tooling/cli/errors.ts
var CliError = class extends Error {
  kind;
  constructor(kind, message, options) {
    super(message, options);
    this.name = "CliError";
    this.kind = kind;
  }
};

// src/tooling/db/migrations.ts
var DB_LAYOUT = { migrations: "config/db/migrations", snapshot: "config/db/schema.snapshot.json", types: "config/db/tables.ts" };
var MIGRATION_FILE = /^(\d+)_(.+)\.sql$/;
function isMigrationFileName(name) {
  return MIGRATION_FILE.test(name);
}
function inMigrationOrder(files) {
  const numbered = files.map((file) => {
    const match = MIGRATION_FILE.exec(file.name);
    if (match === null) throw new Error(`${file.name} is not a migration file name \u2014 wrangler applies <NNNN>_<name>.sql and nothing else`);
    return { file, version: Number(match[1]), digits: match[1] ?? "" };
  });
  numbered.sort((a, b) => a.version - b.version || (a.file.name < b.file.name ? -1 : a.file.name > b.file.name ? 1 : 0));
  const seen = /* @__PURE__ */ new Map();
  return numbered.map(({ file, version, digits }) => {
    const other = seen.get(version);
    if (other !== void 0) throw new Error(`${file.name} and ${other} share the number ${digits} \u2014 renumber one so they apply in one order`);
    seen.set(version, file.name);
    return { ...file, version };
  });
}

// src/tooling/db/types.ts
var DbHostConfigSchema = v.strictObject({
  schemas: v.optional(v.array(v.string())),
  seeds: v.optional(v.array(v.string())),
  migrations: v.optional(v.string()),
  snapshot: v.optional(v.string()),
  types: v.optional(v.string())
});

// src/tooling/db/declared.ts
var DEFAULT_DB_CONFIG = "config/db.config.ts";
function defineDbConfig(config) {
  return config;
}
async function loadHostConfig(root, path, explicit, option) {
  const request = {
    root,
    path,
    explicit,
    what: "db host config",
    exportName: configExportName(defineDbConfig.name),
    ...option === void 0 ? {} : { option }
  };
  const loaded = (await loadConfigModule(request))?.value ?? {};
  const result = v.safeParse(DbHostConfigSchema, loaded);
  if (result.success) return loaded;
  const detail = result.issues.map((issue) => `${v.getDotPath(issue) ?? "(root)"}: ${issue.message}`).join("; ");
  throw new CliError("invalid-args", `${path}: ${detail}`);
}
function declaredPath(root, declared) {
  if (!declared.startsWith("@")) return { path: isAbsolute(declared) ? declared : resolve2(root, declared), declared };
  try {
    return { path: createRequire2(join2(root, "package.json")).resolve(declared), declared };
  } catch {
    throw new CliError(
      "invalid-args",
      `${declared} names a module which no package installed under ${root} exports \u2014 install the package, or name the file by its path`
    );
  }
}

// src/tooling/db/sql.ts
function quoteSqlIdentifier(name) {
  if (name === "") throw new Error("an empty string is not a SQL identifier");
  if (name.includes("\0")) throw new Error("a NUL byte cannot appear in a SQL identifier");
  return `"${name.replaceAll('"', '""')}"`;
}

// src/testing/d1/migrations.ts
async function readTestMigrations(options, caller) {
  const root = resolve3(options.root ?? process2.cwd());
  const { hostConfig } = options;
  const host = options.migrations === void 0 ? await loadHostConfig(root, hostConfig ?? DEFAULT_DB_CONFIG, hostConfig !== void 0, "`hostConfig`") : {};
  const directory = declaredPath(root, options.migrations ?? host.migrations ?? DB_LAYOUT.migrations).path;
  if (!existsSync2(directory)) throw new Error(`${caller}: no migrations directory at ${directory}`);
  return inMigrationOrder(
    readdirSync(directory).filter(isMigrationFileName).map((name) => ({ name, sql: readFileSync(join3(directory, name), "utf-8") }))
  );
}
async function applyTestMigrations(db, migrations, caller) {
  for (const migration of migrations) {
    const statements = cutSqlStatements(migration.sql);
    if (statements.length === 0) continue;
    await db.batch(statements.map((statement) => db.prepare(statement))).catch((error) => {
      throw new Error(`${caller}: ${migration.name} failed to apply: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    });
  }
}
function dropStatements(objects, parents) {
  const of = (type) => objects.filter((object) => object.type === type).map((object) => object.name);
  const drops = [
    ...of("trigger").map((name) => `DROP TRIGGER IF EXISTS ${quoteSqlIdentifier(name)}`),
    ...of("view").map((name) => `DROP VIEW IF EXISTS ${quoteSqlIdentifier(name)}`),
    ...of("index").map((name) => `DROP INDEX IF EXISTS ${quoteSqlIdentifier(name)}`)
  ];
  const remaining = new Set(of("table"));
  while (remaining.size > 0) {
    const referenced = new Set([...remaining].flatMap((table) => (parents.get(table) ?? []).filter((parent) => parent !== table)));
    const leaves = [...remaining].filter((table) => !referenced.has(table)).sort();
    const next = leaves.length > 0 ? leaves : [...remaining].sort();
    for (const table of next) {
      drops.push(`DROP TABLE IF EXISTS ${quoteSqlIdentifier(table)}`);
      remaining.delete(table);
    }
  }
  return drops;
}
async function dropAppObjects(db) {
  const rows = async (query) => (await db.prepare(query).all()).results;
  const objects = await rows(INVENTORY_SELECT);
  const parents = /* @__PURE__ */ new Map();
  for (const { type, name } of objects) {
    if (type !== "table") continue;
    const keys = await rows(`PRAGMA foreign_key_list(${quoteSqlIdentifier(name)})`);
    parents.set(
      name,
      keys.map((key) => key.table)
    );
  }
  const drops = dropStatements(objects, parents);
  if (drops.length > 0) await db.batch(["PRAGMA defer_foreign_keys = true", ...drops].map((statement) => db.prepare(statement)));
}

// src/testing/d1/signal.ts
import process3 from "node:process";
var SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };
var signals = Object.keys(SIGNAL_NUMBERS);
var open = /* @__PURE__ */ new Set();
function signalExitStatus(signal) {
  return 128 + SIGNAL_NUMBERS[signal];
}
var handlers = signals.map((signal) => ({ signal, handler: () => disposeAndExit(signal) }));
function stopHandling() {
  for (const { signal, handler } of handlers) process3.off(signal, handler);
}
function disposeAndExit(signal) {
  stopHandling();
  void Promise.allSettled([...open].map((dispose) => dispose())).then(() => process3.exit(signalExitStatus(signal)));
}
function disposeOnSignal(dispose) {
  let disposing;
  const disposeOnce = () => {
    disposing ??= dispose().finally(() => {
      open.delete(disposeOnce);
      if (open.size === 0) stopHandling();
    });
    return disposing;
  };
  if (open.size === 0) for (const { signal, handler } of handlers) process3.on(signal, handler);
  open.add(disposeOnce);
  return disposeOnce;
}

// src/testing/d1/open.ts
async function openPlatformD1(configPath, persistPath) {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy({ configPath, persist: { path: persistPath }, remoteBindings: false, envFiles: [] });
  return { binding: proxy.env.DB, dispose: disposeOnSignal(() => proxy.dispose()) };
}
function testD1Config() {
  return `${JSON.stringify(
    {
      name: "forge-test-d1",
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "forge-test-d1", database_id: "forge-test-d1" }]
    },
    null,
    2
  )}
`;
}
async function openTestD1(options = {}) {
  const migrations = await readTestMigrations(options, "openTestD1");
  const { binding: db, dispose } = await openInHome(testD1Config(), openPlatformD1);
  try {
    await applyTestMigrations(db, migrations, "openTestD1");
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    binding: db,
    rows: async (query) => (await db.prepare(query).all()).results,
    async reset() {
      await dropAppObjects(db);
      await applyTestMigrations(db, migrations, "openTestD1");
    },
    dispose
  };
}

// src/testing/d1/plan.ts
async function explainPlan(d1, query, params = []) {
  const res = await d1.binding.prepare(`EXPLAIN QUERY PLAN ${query}`).bind(...params).all();
  return res.results.map(({ id, parent, detail }) => ({ id, parent, detail }));
}
var quoted = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function hasIndexLookup(plan, index) {
  const pattern = new RegExp(`\\bUSING (?:COVERING )?INDEX ${quoted(index)}(?:\\s|$)`);
  return plan.some((step) => pattern.test(step.detail));
}
function hasIndexScan(plan, index) {
  const pattern = new RegExp(`^SCAN .+ USING (?:COVERING )?INDEX ${quoted(index)}(?:\\s|$)`);
  return plan.some((step) => pattern.test(step.detail));
}
function hasTableScan(plan, name) {
  const pattern = new RegExp(`^SCAN ${quoted(name)}(?: LEFT-JOIN)?$`);
  return plan.some((step) => pattern.test(step.detail));
}

// src/testing/d1/query-budget.ts
var COST_RULES = [
  { rule: "rows-read", meta: "rows_read", cap: "maxRowsRead", noun: "rows read", verb: "read" },
  { rule: "rows-written", meta: "rows_written", cap: "maxRowsWritten", noun: "rows written", verb: "wrote" }
];
var PROSE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
var SELECTS_EVERY_COLUMN = /\b(?:SELECT|RETURNING)\s+(?:DISTINCT\s+|ALL\s+)?\*|[A-Za-z_]\w*\s*\.\s*\*|,\s*\*/i;
var FILTERS_ROWS = /\b(?:WHERE|HAVING)\b/i;
var SCAN_TARGET = /^SCAN (?!(?:\d+ )?CONSTANT ROWS?$|\d+-ROW VALUES CLAUSE$)(?!\()(\S+)(?= |$)(?! VIRTUAL TABLE)/;
var PLAIN_SCAN = /^SCAN \S+(?: LEFT-JOIN)?$/;
var DERIVED_ROWS = /^(?:CO-ROUTINE|MATERIALIZE) (\S+)$/;
var CTE_NAMES = /\b(\w+)\s*(?:\([^()]*\)\s*)?AS\s*(?:(?:NOT\s+)?MATERIALIZED\s*)?\(/gi;
var ALIASES = /\b(\w+)(?=\s+(?:AS\s+)?(\w+)\b)/gi;
var encoder = new TextEncoder();
var bareSql = (text) => text.replace(PROSE, (prose) => /^(?:--|\/\*)/.test(prose) ? " " : "q");
function hasOuterLimit(text) {
  let depth = 0;
  for (const [token] of bareSql(text).matchAll(/[()]|\bLIMIT\b(?!\s*-)/gi)) {
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (depth === 0) return true;
  }
  return false;
}
var listRecordings = ({ small, large, manyItems }) => [
  small,
  large,
  ...manyItems === void 0 ? [] : [manyItems]
];
var listStatements = (runs) => listRecordings(runs).flatMap(({ statements }) => statements);
var listDistinctStatements = (runs) => [
  ...new Map(listStatements(runs).map((statement) => [statement.text, statement])).values()
];
function readCost({ text, meta }, cost) {
  const count = meta[cost];
  if (count === void 0) throw new Error(`the engine reported no ${cost} for: ${text}`);
  return count;
}
function describeGrowths({ small, large, manyItems }, count, noun) {
  const describe = (before, after, cause) => after > before ? [`${before} ${noun} became ${after} with ${cause}`] : [];
  return [
    ...describe(count(small), count(large), "more rows stored"),
    ...manyItems === void 0 ? [] : describe(count(large), count(manyItems), "more items sent")
  ];
}
function readPlans({ runs, plans }) {
  return listDistinctStatements(runs).map(({ text }) => {
    const plan = plans.get(text);
    if (plan === void 0) throw new Error(`no plan was read for: ${text}`);
    return { statement: text, plan };
  });
}
function isFullPage(runs, text) {
  if (FILTERS_ROWS.test(bareSql(text))) return false;
  const sent = listStatements(runs).filter((statement) => statement.text === text);
  return hasOuterLimit(text) && sent.every((statement) => readCost(statement, "rows_read") <= statement.rows.length);
}
function isInside(plan, step, outer) {
  for (let at = step; at !== void 0; at = plan.find(({ id }) => id === at?.parent)) {
    if (at.id === outer.id) return true;
    if (at.detail === "RECURSIVE STEP") return false;
  }
  return false;
}
function readsDerivedRows(plan, scan, target, text) {
  if (!PLAIN_SCAN.test(scan.detail)) return false;
  const read = target.toLowerCase();
  const sql = bareSql(text).toLowerCase();
  const ctes = new Set([...sql.matchAll(CTE_NAMES)].map(([, name]) => name));
  const aliases = new Set([...sql.matchAll(ALIASES)].map(([, name, alias]) => `${name} ${alias}`));
  return plan.some((step) => {
    const name = DERIVED_ROWS.exec(step.detail)?.[1]?.toLowerCase() ?? "";
    if (name !== read && !aliases.has(`${name} ${read}`)) return false;
    return ctes.has(name) ? !isInside(plan, scan, step) : scan.parent === step.parent;
  });
}
function findScans(judged) {
  return readPlans(judged).flatMap(({ statement, plan }) => {
    const scans = plan.flatMap((step) => {
      const target = SCAN_TARGET.exec(step.detail)?.[1];
      if (target === void 0 || readsDerivedRows(plan, step, target, statement)) return [];
      return [{ allowance: `scan:${target}`, statement, detail: step.detail }];
    });
    return isFullPage(judged.runs, statement) ? [] : scans;
  });
}
function findSorts(judged) {
  return readPlans(judged).flatMap(
    ({ statement, plan }) => plan.filter(({ detail }) => detail.startsWith("USE TEMP B-TREE")).map(({ detail }) => ({ allowance: "sort", statement, detail }))
  );
}
function findGrowingCalls({ runs }) {
  return describeGrowths(runs, ({ calls }) => calls, "calls").map((detail) => ({ allowance: "round-trips", detail }));
}
function findRepeats({ runs }) {
  const countCalls = ({ statements }, text) => new Set(statements.filter((statement) => statement.text === text).map(({ call }) => call)).size;
  return listDistinctStatements(runs).flatMap(({ text }) => {
    const most = Math.max(...listRecordings(runs).map((recording) => countCalls(recording, text)));
    return most > 1 ? [{ allowance: "repeat", statement: text, detail: `sent in ${most} calls of one run` }] : [];
  });
}
function findUnboundedRows({ runs }) {
  const mostRows = ({ statements }, text) => Math.max(0, ...statements.filter((statement) => statement.text === text).map(({ rows }) => rows.length));
  return [...new Set(runs.large.statements.map(({ text }) => text))].filter((text) => !hasOuterLimit(text)).flatMap((statement) => {
    const [before, after] = [mostRows(runs.small, statement), mostRows(runs.large, statement)];
    return after > before ? [{ allowance: "unbounded", statement, detail: `${before} rows became ${after} with more rows stored, and no outer LIMIT` }] : [];
  });
}
function findWideFields({ runs, wideColumns = [] }) {
  const starred = listDistinctStatements(runs).filter(({ text }) => SELECTS_EVERY_COLUMN.test(bareSql(text))).map(({ text }) => ({ allowance: "fields", statement: text, detail: "selects *" }));
  const carried = /* @__PURE__ */ new Map();
  for (const { text, rows } of listStatements(runs)) {
    if (rows.length < 2) continue;
    for (const column of wideColumns) {
      if (!Object.hasOwn(rows[0], column)) continue;
      carried.set(`${column}
${text}`, { allowance: `fields:${column}`, statement: text, detail: `carries \`${column}\` on every row of a list` });
    }
  }
  return [...starred, ...carried.values()];
}
var FINDERS = [
  findScans,
  findSorts,
  findGrowingCalls,
  findRepeats,
  findUnboundedRows,
  findWideFields
];
function judgeCost(runs, budget, { rule, meta, cap, noun, verb }) {
  const total = ({ statements }) => statements.reduce((sum, statement) => sum + readCost(statement, meta), 0);
  const growths = describeGrowths(runs, total, noun);
  const allowed = budget[cap];
  if (allowed === void 0) return growths.map((growth) => `${rule}: ${growth} \u2014 declare \`${cap}\``);
  if (growths.length === 0) return [`${rule}: does not grow, so it needs no cap \u2014 remove \`${cap}\``];
  const most = Math.max(...listRecordings(runs).map(total));
  return most > allowed ? [`${rule}: ${verb} ${most} rows, over its ${allowed}`] : [];
}
function judgeBytes(runs, declared, allowed = declared) {
  const sizeOf = ({ statements }) => statements.reduce((total, { rows }) => total + encoder.encode(JSON.stringify(rows)).length, 0);
  const largest = Math.max(...listRecordings(runs).map(sizeOf));
  if (largest > allowed) return [`bytes: returned ${largest} bytes, over its ${allowed}`];
  return allowed > declared && largest <= declared ? [`bytes: returned ${largest} bytes, within the declaration's ${declared}, so it needs no cap \u2014 remove \`maxBytes\``] : [];
}
function judgeSilence(runs) {
  return listRecordings(runs).some(({ statements }) => statements.length === 0) ? ["silent: a run sent no statement"] : [];
}
var oneLine = (text) => text.replace(/\s+/g, " ").trim();
function evaluateQueryBudget(judged) {
  const { operation, budget, runs, maxBytes } = judged;
  const allow = budget.allow ?? {};
  const violations = FINDERS.flatMap((find) => find(judged));
  const violated = new Set(violations.map(({ allowance }) => allowance));
  const undeclared = violations.filter(({ allowance }) => allow[allowance] === void 0).map(({ allowance, statement, detail }) => `${allowance}: ${detail}${statement === void 0 ? "" : ` \u2014 in: ${oneLine(statement)}`}`);
  const unexplained = Object.entries(allow).filter(([allowance, reason]) => violated.has(allowance) && reason?.trim() === "").map(([allowance]) => `${allowance}: allowed with no reason \u2014 say why the violation stands`);
  const stale = Object.keys(allow).filter((allowance) => !violated.has(allowance)).map((allowance) => `${allowance}: allowed, but nothing violates it \u2014 remove the allowance`);
  return [
    ...judgeSilence(runs),
    ...undeclared,
    ...unexplained,
    ...judgeBytes(runs, maxBytes, budget.maxBytes),
    ...COST_RULES.flatMap((cost) => judgeCost(runs, budget, cost)),
    ...stale
  ].map((message) => `${operation} \u2014 ${message}`);
}

// src/result/result.ts
var UNCONVERTIBLE_MESSAGE = "a thrown value with no string form";
function convertToError(thrown) {
  if (thrown instanceof Error) return thrown;
  try {
    return new Error(String(thrown));
  } catch {
    return new Error(UNCONVERTIBLE_MESSAGE, { cause: thrown });
  }
}
function ok(data) {
  return { ok: true, data };
}
function err(error) {
  return { ok: false, error };
}
function captureResult(arg) {
  if (typeof arg === "function") {
    let val;
    try {
      val = arg();
    } catch (thrown) {
      return { ok: false, error: convertToError(thrown) };
    }
    if (val instanceof Promise) {
      return val.then(
        (data) => ({ ok: true, data }),
        (thrown) => ({ ok: false, error: convertToError(thrown) })
      );
    }
    return { ok: true, data: val };
  }
  return arg.then(
    (data) => ({ ok: true, data }),
    (thrown) => ({ ok: false, error: convertToError(thrown) })
  );
}

// src/testing/d1/query-recorder.ts
function createQueryRecorder(target) {
  const sources = /* @__PURE__ */ new WeakMap();
  const statements = [];
  let calls = 0;
  const keep = ({ text, params }, call, result) => {
    statements.push({ text, params, call, rows: result.results, meta: result.meta });
  };
  const track = (source) => {
    const send = async (run) => {
      calls += 1;
      const call = calls;
      const result = await run();
      keep(source, call, result);
      return result;
    };
    const tracked = {
      bind: (...values) => track({ ...source, original: source.original.bind(...values), params: values }),
      run: () => send(() => source.original.run()),
      all: () => send(() => source.original.all())
    };
    sources.set(tracked, source);
    return tracked;
  };
  const sourceOf = (statement) => {
    const source = sources.get(statement);
    if (source === void 0) throw new TypeError("a recorded batch takes only statements its own binding prepared");
    return source;
  };
  return {
    binding: {
      prepare: (text) => track({ original: target.prepare(text), text, params: [] }),
      async batch(batched) {
        const sent = batched.map(sourceOf);
        calls += 1;
        const call = calls;
        const results = await target.batch(sent.map((source) => source.original));
        for (const [index, result] of results.entries()) keep(sent[index], call, result);
        return results;
      }
    },
    recording: () => ({ calls, statements: [...statements] })
  };
}

// src/testing/d1/query-measure.ts
function defineQueryBudgets(declaration) {
  return declaration;
}
function describeRefusal(error) {
  const message = error?.message;
  return typeof message === "string" ? message : JSON.stringify(error) ?? String(error);
}
async function recordRun(d1, declaration, operation, { size, items }) {
  await d1.reset();
  await declaration.seed(d1.binding, size);
  const recorder = createQueryRecorder(d1.binding);
  const ran = await captureResult(async () => operation.run({ db: recorder.binding, size, items }));
  const answer = ran.ok ? ran.data : ran;
  return answer.ok ? ok(recorder.recording()) : err(describeRefusal(answer.error));
}
async function recordRuns(d1, declaration, operation) {
  const { items } = operation;
  const planned = [
    { size: "small", items: items?.few ?? 0 },
    { size: "large", items: items?.few ?? 0 },
    ...items === void 0 ? [] : [{ size: "large", items: items.many }]
  ];
  const recordings = [];
  for (const at of planned) {
    const recorded = await recordRun(d1, declaration, operation, at);
    if (!recorded.ok) return recorded;
    recordings.push(recorded.data);
  }
  const [small, large, manyItems] = recordings;
  return ok({ small, large, manyItems });
}
async function measureOperation(d1, declaration, operation) {
  const { name, items } = operation;
  if (items !== void 0 && items.many <= items.few) {
    return [`${name} \u2014 items: \`many\` is ${items.many} and \`few\` is ${items.few}, so no growth with the items can show \u2014 raise \`many\``];
  }
  const recorded = await recordRuns(d1, declaration, operation);
  if (!recorded.ok) return [`${operation.name} \u2014 refused: ${recorded.error}`];
  const plans = /* @__PURE__ */ new Map();
  for (const { text, params } of listDistinctStatements(recorded.data)) plans.set(text, await explainPlan(d1, text, params));
  const { maxBytes, wideColumns = [] } = declaration;
  return evaluateQueryBudget({ operation: operation.name, budget: operation.budget ?? {}, maxBytes, runs: recorded.data, plans, wideColumns });
}
async function measureQueryBudgets(declaration, options = {}) {
  if (declaration.operations.length === 0) return ["the declaration declares no operation"];
  const d1 = await (declaration.open?.() ?? openTestD1(options));
  try {
    const messages = [];
    for (const operation of declaration.operations) messages.push(...await measureOperation(d1, declaration, operation));
    return messages;
  } finally {
    await d1.dispose();
  }
}
export {
  createQueryRecorder,
  defineQueryBudgets,
  evaluateQueryBudget,
  explainPlan,
  hasIndexLookup,
  hasIndexScan,
  hasTableScan,
  measureQueryBudgets,
  openTestD1
};
