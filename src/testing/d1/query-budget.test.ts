import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { evaluateQueryBudget } from "./query-budget";
import type { OperationRuns, PlanStep, QueryBudget, QueryBudgetCase, QueryRecording, RecordedStatement } from "./types";

const TEXT = "SELECT name FROM shelf";

const sent = (over: Partial<RecordedStatement> = {}): RecordedStatement => ({
  text: TEXT,
  params: [],
  call: 1,
  rows: [],
  ...over,
  meta: { rows_read: 0, rows_written: 0, ...over.meta },
});

const recording = (statements: readonly RecordedStatement[], calls = Math.max(0, ...statements.map(({ call }) => call))): QueryRecording => ({
  calls,
  statements,
});

const only = (over: Partial<RecordedStatement> = {}): QueryRecording => recording([sent(over)]);

const rows = (count: number, row: Record<string, unknown> = { name: "a" }) => Array.from({ length: count }, () => row);

const textsOf = ({ small, large, manyItems }: OperationRuns): string[] =>
  [small, large, ...(manyItems === undefined ? [] : [manyItems])].flatMap(({ statements }) => statements.map(({ text }) => text));

const judge = (
  runs: { readonly small?: QueryRecording; readonly large?: QueryRecording; readonly manyItems?: QueryRecording },
  over: Partial<Pick<QueryBudgetCase, "budget" | "maxBytes" | "plans" | "wideColumns">> = {},
): string[] => {
  const small = runs.small ?? only();
  const judged: OperationRuns = { small, large: runs.large ?? small, manyItems: runs.manyItems };
  return evaluateQueryBudget({
    operation: "op",
    budget: {},
    maxBytes: 1_000,
    runs: judged,
    plans: new Map(textsOf(judged).map((text) => [text, []])),
    wideColumns: ["prose"],
    ...over,
  });
};

const engine = new Database(":memory:");
engine.run("CREATE TABLE shelf (id INTEGER PRIMARY KEY, name TEXT, prose TEXT)");
engine.run("CREATE INDEX idx_shelf_name ON shelf (name)");

const planOf = (text: string): QueryBudgetCase["plans"] => new Map([[text, engine.query<PlanStep, []>(`EXPLAIN QUERY PLAN ${text}`).all()]]);

const judgePlan = (text: string, budget: QueryBudget = {}): string[] => judge({ small: only({ text }) }, { budget, plans: planOf(text) });

describe("scan", () => {
  it.each([
    ["an index search", "SELECT name FROM shelf WHERE name = 'a'"],
    ["a constant row", "SELECT 1"],
    ["constant rows", "SELECT column1 FROM (VALUES (1), (2))"],
    ["json_each", "SELECT value FROM json_each('[1]')"],
    ["an aliased json_each", "SELECT j.value FROM json_each('[1]') AS j"],
    ["a materialized subquery over a search", "WITH held AS MATERIALIZED (SELECT name FROM shelf WHERE name = 'a') SELECT name FROM held"],
    [
      "a materialized subquery read by an alias",
      "WITH held AS MATERIALIZED (SELECT id, name FROM shelf WHERE id = 1) SELECT h.name FROM held AS h",
    ],
    [
      "a materialized subquery read by an alias with no AS",
      "WITH held AS MATERIALIZED (SELECT id FROM shelf WHERE id = 1) SELECT h.id FROM held h",
    ],
    [
      "a materialized subquery read from another one",
      "WITH held AS MATERIALIZED (SELECT id FROM shelf WHERE id = 1) SELECT (SELECT count(*) FROM held)",
    ],
    [
      "a materialized subquery joined to itself",
      "WITH held AS MATERIALIZED (SELECT id FROM shelf WHERE id = 1) SELECT held.id, b.id FROM held LEFT JOIN held b ON b.id = held.id",
    ],
    ["a recursive one, which reads itself", "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT z.n FROM r AS z"],
  ])("allows %s", (_label, text) => {
    expect(judgePlan(text)).toEqual([]);
  });

  it.each([
    [
      "inside a subquery that takes the table's name",
      "SELECT shelf.n FROM (SELECT count(prose) AS n FROM shelf WHERE prose <> 'a' GROUP BY id) AS shelf WHERE shelf.n > 0",
      "SCAN shelf",
    ],
    [
      "inside a subquery that takes the table's name, through an index",
      "SELECT shelf.n FROM (SELECT count(prose) AS n FROM shelf GROUP BY name) AS shelf WHERE shelf.n > 0",
      "SCAN shelf USING INDEX idx_shelf_name",
    ],
    [
      "beside a subquery that takes the table's name",
      "SELECT n, (SELECT count(prose) FROM shelf) FROM (SELECT count(prose) AS n FROM shelf WHERE id = 1 GROUP BY prose) AS shelf",
      "SCAN shelf",
    ],
    [
      "inside a CTE that takes the table's alias",
      "WITH held AS MATERIALIZED (SELECT held.id FROM shelf AS held WHERE held.prose <> 'a') SELECT id FROM held",
      "SCAN held",
    ],
    [
      "through an index, beside a CTE that takes the table's alias",
      "WITH held AS MATERIALIZED (SELECT id FROM shelf WHERE id = 1) SELECT (SELECT count(*) FROM held), held.name FROM shelf AS held ORDER BY held.name",
      "SCAN held USING COVERING INDEX idx_shelf_name",
    ],
    [
      "beside a subquery of another name",
      "WITH held AS MATERIALIZED (SELECT id FROM shelf WHERE id = 1) SELECT prose, (SELECT count(*) FROM held) FROM shelf",
      "SCAN shelf",
    ],
  ])("blocks a table scan %s", (_label, text, detail) => {
    expect(judgePlan(text).filter((message) => message.startsWith("op — scan"))).toEqual([
      `op — scan:${detail.split(" ")[1]}: ${detail} — in: ${text}`,
    ]);
  });

  it("blocks a table scan", () => {
    expect(judgePlan("SELECT prose FROM shelf")).toEqual(["op — scan:shelf: SCAN shelf — in: SELECT prose FROM shelf"]);
  });

  it("blocks an index scan", () => {
    expect(judgePlan(TEXT)).toEqual([`op — scan:shelf: SCAN shelf USING COVERING INDEX idx_shelf_name — in: ${TEXT}`]);
  });

  it("names an aliased table by its alias, and prints a statement of many lines on one", () => {
    expect(judgePlan("SELECT s.prose\n  FROM shelf AS s\n")).toEqual(["op — scan:s: SCAN s — in: SELECT s.prose FROM shelf AS s"]);
  });

  it("excuses a scan of the table it names and of no other", () => {
    expect(judgePlan(TEXT, { allow: { "scan:shelf": "declared" } })).toEqual([]);
    expect(judgePlan(TEXT, { allow: { "scan:box": "declared" } })).toEqual([
      `op — scan:shelf: SCAN shelf USING COVERING INDEX idx_shelf_name — in: ${TEXT}`,
      "op — scan:box: allowed, but nothing violates it — remove the allowance",
    ]);
  });

  it("refuses to judge a statement no plan was read for", () => {
    expect(() => judge({}, { plans: new Map() })).toThrow(`no plan was read for: ${TEXT}`);
  });
});

describe("scan — under an outer LIMIT", () => {
  const PAGE = "SELECT id, prose FROM shelf ORDER BY id LIMIT 3";
  const page = (rowsRead: number, returned: number) => only({ text: PAGE, rows: rows(returned, { id: 1 }), meta: { rows_read: rowsRead } });
  const scanned = `op — scan:shelf: SCAN shelf — in: ${PAGE}`;

  it("allows a first page that reads no more rows than it returns", () => {
    expect(judge({ small: page(3, 3) }, { plans: planOf(PAGE) })).toEqual([]);
  });

  it("allows a page over a table holding fewer rows than the LIMIT", () => {
    expect(judge({ small: page(0, 0), large: page(3, 3) }, { plans: planOf(PAGE), budget: { maxRowsRead: 3 } })).toEqual([]);
  });

  it("blocks one that reads every row to return none", () => {
    expect(judge({ small: page(20, 0) }, { plans: planOf(PAGE) })).toEqual([scanned]);
  });

  it("blocks one that read past its rows in a single run, whichever run that was", () => {
    expect(judge({ small: page(3, 0), large: page(3, 3) }, { plans: planOf(PAGE) })).toEqual([scanned]);
    expect(judge({ small: page(3, 3), large: page(3, 0) }, { plans: planOf(PAGE) })).toEqual([scanned]);
    expect(judge({ small: page(3, 3), manyItems: page(3, 0) }, { plans: planOf(PAGE) })).toEqual([scanned]);
  });

  it.each([
    ["a WHERE", "SELECT id FROM shelf WHERE prose = ? LIMIT 1"],
    ["a HAVING", "SELECT id FROM shelf GROUP BY id HAVING max(prose) = ? LIMIT 1"],
  ])("blocks one filtered by %s, whose match may only happen to be the first row stored", (_label, text) => {
    const small = only({ text, rows: rows(1, { id: 1 }), meta: { rows_read: 1 } });
    const scan = engine
      .query<PlanStep, []>(`EXPLAIN QUERY PLAN ${text}`)
      .all()
      .find(({ detail }) => detail.startsWith("SCAN"))?.detail;
    expect(judge({ small }, { plans: planOf(text) })).toEqual([`op — scan:shelf: ${scan} — in: ${text}`]);
  });

  it("allows a page whose only WHERE is in a comment", () => {
    const text = "SELECT id FROM shelf /* no WHERE */ ORDER BY id LIMIT 1";
    expect(judge({ small: only({ text, rows: rows(1, { id: 1 }), meta: { rows_read: 1 } }) }, { plans: planOf(text) })).toEqual([]);
  });

  it.each([
    ["no LIMIT", "SELECT prose FROM shelf"],
    ["a LIMIT only inside a subquery", "SELECT prose FROM (SELECT prose FROM shelf LIMIT 9)"],
  ])("blocks a scan that returns every row it reads under %s", (_label, text) => {
    const small = only({ text, rows: rows(3), meta: { rows_read: 3 } });
    expect(judge({ small }, { plans: new Map([[text, [{ id: 1, parent: 0, detail: "SCAN shelf" }]]]) })).toEqual([
      `op — scan:shelf: SCAN shelf — in: ${text}`,
    ]);
  });
});

describe("sort", () => {
  it("allows an order an index already holds", () => {
    expect(judgePlan("SELECT name FROM shelf WHERE name > 'a' ORDER BY name")).toEqual([]);
  });

  it("blocks a temporary B-tree, unless it is declared", () => {
    const text = "SELECT id FROM shelf WHERE name = 'a' ORDER BY prose";
    expect(judgePlan(text)).toEqual([`op — sort: USE TEMP B-TREE FOR ORDER BY — in: ${text}`]);
    expect(judgePlan(text, { allow: { sort: "declared" } })).toEqual([]);
  });
});

describe("round-trips", () => {
  const calls = (count: number) => recording([sent()], count);

  it("allows a count that holds as rows and items grow", () => {
    expect(judge({ small: calls(3), manyItems: calls(3) })).toEqual([]);
  });

  it("blocks a count that grows with the rows", () => {
    expect(judge({ small: calls(1), large: calls(4) })).toEqual(["op — round-trips: 1 calls became 4 with more rows stored"]);
  });

  it("blocks a count that grows with the items", () => {
    expect(judge({ small: calls(1), manyItems: calls(9) })).toEqual(["op — round-trips: 1 calls became 9 with more items sent"]);
  });
});

describe("repeat", () => {
  const inCalls = (...calls: readonly number[]) =>
    recording(
      calls.map((call) => sent({ call })),
      9,
    );

  it("allows one text sent many times inside one batch", () => {
    expect(judge({ small: inCalls(1, 1, 1) })).toEqual([]);
  });

  it("allows one call of a text in each run, and two texts in two calls", () => {
    expect(judge({ small: inCalls(1), large: inCalls(2), manyItems: inCalls(3) })).toEqual([]);
    expect(judge({ small: recording([sent(), sent({ text: "SELECT 1", call: 2 })]) })).toEqual([]);
  });

  it("blocks one text sent in two calls of one run, counting calls and not statements", () => {
    expect(judge({ small: inCalls(1, 1, 2) })).toEqual([`op — repeat: sent in 2 calls of one run — in: ${TEXT}`]);
  });

  it("reports each repeated text once, by the most calls any run made of it", () => {
    const other = [sent({ text: "SELECT 1", call: 7 }), sent({ text: "SELECT 1", call: 8 })];
    const large = recording([...inCalls(1, 2, 3).statements, ...other], 9);
    expect(judge({ small: inCalls(1, 2), large, manyItems: inCalls(1, 2) })).toEqual([
      `op — repeat: sent in 3 calls of one run — in: ${TEXT}`,
      "op — repeat: sent in 2 calls of one run — in: SELECT 1",
    ]);
  });

  it("excuses a declared repeat", () => {
    expect(judge({ small: inCalls(1, 2) }, { budget: { allow: { repeat: "declared" } } })).toEqual([]);
  });
});

describe("unbounded", () => {
  const growing = (text: string) => ({ small: only({ text, rows: rows(1) }), large: only({ text, rows: rows(5) }) });

  it("allows rows that grow up to an outer LIMIT", () => {
    expect(judge(growing(`${TEXT} LIMIT ?`))).toEqual([]);
  });

  it("allows an outer LIMIT that follows a closed subquery", () => {
    expect(judge(growing("SELECT name FROM (SELECT name FROM shelf) LIMIT ?"))).toEqual([]);
  });

  it("allows a row count that holds", () => {
    expect(judge({ small: only({ rows: rows(5) }) })).toEqual([]);
  });

  it.each([
    ["no LIMIT", TEXT],
    ["a LIMIT only inside a subquery", "SELECT name FROM (SELECT name FROM shelf LIMIT 9)"],
    ["a negative LIMIT, which SQLite reads as none", "SELECT name FROM shelf LIMIT -1 OFFSET ?"],
    ["a LIMIT only in a string", "SELECT 'LIMIT' FROM shelf"],
    ["a LIMIT only in a comment", "SELECT name FROM shelf -- it's no LIMIT"],
  ])("blocks growth under %s", (_label, text) => {
    expect(judge(growing(text))).toEqual([`op — unbounded: 1 rows became 5 with more rows stored, and no outer LIMIT — in: ${text}`]);
  });

  it("excuses declared growth", () => {
    expect(judge(growing(TEXT), { budget: { allow: { unbounded: "declared" } } })).toEqual([]);
  });
});

describe("fields", () => {
  it.each([
    ["COUNT(*)", "SELECT COUNT(*) FROM shelf"],
    ["a product", "SELECT id * 2 FROM shelf"],
  ])("allows %s", (_label, text) => {
    expect(judge({ small: only({ text }) })).toEqual([]);
  });

  it.each([
    "SELECT * FROM shelf",
    "SELECT s.* FROM shelf s",
    'SELECT id, "s".* FROM shelf "s"',
    "DELETE FROM shelf RETURNING *",
    "SELECT /* c */ * FROM shelf",
  ])("blocks %s, unless it is declared", (text) => {
    expect(judge({ small: only({ text }) })).toEqual([`op — fields: selects * — in: ${text}`]);
    expect(judge({ small: only({ text }) }, { budget: { allow: { fields: "declared" } } })).toEqual([]);
  });

  it("allows a wide column on one row, and on a list where the case names none wide", () => {
    const list = only({ rows: rows(2, { prose: "p" }) });
    expect(judge({ small: only({ rows: rows(1, { prose: "p" }) }) })).toEqual([]);
    expect(
      evaluateQueryBudget({ operation: "op", budget: {}, maxBytes: 100, runs: { small: list, large: list }, plans: new Map([[TEXT, []]]) }),
    ).toEqual([]);
  });

  it("blocks a wide column on a list, unless that column is declared", () => {
    const small = only({ rows: rows(2, { prose: "p" }) });
    expect(judge({ small })).toEqual([`op — fields:prose: carries \`prose\` on every row of a list — in: ${TEXT}`]);
    expect(judge({ small }, { budget: { allow: { "fields:prose": "declared" } } })).toEqual([]);
  });

  it("does not let a declared column excuse a star", () => {
    const text = "SELECT * FROM shelf";
    expect(judge({ small: only({ text, rows: rows(2, { prose: "p" }) }) }, { budget: { allow: { "fields:prose": "declared" } } })).toEqual([
      `op — fields: selects * — in: ${text}`,
    ]);
  });
});

describe("bytes", () => {
  // `[{"name":"é"}]` is 15 bytes in UTF-8 and 14 characters.
  const small = only({ rows: [{ name: "é" }] });

  it("allows a result at the default cap, counted in UTF-8", () => {
    expect(judge({ small }, { maxBytes: 15 })).toEqual([]);
  });

  it("blocks a result one byte over it", () => {
    expect(judge({ small }, { maxBytes: 14 })).toEqual(["op — bytes: returned 15 bytes, over its 14"]);
  });

  it("judges against the budget's own cap where it states one, higher or lower than the default", () => {
    expect(judge({ small }, { maxBytes: 14, budget: { maxBytes: 15 } })).toEqual([]);
    expect(judge({ small }, { maxBytes: 100, budget: { maxBytes: 14 } })).toEqual(["op — bytes: returned 15 bytes, over its 14"]);
  });

  it("fails a cap raised over the default that the largest result does not need", () => {
    const unneeded = ["op — bytes: returned 15 bytes, within the declaration's 15, so it needs no cap — remove `maxBytes`"];
    expect(judge({ small }, { maxBytes: 15, budget: { maxBytes: 16 } })).toEqual(unneeded);
    expect(judge({ small: only({ rows: [] }), manyItems: small }, { maxBytes: 14, budget: { maxBytes: 16 } })).toEqual([]);
  });

  it("allows a cap that tightens the default or repeats it", () => {
    expect(judge({ small }, { maxBytes: 100, budget: { maxBytes: 15 } })).toEqual([]);
    expect(judge({ small }, { maxBytes: 100, budget: { maxBytes: 100 } })).toEqual([]);
  });
});

describe("an allowance's reason", () => {
  const small = only({ text: "SELECT * FROM shelf" });

  it.each([
    ["empty", ""],
    ["only spaces", "  "],
  ])("fails when it is %s, though the rule it names is broken", (_label, reason) => {
    expect(judge({ small }, { budget: { allow: { fields: reason } } })).toEqual([
      "op — fields: allowed with no reason — say why the violation stands",
    ]);
  });

  it("is not asked for when nothing violates the rule, whose entry is to be removed", () => {
    expect(judge({}, { budget: { allow: { fields: "" } } })).toEqual(["op — fields: allowed, but nothing violates it — remove the allowance"]);
  });

  it("excuses the rule when it says something", () => {
    expect(judge({ small }, { budget: { allow: { fields: "the reader uses every column" } } })).toEqual([]);
  });
});

describe.each([
  { rule: "rows-read", meta: "rows_read", cap: "maxRowsRead", noun: "read", verb: "read" },
  { rule: "rows-written", meta: "rows_written", cap: "maxRowsWritten", noun: "written", verb: "wrote" },
] as const)("$rule", ({ rule, meta, cap, noun, verb }) => {
  const costing = (...costs: readonly number[]) => recording(costs.map((cost, at) => sent({ text: `SELECT ${at}`, meta: { [meta]: cost } })));

  it("passes a flat cost with no cap, whatever its size", () => {
    expect(judge({ small: costing(90_000), manyItems: costing(90_000) })).toEqual([]);
  });

  it("passes a cost that falls as the rows grow, with no cap", () => {
    expect(judge({ small: costing(40), large: costing(2) })).toEqual([]);
  });

  it("fails a cost that grows with the rows and has no cap, naming the cap to declare", () => {
    expect(judge({ small: costing(2), large: costing(40) })).toEqual([
      `op — ${rule}: 2 rows ${noun} became 40 with more rows stored — declare \`${cap}\``,
    ]);
  });

  it("fails a cost that grows with the items and has no cap", () => {
    expect(judge({ small: costing(2), manyItems: costing(9) })).toEqual([
      `op — ${rule}: 2 rows ${noun} became 9 with more items sent — declare \`${cap}\``,
    ]);
  });

  it("judges the total of a run's statements, not any one of them", () => {
    expect(judge({ small: costing(3, 3), large: costing(3, 4) })).toEqual([
      `op — ${rule}: 6 rows ${noun} became 7 with more rows stored — declare \`${cap}\``,
    ]);
  });

  it("passes growth up to its cap, and fails the largest run one row over it", () => {
    const runs = { small: costing(2), large: costing(40), manyItems: costing(10) };
    expect(judge(runs, { budget: { [cap]: 40 } })).toEqual([]);
    expect(judge(runs, { budget: { [cap]: 39 } })).toEqual([`op — ${rule}: ${verb} 40 rows, over its 39`]);
  });

  it.each([
    ["at its cost", 5],
    ["below its cost", 4],
  ])("fails a cap on a cost that does not grow, %s, as unneeded alone", (_label, stated) => {
    expect(judge({ small: costing(5) }, { budget: { [cap]: stated } })).toEqual([
      `op — ${rule}: does not grow, so it needs no cap — remove \`${cap}\``,
    ]);
  });

  it("refuses to pass a statement the engine did not count", () => {
    const small = recording([{ ...sent(), meta: { ...sent().meta, [meta]: undefined } as RecordedStatement["meta"] }]);
    expect(() => judge({ small })).toThrow(`the engine reported no ${meta} for: ${TEXT}`);
  });
});

describe("an index seek whose rows read grow", () => {
  const COUNT = "SELECT COUNT(*) AS n FROM shelf WHERE name = 'a'";
  const counted = (rowsRead: number) => only({ text: COUNT, rows: [{ n: rowsRead }], meta: { rows_read: rowsRead } });

  it("fails on its rows read alone, since its plan is a search and it returns one row", () => {
    expect(judge({ small: counted(5), large: counted(200) }, { plans: planOf(COUNT) })).toEqual([
      "op — rows-read: 5 rows read became 200 with more rows stored — declare `maxRowsRead`",
    ]);
  });
});

describe("an operation that sent no statement", () => {
  const SILENT = "op — silent: a run sent no statement";
  const none = recording([]);

  it("fails once, however many of its runs were silent", () => {
    expect(judge({ small: none, manyItems: none })).toEqual([SILENT]);
  });

  it("fails where one run alone was silent, or its only call threw", () => {
    expect(judge({ large: none })).toEqual([SILENT]);
    expect(judge({ manyItems: none })).toEqual([SILENT]);
    expect(judge({ large: recording([], 1) })).toEqual([SILENT]);
  });
});

describe("an allowance", () => {
  it.each(["sort", "round-trips", "repeat", "unbounded", "fields", "scan:shelf", "fields:prose"] as const)(
    "of `%s` fails once nothing violates it",
    (allowance) => {
      expect(judge({}, { budget: { allow: { [allowance]: "declared" } } })).toEqual([
        `op — ${allowance}: allowed, but nothing violates it — remove the allowance`,
      ]);
    },
  );

  it("excuses its own rule and no other", () => {
    const small = recording([sent()], 1);
    const large = recording([sent(), sent({ call: 2 })], 2);
    expect(judge({ small, large }, { budget: { allow: { "round-trips": "declared" } } })).toEqual([
      `op — repeat: sent in 2 calls of one run — in: ${TEXT}`,
    ]);
  });

  it("cannot be of a cost, which takes a cap, at compile time", () => {
    const refused: QueryBudget[] = [
      // @ts-expect-error -- rows read are capped by `maxRowsRead`
      { allow: { "rows-read": "declared" } },
      // @ts-expect-error -- rows written are capped by `maxRowsWritten`
      { allow: { "rows-written": "declared" } },
      // @ts-expect-error -- a result's size is capped by `maxBytes`
      { allow: { bytes: "declared" } },
    ];
    expect(refused.length).toBe(3);
  });
});
