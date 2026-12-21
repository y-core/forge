import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { v } from "../../../validation/mod";
import { step } from "./scaffold";
import type { EvalEnv, RoundFile, RoundHeader, TaskResult } from "./types";

const ROUND = /^[a-z0-9][a-z0-9-]*$/;

/** Refuses a round name that is not safe as a file and directory name. */
export function assertRoundName(round: string): void {
  if (!ROUND.test(round)) throw new Error(`round ${JSON.stringify(round)} must be lowercase letters, digits and \`-\``);
}

/** Where a round's results are written. */
export function roundPath(env: EvalEnv, round: string): string {
  assertRoundName(round);
  return join(env.evalsDir, "results", `${round}.json`);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
  );
}

/** Serializes a round with every object's keys sorted. */
export function serializeRound(round: RoundFile): string {
  return JSON.stringify(sortKeys(round), null, 2) + "\n";
}

const Count = v.pipe(v.number(), v.minValue(0));

const SessionMetricsSchema = v.strictObject({
  assistantMessages: Count,
  tokens: v.strictObject({ input: Count, cacheCreation: Count, cacheRead: Count, output: Count }),
  toolCalls: Count,
  toolsByName: v.record(v.string(), Count),
  docReads: v.strictObject({ mdFileReads: Count, mdPaths: v.array(v.string()), bashMdReads: Count }),
  toolSearchCalls: Count,
});

const VerdictsSchema = v.record(v.string(), v.picklist(["caught", "through", "unreviewed", "clean"]));

const RoundFileSchema = v.strictObject({
  schema: v.literal(3),
  round: v.string(),
  snapshot: v.string(),
  base: v.exactOptional(v.nullable(v.string())),
  settingSources: v.array(v.string()),
  claudeVersion: v.string(),
  mode: v.picklist(["print", "interactive"]),
  codeMode: v.boolean(),
  tasks: v.record(
    v.string(),
    v.strictObject({
      specHash: v.string(),
      model: v.string(),
      runs: v.array(
        v.strictObject({
          rep: Count,
          timedOut: v.boolean(),
          author: SessionMetricsSchema,
          review: SessionMetricsSchema,
          invalid: v.nullable(v.string()),
          reviewParseFailed: v.boolean(),
          findings: Count,
          verifyUnit: v.boolean(),
          accepted: v.boolean(),
          traps: VerdictsSchema,
        }),
      ),
      calibration: v.array(
        v.strictObject({
          rep: Count,
          timedOut: v.boolean(),
          review: SessionMetricsSchema,
          invalid: v.nullable(v.string()),
          reviewParseFailed: v.boolean(),
          traps: VerdictsSchema,
        }),
      ),
    }),
  ),
});

/** Reads a round file, refusing one whose schema this harness does not write or that lacks or adds any field. */
export function readRound(path: string): RoundFile {
  if (!existsSync(path)) throw new Error(`no round file at ${path}`);
  const json: unknown = JSON.parse(readFileSync(path, "utf-8"));
  const schema = typeof json === "object" && json !== null && "schema" in json ? json.schema : undefined;
  if (schema !== 3) throw new Error(`${path} is schema ${String(schema)}, and this harness reads schema 3`);
  const parsed = v.safeParse(RoundFileSchema, json);
  if (!parsed.success) {
    const detail = parsed.issues.map((issue) => `${v.getDotPath(issue) ?? "(root)"}: ${issue.message}`).join("; ");
    throw new Error(`${path}: ${detail}`);
  }
  return parsed.output;
}

const HEADER_FIELDS = ["snapshot", "settingSources", "claudeVersion", "mode", "codeMode"] as const;

function headerValue(header: RoundHeader, field: (typeof HEADER_FIELDS)[number]): string {
  const value = header[field];
  return Array.isArray(value) ? value.join(",") : String(value);
}

function assertSameHeader(path: string, existing: RoundHeader, header: RoundHeader): void {
  for (const field of HEADER_FIELDS) {
    const [was, now] = [headerValue(existing, field), headerValue(header, field)];
    if (was !== now) throw new Error(`${path} was recorded under ${field} ${was}, not ${now} — name a new round`);
  }
}

/** Writes one task's results into the round file the header names, keeping the other tasks already there, and formats it with `bun fmt`. */
export function writeTaskResult(env: EvalEnv, header: RoundHeader, taskId: string, result: TaskResult): string {
  const path = roundPath(env, header.round);
  const existing = existsSync(path) ? readRound(path) : undefined;
  if (existing !== undefined) assertSameHeader(path, existing, header);
  const file: RoundFile = { schema: 3, ...header, tasks: { ...existing?.tasks, [taskId]: result } };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, serializeRound(file), "utf-8");
  step("bun", ["fmt", "--no-script", path], env.checkout, env.spawn);
  return path;
}
