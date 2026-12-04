import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SpawnOutcome, SpawnSync } from "../../cli/types";
import { MAP_SEARCH_TOOLS, MAP_TOOLS, mapPrompt, parsePicks, runMapBench, sessionPicks } from "./bench";
import { MAP_TRANSCRIPT } from "./bench.fixture";
import { removeAll } from "./task.fixture";
import type { EvalEnv } from "./types";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-eval-bench-"));
  roots.push(root);
  return root;
}

function writeTranscript(projectsDir: string, sessionId: string, lines: readonly string[]): string {
  const dir = join(projectsDir, "-tree");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`, "utf-8");
  return file;
}

function argAfter(args: readonly string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? "";
}

const PLAN = {
  appsRoot: "/checkout/tests/evals/consumer-base",
  questions: [
    { question: "where does a guard on a route go", kind: "apps" },
    { question: "where does a new SSR component go", kind: "libs" },
  ],
};

interface Call {
  command: string;
  args: string[];
  cwd: string | undefined;
}

function env(root: string, spawn: SpawnSync): EvalEnv {
  return {
    checkout: "/checkout",
    evalsDir: "/checkout/tests/evals",
    treesDir: join(root, "trees"),
    cacheDir: join(root, "cache"),
    projectsDir: join(root, "projects"),
    claudeJson: join(root, "claude.json"),
    spawn,
    log: () => {},
  };
}

/** A spawner playing `claude` and `bun warden bench`, each session answering with the fixture transcript. */
function benchWorld(root: string): { env: EvalEnv; calls: Call[] } {
  const calls: Call[] = [];
  const spawn: SpawnSync = (command, args, options): SpawnOutcome => {
    calls.push({ command, args, cwd: options.cwd });
    if (command === "claude" && args[0] === "--version") return { status: 0, stdout: "2.1.400 (Claude Code)\n" };
    if (command === "claude") {
      writeTranscript(join(root, "projects"), argAfter(args, "--session-id"), MAP_TRANSCRIPT);
      return { status: 0, stdout: JSON.stringify({ result: "" }) };
    }
    if (args.includes("--questions")) return { status: 0, stdout: JSON.stringify(PLAN) };
    return { status: 0, stdout: "# bench map — scored\n" };
  };
  return { env: env(root, spawn), calls };
}

describe("parsePicks()", () => {
  it("returns every chunk id a reply names, in order and once each, without the punctuation around it", () => {
    expect(parsePicks("1. `canon:CODE_RULES.md#5a`.\n2. project:docs/NAMESPACES.md#5b, and canon:CODE_RULES.md#5a again")).toEqual([
      "canon:CODE_RULES.md#5a",
      "project:docs/NAMESPACES.md#5b",
    ]);
  });

  it("keeps a heading slug whole, tildes and hyphens included", () => {
    expect(parsePicks("dependency:forge/src/router/README.md#~typing-a-helper-from-a-route-s-params")).toEqual([
      "dependency:forge/src/router/README.md#~typing-a-helper-from-a-route-s-params",
    ]);
  });

  it("finds nothing in a reply that names no section", () => {
    expect(parsePicks("none")).toEqual([]);
  });
});

describe("sessionPicks()", () => {
  it("takes the picks from the final answer alone, and the reads from every knowledge_read", () => {
    const main = writeTranscript(join(scratch(), "projects"), "s-1", MAP_TRANSCRIPT);
    expect(sessionPicks({ main, subagents: [] })).toEqual({
      picks: [
        "canon:APP_ARCHITECTURE.md#5a",
        "dependency:forge/src/router/README.md#~typing-a-helper-from-a-route-s-params",
        "project:docs/NAMESPACES.md#5b",
        "canon:APP_ARCHITECTURE.md#2a",
      ],
      reads: [
        "canon:APP_ARCHITECTURE.md#2a",
        "canon:APP_ARCHITECTURE.md#5a",
        "dependency:forge/src/router/README.md#~typing-a-helper-from-a-route-s-params",
      ],
    });
  });
});

describe("mapPrompt()", () => {
  it("states the question last and sends the session to the map rather than listing documents", () => {
    const prompt = mapPrompt("where does a guard on a route go");
    expect(prompt).toContain("Start from knowledge_map");
    expect(prompt.endsWith("Question: where does a guard on a route go")).toBe(true);
    expect(prompt).not.toContain("Documents:");
    expect(prompt).not.toContain("knowledge_search");
  });

  it("sends a session with search to the map first, and to search for what the map does not show", () => {
    const prompt = mapPrompt("where does a guard on a route go", true);
    expect(prompt).toContain("Start from knowledge_map");
    expect(prompt).toContain("use knowledge_search for what the map does not show");
    expect(prompt.endsWith("Question: where does a guard on a route go")).toBe(true);
  });
});

describe("runMapBench()", () => {
  it("refuses with a message naming the claude CLI and the network when no claude can run", () => {
    const failing: SpawnSync = () => ({ status: null, error: new Error("spawnSync claude ENOENT"), stdout: "", stderr: "" });
    expect(() => runMapBench(env(scratch(), failing), { model: "opus", timeoutMinutes: 1 })).toThrow(
      /needs the `claude` CLI on PATH and network access/,
    );
  });

  it("runs each session in its own tree, restricted to the map and read, under a warden serving that tree", () => {
    const root = scratch();
    const world = benchWorld(root);
    runMapBench(world.env, { model: "opus", timeoutMinutes: 1 });
    const sessions = world.calls.filter((call) => call.command === "claude" && call.args[0] === "-p");
    expect(sessions.map((call) => call.cwd)).toEqual([PLAN.appsRoot, "/checkout"]);
    for (const session of sessions) {
      expect(argAfter(session.args, "--tools")).toBe("");
      expect(argAfter(session.args, "--allowedTools")).toBe(MAP_TOOLS.join(","));
      expect(argAfter(session.args, "--disallowedTools")).toContain("mcp__warden__knowledge_search");
    }
    const apps = JSON.parse(readFileSync(argAfter(sessions[0]?.args ?? [], "--mcp-config"), "utf-8")) as {
      mcpServers: { warden: { args: string[] } };
    };
    expect(apps.mcpServers.warden.args.slice(1)).toEqual(["serve", "--root", PLAN.appsRoot, "--kind", "apps", "--dependency"]);
  });

  it("adds knowledge_search to each session with `search`, and records the tool set beside its picks", () => {
    const root = scratch();
    const world = benchWorld(root);
    runMapBench(world.env, { model: "opus", timeoutMinutes: 1, search: true });
    const sessions = world.calls.filter((call) => call.command === "claude" && call.args[0] === "-p");
    for (const session of sessions) {
      expect(argAfter(session.args, "--allowedTools")).toBe(MAP_SEARCH_TOOLS.join(","));
      expect(argAfter(session.args, "--disallowedTools")).not.toContain("knowledge_search");
      expect(argAfter(session.args, "-p")).toContain("use knowledge_search");
    }
    const picksFile = argAfter(world.calls.at(-1)?.args ?? [], "--picks");
    expect(picksFile.endsWith("map-search-picks.json")).toBe(true);
    expect((JSON.parse(readFileSync(picksFile, "utf-8")) as { tools: string[] }).tools).toEqual([...MAP_SEARCH_TOOLS]);
  });

  it("records each question's picks and reads, and hands the file to warden bench to score", () => {
    const root = scratch();
    const world = benchWorld(root);
    expect(runMapBench(world.env, { model: "opus", timeoutMinutes: 1, limit: 1, json: true })).toBe("# bench map — scored\n");
    const score = world.calls.at(-1)?.args ?? [];
    expect(score.slice(1, 4)).toEqual(["bench", "--route", "map"]);
    expect(score.at(-1)).toBe("--json");
    const recorded = JSON.parse(readFileSync(argAfter(score, "--picks"), "utf-8")) as {
      claudeVersion: string;
      picks: { question: string; picks: string[]; reads: string[] }[];
    };
    expect(recorded.claudeVersion).toBe("2.1.400 (Claude Code)");
    expect(recorded.picks.map((entry) => entry.question)).toEqual(["where does a guard on a route go"]);
    expect(recorded.picks[0]?.picks[0]).toBe("canon:APP_ARCHITECTURE.md#5a");
    expect(recorded.picks[0]?.reads).toHaveLength(3);
  });
});
