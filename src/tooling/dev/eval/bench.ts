import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { v } from "../../../validation/mod";
import { claudeVersion, runSession } from "./run";
import { step } from "./scaffold";
import { findTranscripts, lastReplyText, readSessionMetrics } from "./transcript";
import type { EvalEnv, MapBenchOptions, SessionPicks, TranscriptPaths } from "./types";

/** The only tools a map-route session may call: map the corpus, then read a section of it. */
export const MAP_TOOLS: readonly string[] = ["mcp__warden__knowledge_map", "mcp__warden__knowledge_read"];

/** The map route's other tool set, the lookup tools an agent is actually given: the map, search for what it does not show, and read. */
export const MAP_SEARCH_TOOLS: readonly string[] = ["mcp__warden__knowledge_map", "mcp__warden__knowledge_search", "mcp__warden__knowledge_read"];

const WARDEN_BIN = "warden/src/bin.ts";

const CHUNK_ID = /\b(?:canon|project|dependency):[\w./-]+#[\w~-]+/g;

const KindSchema = v.picklist(["libs", "apps"]);

const PlanSchema = v.object({ appsRoot: v.string(), questions: v.array(v.object({ question: v.string(), kind: KindSchema })) });

type Plan = v.InferOutput<typeof PlanSchema>;

/** The chunk ids a reply names, in the order it names them, each once. */
export function parsePicks(reply: string): string[] {
  return [...new Set(reply.match(CHUNK_ID) ?? [])];
}

/** The ids a session's final answer named and the ids it read, from its transcripts. */
export function sessionPicks(paths: TranscriptPaths): SessionPicks {
  return { picks: parsePicks(lastReplyText(paths)), reads: readSessionMetrics(paths).docReads.chunks };
}

const START = {
  map: "Start from knowledge_map, which lists every document, to choose sections, and knowledge_read to check them; you have no other tool.",
  search:
    "Start from knowledge_map, which lists every document, to choose sections; use knowledge_search for what the map does not show, and knowledge_read to check them; you have no other tool.",
};

/** The prompt one map-route session answers: the question, and where to start looking for it, with search beside the map when `search`. */
export function mapPrompt(question: string, search = false): string {
  return [
    "Find the sections of this repository's governing documents that answer the question below.",
    search ? START.search : START.map,
    'Reply with the chunk ids that answer it, best first, one per line, at most five, and nothing else. If none does, reply "none".',
    "",
    `Question: ${question}`,
  ].join("\n");
}

function readPlan(env: EvalEnv): Plan {
  const stdout = step("bun", [WARDEN_BIN, "bench", "--questions"], env.checkout, env.spawn);
  try {
    return v.parse(PlanSchema, JSON.parse(stdout));
  } catch (error) {
    throw new Error(`\`warden bench --questions\` printed no question plan: ${JSON.stringify(stdout.slice(0, 200))}`, { cause: error });
  }
}

function writeJson(path: string, value: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
  return path;
}

function mcpConfig(env: EvalEnv, kind: "libs" | "apps", appsRoot: string): string {
  const serve =
    kind === "libs" ? ["serve", "--root", env.checkout, "--kind", "libs"] : ["serve", "--root", appsRoot, "--kind", "apps", "--dependency"];
  const config = { mcpServers: { warden: { type: "stdio", command: "bun", args: [join(env.checkout, WARDEN_BIN), ...serve] } } };
  return writeJson(join(env.treesDir, "bench", `mcp-${kind}.json`), config);
}

function preflight(env: EvalEnv): string {
  try {
    return claudeVersion(env);
  } catch (error) {
    throw new Error(
      "the map route runs one claude session per question, so it needs the `claude` CLI on PATH and network access to the model; neither is available here",
      { cause: error },
    );
  }
}

/** Runs one restricted session per question, records what each picked, and has `warden bench` score the picks. */
export function runMapBench(env: EvalEnv, options: MapBenchOptions): string {
  const version = preflight(env);
  const plan = readPlan(env);
  const configs = { libs: mcpConfig(env, "libs", plan.appsRoot), apps: mcpConfig(env, "apps", plan.appsRoot) };
  const asked = plan.questions.slice(0, options.limit ?? plan.questions.length);
  const search = options.search === true;
  const tools = search ? MAP_SEARCH_TOOLS : MAP_TOOLS;
  const picks = asked.map(({ question, kind }, index) => {
    env.log(`map ${index + 1} of ${asked.length}: ${question}`);
    const tree = kind === "libs" ? env.checkout : plan.appsRoot;
    const prompt = mapPrompt(question, search);
    const outcome = runSession({ ...env, session: { kind: "print" } }, tree, prompt, {
      model: options.model,
      mcpConfig: configs[kind],
      timeoutMinutes: options.timeoutMinutes,
      onlyTools: tools,
    });
    const paths = findTranscripts(outcome.sessionId, env.projectsDir);
    return { question, kind, sessionId: outcome.sessionId, ...(paths === undefined ? { picks: [], reads: [] } : sessionPicks(paths)) };
  });
  const file = writeJson(join(env.cacheDir, "bench", search ? "map-search-picks.json" : "map-picks.json"), {
    model: options.model,
    claudeVersion: version,
    tools,
    picks,
  });
  env.log(`wrote ${file}`);
  return step(
    "bun",
    [WARDEN_BIN, "bench", "--route", "map", "--picks", file, ...(options.json === true ? ["--json"] : [])],
    env.checkout,
    env.spawn,
  );
}
