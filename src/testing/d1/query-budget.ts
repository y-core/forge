import type { OperationRuns, PlanStep, QueryAllowance, QueryBudget, QueryBudgetCase, QueryRecording, RecordedStatement } from "./types";

interface Violation {
  readonly allowance: QueryAllowance;
  readonly statement?: string;
  readonly detail: string;
}

interface CostRule {
  readonly rule: string;
  readonly meta: "rows_read" | "rows_written";
  readonly cap: "maxRowsRead" | "maxRowsWritten";
  readonly noun: string;
  readonly verb: string;
}

const COST_RULES: readonly CostRule[] = [
  { rule: "rows-read", meta: "rows_read", cap: "maxRowsRead", noun: "rows read", verb: "read" },
  { rule: "rows-written", meta: "rows_written", cap: "maxRowsWritten", noun: "rows written", verb: "wrote" },
];

const PROSE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const SELECTS_EVERY_COLUMN = /\b(?:SELECT|RETURNING)\s+(?:DISTINCT\s+|ALL\s+)?\*|[A-Za-z_]\w*\s*\.\s*\*|,\s*\*/i;
const FILTERS_ROWS = /\b(?:WHERE|HAVING)\b/i;
const SCAN_TARGET = /^SCAN (?!(?:\d+ )?CONSTANT ROWS?$|\d+-ROW VALUES CLAUSE$)(?!\()(\S+)(?= |$)(?! VIRTUAL TABLE)/;
const PLAIN_SCAN = /^SCAN \S+(?: LEFT-JOIN)?$/;
const DERIVED_ROWS = /^(?:CO-ROUTINE|MATERIALIZE) (\S+)$/;
const CTE_NAMES = /\b(\w+)\s*(?:\([^()]*\)\s*)?AS\s*(?:(?:NOT\s+)?MATERIALIZED\s*)?\(/gi;
const ALIASES = /\b(\w+)(?=\s+(?:AS\s+)?(\w+)\b)/gi;

const encoder = new TextEncoder();

const bareSql = (text: string): string => text.replace(PROSE, (prose) => (/^(?:--|\/\*)/.test(prose) ? " " : "q"));

function hasOuterLimit(text: string): boolean {
  let depth = 0;
  for (const [token] of bareSql(text).matchAll(/[()]|\bLIMIT\b(?!\s*-)/gi)) {
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (depth === 0) return true;
  }
  return false;
}

const listRecordings = ({ small, large, manyItems }: OperationRuns): readonly QueryRecording[] => [
  small,
  large,
  ...(manyItems === undefined ? [] : [manyItems]),
];

const listStatements = (runs: OperationRuns): readonly RecordedStatement[] => listRecordings(runs).flatMap(({ statements }) => statements);

/** The last statement recorded of each distinct text an operation's runs sent. @internal */
export const listDistinctStatements = (runs: OperationRuns): readonly RecordedStatement[] => [
  ...new Map(listStatements(runs).map((statement) => [statement.text, statement])).values(),
];

function readCost({ text, meta }: RecordedStatement, cost: CostRule["meta"]): number {
  const count = meta[cost];
  if (count === undefined) throw new Error(`the engine reported no ${cost} for: ${text}`);
  return count;
}

function describeGrowths({ small, large, manyItems }: OperationRuns, count: (recording: QueryRecording) => number, noun: string): string[] {
  const describe = (before: number, after: number, cause: string): string[] =>
    after > before ? [`${before} ${noun} became ${after} with ${cause}`] : [];

  return [
    ...describe(count(small), count(large), "more rows stored"),
    ...(manyItems === undefined ? [] : describe(count(large), count(manyItems), "more items sent")),
  ];
}

function readPlans({ runs, plans }: QueryBudgetCase): { readonly statement: string; readonly plan: readonly PlanStep[] }[] {
  return listDistinctStatements(runs).map(({ text }) => {
    const plan = plans.get(text);
    if (plan === undefined) throw new Error(`no plan was read for: ${text}`);
    return { statement: text, plan };
  });
}

function isFullPage(runs: OperationRuns, text: string): boolean {
  // A filtered scan whose match is the first row stored also reads only what it returns.
  if (FILTERS_ROWS.test(bareSql(text))) return false;
  const sent = listStatements(runs).filter((statement) => statement.text === text);
  return hasOuterLimit(text) && sent.every((statement) => readCost(statement, "rows_read") <= statement.rows.length);
}

function isInside(plan: readonly PlanStep[], step: PlanStep, outer: PlanStep): boolean {
  for (let at: PlanStep | undefined = step; at !== undefined; at = plan.find(({ id }) => id === at?.parent)) {
    if (at.id === outer.id) return true;
    // Only a recursive step reads the rows of the subquery it is part of.
    if (at.detail === "RECURSIVE STEP") return false;
  }
  return false;
}

function readsDerivedRows(plan: readonly PlanStep[], scan: PlanStep, target: string, text: string): boolean {
  if (!PLAIN_SCAN.test(scan.detail)) return false;
  const read = target.toLowerCase();
  const sql = bareSql(text).toLowerCase();
  const ctes = new Set([...sql.matchAll(CTE_NAMES)].map(([, name]) => name));
  const aliases = new Set([...sql.matchAll(ALIASES)].map(([, name, alias]) => `${name} ${alias}`));
  return plan.some((step) => {
    const name = DERIVED_ROWS.exec(step.detail)?.[1]?.toLowerCase() ?? "";
    if (name !== read && !aliases.has(`${name} ${read}`)) return false;
    // A CTE hides a table of its name from the whole statement; a subquery in FROM, only from the SELECT that reads it.
    return ctes.has(name) ? !isInside(plan, scan, step) : scan.parent === step.parent;
  });
}

function findScans(judged: QueryBudgetCase): Violation[] {
  return readPlans(judged).flatMap(({ statement, plan }) => {
    const scans = plan.flatMap((step): Violation[] => {
      const target = SCAN_TARGET.exec(step.detail)?.[1];
      if (target === undefined || readsDerivedRows(plan, step, target, statement)) return [];
      return [{ allowance: `scan:${target}`, statement, detail: step.detail }];
    });
    return isFullPage(judged.runs, statement) ? [] : scans;
  });
}

function findSorts(judged: QueryBudgetCase): Violation[] {
  return readPlans(judged).flatMap(({ statement, plan }) =>
    plan.filter(({ detail }) => detail.startsWith("USE TEMP B-TREE")).map(({ detail }): Violation => ({ allowance: "sort", statement, detail })),
  );
}

function findGrowingCalls({ runs }: QueryBudgetCase): Violation[] {
  return describeGrowths(runs, ({ calls }) => calls, "calls").map((detail) => ({ allowance: "round-trips", detail }));
}

function findRepeats({ runs }: QueryBudgetCase): Violation[] {
  const countCalls = ({ statements }: QueryRecording, text: string): number =>
    new Set(statements.filter((statement) => statement.text === text).map(({ call }) => call)).size;

  return listDistinctStatements(runs).flatMap(({ text }): Violation[] => {
    const most = Math.max(...listRecordings(runs).map((recording) => countCalls(recording, text)));
    return most > 1 ? [{ allowance: "repeat", statement: text, detail: `sent in ${most} calls of one run` }] : [];
  });
}

function findUnboundedRows({ runs }: QueryBudgetCase): Violation[] {
  const mostRows = ({ statements }: QueryRecording, text: string): number =>
    Math.max(0, ...statements.filter((statement) => statement.text === text).map(({ rows }) => rows.length));

  return [...new Set(runs.large.statements.map(({ text }) => text))]
    .filter((text) => !hasOuterLimit(text))
    .flatMap((statement): Violation[] => {
      const [before, after] = [mostRows(runs.small, statement), mostRows(runs.large, statement)];
      return after > before
        ? [{ allowance: "unbounded", statement, detail: `${before} rows became ${after} with more rows stored, and no outer LIMIT` }]
        : [];
    });
}

function findWideFields({ runs, wideColumns = [] }: QueryBudgetCase): Violation[] {
  const starred = listDistinctStatements(runs)
    .filter(({ text }) => SELECTS_EVERY_COLUMN.test(bareSql(text)))
    .map(({ text }): Violation => ({ allowance: "fields", statement: text, detail: "selects *" }));

  const carried = new Map<string, Violation>();
  for (const { text, rows } of listStatements(runs)) {
    if (rows.length < 2) continue;
    for (const column of wideColumns) {
      if (!Object.hasOwn(rows[0] as object, column)) continue;
      carried.set(`${column}\n${text}`, { allowance: `fields:${column}`, statement: text, detail: `carries \`${column}\` on every row of a list` });
    }
  }

  return [...starred, ...carried.values()];
}

const FINDERS: readonly ((judged: QueryBudgetCase) => Violation[])[] = [
  findScans,
  findSorts,
  findGrowingCalls,
  findRepeats,
  findUnboundedRows,
  findWideFields,
];

function judgeCost(runs: OperationRuns, budget: QueryBudget, { rule, meta, cap, noun, verb }: CostRule): string[] {
  const total = ({ statements }: QueryRecording): number => statements.reduce((sum, statement) => sum + readCost(statement, meta), 0);
  const growths = describeGrowths(runs, total, noun);
  const allowed = budget[cap];
  if (allowed === undefined) return growths.map((growth) => `${rule}: ${growth} — declare \`${cap}\``);
  if (growths.length === 0) return [`${rule}: does not grow, so it needs no cap — remove \`${cap}\``];

  const most = Math.max(...listRecordings(runs).map(total));
  return most > allowed ? [`${rule}: ${verb} ${most} rows, over its ${allowed}`] : [];
}

function judgeBytes(runs: OperationRuns, declared: number, allowed = declared): string[] {
  const sizeOf = ({ statements }: QueryRecording): number =>
    statements.reduce((total, { rows }) => total + encoder.encode(JSON.stringify(rows)).length, 0);
  const largest = Math.max(...listRecordings(runs).map(sizeOf));
  if (largest > allowed) return [`bytes: returned ${largest} bytes, over its ${allowed}`];
  return allowed > declared && largest <= declared
    ? [`bytes: returned ${largest} bytes, within the declaration's ${declared}, so it needs no cap — remove \`maxBytes\``]
    : [];
}

function judgeSilence(runs: OperationRuns): string[] {
  return listRecordings(runs).some(({ statements }) => statements.length === 0) ? ["silent: a run sent no statement"] : [];
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** One message per violation its budget does not allow, and one per allowance or cap it does not need, so an empty list is a pass. @public */
export function evaluateQueryBudget(judged: QueryBudgetCase): string[] {
  const { operation, budget, runs, maxBytes } = judged;
  const allow = budget.allow ?? {};
  const violations = FINDERS.flatMap((find) => find(judged));
  const violated = new Set<string>(violations.map(({ allowance }) => allowance));

  const undeclared = violations
    .filter(({ allowance }) => allow[allowance] === undefined)
    .map(({ allowance, statement, detail }) => `${allowance}: ${detail}${statement === undefined ? "" : ` — in: ${oneLine(statement)}`}`);
  const unexplained = Object.entries(allow)
    .filter(([allowance, reason]) => violated.has(allowance) && reason?.trim() === "")
    .map(([allowance]) => `${allowance}: allowed with no reason — say why the violation stands`);
  const stale = Object.keys(allow)
    .filter((allowance) => !violated.has(allowance))
    .map((allowance) => `${allowance}: allowed, but nothing violates it — remove the allowance`);

  return [
    ...judgeSilence(runs),
    ...undeclared,
    ...unexplained,
    ...judgeBytes(runs, maxBytes, budget.maxBytes),
    ...COST_RULES.flatMap((cost) => judgeCost(runs, budget, cost)),
    ...stale,
  ].map((message) => `${operation} — ${message}`);
}
