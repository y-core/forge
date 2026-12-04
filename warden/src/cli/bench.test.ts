import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { execute } from "../../../src/tooling/cli/execute";
import type { CliIO } from "../../../src/tooling/cli/types";
import type { RetrievalQuestion } from "../gate/retrieval.questions";
import { WARDEN_ROOT } from "../paths";
import {
  type BenchReport,
  benchRecord,
  benchSearch,
  corpusOf,
  DEFAULT_APPS_ROOT,
  parseRecordedPicks,
  questionPlan,
  rankOf,
  renderBench,
  rollup,
  scoreMap,
} from "./bench";
import { createWardenCommands } from "./commands";

const ROOT = resolve(WARDEN_ROOT, "..");
const OPTIONS = { root: ROOT, appsRoot: resolve(ROOT, DEFAULT_APPS_ROOT) };

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const QUESTIONS: readonly RetrievalQuestion[] = [
  { question: "where does a new SSR component go", expect: ["project:docs/NAMESPACES.md#5b"], kind: "libs", source: "blind" },
  { question: "how many comments am I allowed to write", expect: ["canon:CODE_RULES.md#5a"], kind: "libs", source: "trap" },
  { question: "which terraform module provisions the vpc", expect: ["canon:CODE_RULES.md#1a"], kind: "libs", source: "starter" },
  {
    question: "should cors be applied to the whole app or only the api paths",
    expect: ["dependency:forge/SECURITY_HARDENING.md#3a"],
    kind: "apps",
    source: "cited",
    from: "bug-000000-1",
  },
];

function report(ranks: readonly (number | null)[]): BenchReport {
  return {
    route: "search",
    questions: QUESTIONS.map((question, index) => ({
      question: question.question,
      kind: question.kind,
      ...(question.source === undefined ? {} : { source: question.source }),
      corpus: corpusOf(question),
      expect: question.expect,
      rank: ranks[index] ?? null,
      picks: [],
    })),
  };
}

async function warden(...argv: string[]): Promise<{ out: string; err: string[]; code: number | null }> {
  const err: string[] = [];
  let out = "";
  let code: number | null = null;
  const io: CliIO = {
    stdout: (message) => {
      out += message;
    },
    stderr: (message) => err.push(message),
    exit: ((status: number) => {
      code = status;
    }) as CliIO["exit"],
  };
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => {
    out += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    await execute(createWardenCommands(), argv, io);
  } finally {
    process.stdout.write = write;
  }
  return { out, err, code };
}

describe("rankOf()", () => {
  it("ranks the first pick that any expected id matches, 1-indexed", () => {
    expect(rankOf(["b", "c"], ["a", "c", "b"])).toBe(2);
  });

  it("answers null when nothing expected was picked", () => {
    expect(rankOf(["z"], ["a", "b"])).toBeNull();
  });
});

describe("corpusOf()", () => {
  it("counts a question under its primary answer's corpus, whatever a second answer's is", () => {
    expect(corpusOf({ question: "q", expect: ["dependency:forge/X.md#1", "canon:Y.md#2"], kind: "apps", source: "blind" })).toBe("dependency");
  });

  it("raises on a primary id it cannot parse, rather than counting the question nowhere", () => {
    expect(() => corpusOf({ question: "q", expect: ["X.md#1"], kind: "libs", source: "blind" })).toThrow(/no parseable chunk id/);
  });
});

describe("rollup()", () => {
  it("counts top-1 and top-5 per tree and corpus, per source, and overall, in a fixed order", () => {
    const rows = rollup(report([1, 4, null, 6]));
    expect(rows.map((row) => [row.kind, row.corpus, row.source, row.questions, row.top1, row.top5])).toEqual([
      ["libs", "canon", "all", 2, 0, 1],
      ["libs", "project", "all", 1, 1, 1],
      ["libs", "all", "all", 3, 1, 2],
      ["apps", "dependency", "all", 1, 0, 0],
      ["apps", "all", "all", 1, 0, 0],
      ["all", "all", "starter", 1, 0, 0],
      ["all", "all", "trap", 1, 0, 1],
      ["all", "all", "blind", 1, 1, 1],
      ["all", "all", "cited", 1, 0, 0],
      ["all", "all", "all", 4, 1, 2],
    ]);
  });
});

describe("renderBench()", () => {
  it("prints the rollup and one line per question, a miss spelt as such", () => {
    const text = renderBench(report([1, 4, null, 6]));
    expect(text.split("\n")[0]).toBe("# bench search — 4 questions");
    expect(text).toContain("all   all         all      1/4 0.250     2/4 0.500\n");
    expect(text).toContain('miss starter libs canon      "which terraform module provisions the vpc" → -\n');
  });

  it("marks whether a model route read an expected section", () => {
    const text = renderBench(
      scoreMap([{ question: QUESTIONS[0]?.question ?? "", kind: "libs", picks: ["x"], reads: ["project:docs/NAMESPACES.md#5b"] }], QUESTIONS),
    );
    expect(text).toContain('"where does a new SSR component go" → x read\n');
  });
});

describe("benchRecord()", () => {
  it("keys the result by route and keeps the top five picks of each question", () => {
    const base = report([1, null, null, null]);
    const record = benchRecord({ ...base, questions: base.questions.map((entry) => ({ ...entry, picks: ["a", "b", "c", "d", "e", "f"] })) });
    expect(Object.keys(record.routes)).toEqual(["search"]);
    expect(record.routes.search?.questions[0]?.picks).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("scoreMap()", () => {
  it("scores only the questions the picks file records, so a partial run is not counted as misses", () => {
    const scored = scoreMap([{ question: QUESTIONS[1]?.question ?? "", kind: "libs", picks: ["canon:CODE_RULES.md#5a"], reads: [] }], QUESTIONS);
    expect(scored.questions.map((entry) => [entry.question, entry.rank])).toEqual([["how many comments am I allowed to write", 1]]);
  });

  it("matches a recorded question by its tree as well as its wording", () => {
    expect(scoreMap([{ question: QUESTIONS[1]?.question ?? "", kind: "apps", picks: [], reads: [] }], QUESTIONS).questions).toEqual([]);
  });
});

describe("parseRecordedPicks()", () => {
  it("reads the picks array a model route wrote", () => {
    expect(parseRecordedPicks('{"model":"opus","picks":[{"question":"q","kind":"libs","picks":["a"],"reads":[]}]}')).toEqual([
      { question: "q", kind: "libs", picks: ["a"], reads: [] },
    ]);
  });

  it("refuses text that is not JSON", () => {
    expect(() => parseRecordedPicks("{")).toThrow(/not JSON/);
  });

  it("refuses an entry of any other shape, rather than scoring it as a miss", () => {
    expect(() => parseRecordedPicks('{"picks":[{"question":"q","kind":"both","picks":[],"reads":[]}]}')).toThrow(/no `picks` array/);
  });
});

describe("benchSearch()", () => {
  it("ranks each question against an index of its own tree, the apps one reading the library as a dependency", () => {
    const [ssr, comments, terraform, cors] = benchSearch({ ...OPTIONS, questions: QUESTIONS }).questions;
    for (const answered of [ssr, cors]) expect(answered?.rank ?? Infinity).toBeLessThanOrEqual(5);
    expect(comments?.picks).toHaveLength(10);
    expect(terraform?.rank).toBeNull();
    expect(cors?.picks.some((id) => id.startsWith("dependency:forge/"))).toBe(true);
  });

  it("answers identically on a second run", () => {
    expect(benchSearch({ ...OPTIONS, questions: QUESTIONS })).toEqual(benchSearch({ ...OPTIONS, questions: QUESTIONS }));
  });

  it("refuses an apps root that holds no application", () => {
    const empty = mkdtempSync(join(tmpdir(), "warden-bench-"));
    roots.push(empty);
    expect(() => benchSearch({ root: ROOT, appsRoot: empty, questions: QUESTIONS })).toThrow(/no application at/);
  });
});

describe("questionPlan()", () => {
  it("lists every question with its tree, and the application an apps question is asked in", () => {
    const plan = questionPlan({ ...OPTIONS, questions: QUESTIONS });
    expect(plan.questions).toHaveLength(4);
    expect(plan.appsRoot).toBe(OPTIONS.appsRoot);
    expect(Object.keys(plan)).toEqual(["appsRoot", "questions"]);
  });
});

describe("warden bench", () => {
  it("refuses the map route without a picks file, naming the command that records one", async () => {
    const run = await warden("bench", "--root", ROOT, "--route", "map");
    expect(run.code).toBe(1);
    expect(run.err.join("\n")).toContain("bun run eval bench");
  });

  it("refuses a route it does not know", async () => {
    const run = await warden("bench", "--root", ROOT, "--route", "grep");
    expect(run.err.join("\n")).toContain("--route must be search or map");
  });

  it("scores a picks file on the map route", async () => {
    const dir = mkdtempSync(join(tmpdir(), "warden-bench-"));
    roots.push(dir);
    const file = join(dir, "picks.json");
    writeFileSync(
      file,
      JSON.stringify({ picks: [{ question: "where does a guard on a route go", kind: "apps", picks: ["canon:BOUNDARIES.md#2b"], reads: [] }] }),
    );
    const run = await warden("bench", "--root", ROOT, "--route", "map", "--picks", file, "--json");
    const record = JSON.parse(run.out) as { routes: { map: { questions: { rank: number }[] } } };
    expect(record.routes.map.questions.map((entry) => entry.rank)).toEqual([1]);
  });
});
