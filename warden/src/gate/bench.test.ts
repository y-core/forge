import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { DEFAULT_APPS_ROOT } from "../cli/bench";
import { WARDEN_ROOT } from "../paths";
import { SHARED } from "../search/aliases";
import { BENCH_SLACK, checkBenchFloor, recordBenchFloor } from "./bench";
import type { RetrievalQuestion } from "./retrieval.questions";

const ROOT = resolve(WARDEN_ROOT, "..");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const QUESTIONS: readonly RetrievalQuestion[] = [
  { question: "how many comments am I allowed to write", expect: ["canon:CODE_RULES.md#5a"], kind: "libs" },
  { question: "where does a new SSR component go", expect: ["project:docs/NAMESPACES.md#5b"], kind: "libs" },
  { question: "which terraform module provisions the vpc", expect: ["canon:CODE_RULES.md#1a"], kind: "libs" },
];

function baselineIn(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return join(dir, "retrieval-baseline.json");
}

const config = (baseline: string) => ({ root: ROOT, appsRoot: resolve(ROOT, DEFAULT_APPS_ROOT), questions: QUESTIONS, baseline });

/** A result file recording `top5` of `questions` on the search route, and a map route beside it. */
function record(file: string, questions: number, top5: number): void {
  const summary = [{ kind: "all", corpus: "all", source: "all", questions, top1: 0, top5 }];
  writeFileSync(file, JSON.stringify({ schema: 1, routes: { search: { summary, questions: [] }, map: { summary: [], questions: [] } } }), "utf-8");
}

function measured(file: string): number {
  recordBenchFloor(config(file));
  const parsed = JSON.parse(readFileSync(file, "utf-8")) as { routes: { search: { summary: { source: string; kind: string; top5: number }[] } } };
  return parsed.routes.search.summary.find((row) => row.kind === "all" && row.source === "all")?.top5 ?? -1;
}

describe("checkBenchFloor()", () => {
  it("fails where no result is recorded, naming the command that records one", () => {
    const file = baselineIn("warden-bench-none-");
    const result = checkBenchFloor(config(file));

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toBe(
      `no search result is recorded at ${file} — \`bun run verify --only warden:bench --fix\` records ${file}`,
    );
  });

  it("passes against its own record, and reports the bridges and canon documents it holds", () => {
    const file = baselineIn("warden-bench-own-");
    const top5 = measured(file);
    const result = checkBenchFloor(config(file));

    expect(result.ok).toBe(true);
    expect(result.summary).toStartWith(`search top-5 ${top5}/3, top-1 `);
    expect(result.summary).toMatch(/alias bridges live, (\d+)\/\1 canon documents reachable by a section title\.$/);
  });

  it(`holds top-5 recall to the recorded figure less ${BENCH_SLACK}, failing one question further`, () => {
    const file = baselineIn("warden-bench-floor-");
    const top5 = measured(file);

    record(file, 3, top5 + BENCH_SLACK);
    expect(checkBenchFloor(config(file)).ok).toBe(true);

    record(file, 3, top5 + BENCH_SLACK + 1);
    const result = checkBenchFloor(config(file));
    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toBe(
      `search top-5 recall fell to ${top5}/3, below the floor of ${top5 + 1} — ${top5 + BENCH_SLACK + 1} recorded`,
    );
  });

  it("fails a record over a different number of questions, which no floor can be read from", () => {
    const file = baselineIn("warden-bench-count-");
    record(file, 124, 0);

    expect(checkBenchFloor(config(file)).findings[0]?.message).toStartWith(`${file} records 124 questions and the set has 3 — `);
  });

  it("warns, never fails, when recall rose past the record, so the floor is raised", () => {
    const file = baselineIn("warden-bench-rose-");
    const top5 = measured(file);
    record(file, 3, top5 - 1);
    const result = checkBenchFloor(config(file));

    expect(result.ok).toBe(true);
    expect(result.findings.find((finding) => finding.message.startsWith("search top-5 recall rose"))?.level).toBe("warn");
  });
});

/** A canon of six identical documents, so the last by id ranks sixth for its own title, and one carrying every shared bridge target but `TSDoc`. */
function crowdedCanon(): { root: string; canonRoot: string } {
  const root = mkdtempSync(join(tmpdir(), "warden-bench-crowded-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "crowded" }), "utf-8");
  const canonRoot = join(root, "canon");
  mkdirSync(join(canonRoot, "shared"), { recursive: true });
  const doc = (name: string, heading: string, body: string) =>
    writeFileSync(
      join(canonRoot, "shared", `${name}.md`),
      `---\ntitle: ${heading}\ndescription: "${heading}."\n---\n\n## 1. ${heading}\n\n${body}\n`,
      "utf-8",
    );
  for (const name of ["ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO", "FOXTROT"]) doc(name, "Crowded Heading", "Every heading here is the same.");
  doc(
    "BRIDGES",
    "Bridge Targets",
    [...SHARED.values()]
      .flat()
      .filter((target) => target !== "TSDoc")
      .join(" "),
  );
  return { root, canonRoot };
}

describe("checkBenchFloor() over a crowded canon", () => {
  const crowded = (canonHome: boolean) => {
    const { root, canonRoot } = crowdedCanon();
    const questions: readonly RetrievalQuestion[] = [{ question: "crowded heading", expect: ["canon:ALPHA.md#1"], kind: "libs" }];
    const result = checkBenchFloor({ root, appsRoot: root, canonRoot, questions, baseline: "retrieval-baseline.json", canonHome });
    return result.findings.filter((finding) => finding.file !== "retrieval-baseline.json");
  };

  it("fails a dead alias bridge where this repository owns the alias table, and fails the document its own title cannot reach", () => {
    expect(crowded(true).map(({ level, message }) => ({ level, message }))).toEqual([
      { level: "fail", message: "alias bridge libs: `comment` → `TSDoc` reaches no chunk" },
      { level: "fail", message: "libs: canon:FOXTROT.md has no section in the top 5 for its own title" },
    ]);
  });

  it("only warns on a dead alias bridge in a repository that does not own the alias table", () => {
    expect(crowded(false).map(({ level, message }) => ({ level, message }))).toEqual([
      { level: "warn", message: "alias bridge libs: `comment` → `TSDoc` reaches no chunk" },
      { level: "fail", message: "libs: canon:FOXTROT.md has no section in the top 5 for its own title" },
    ]);
  });
});

describe("recordBenchFloor()", () => {
  it("keeps the other routes the file records", () => {
    const file = baselineIn("warden-bench-keep-");
    record(file, 3, 0);
    recordBenchFloor(config(file));

    expect(Object.keys((JSON.parse(readFileSync(file, "utf-8")) as { routes: object }).routes).sort()).toEqual(["map", "search"]);
  });

  it("refuses to record a result below the floor of a comparable record", () => {
    const file = baselineIn("warden-bench-lower-");
    record(file, 3, 3 + BENCH_SLACK + 1);

    expect(() => recordBenchFloor(config(file))).toThrow("below the floor");
  });
});
