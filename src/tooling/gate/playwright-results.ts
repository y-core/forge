import { stripAnsi } from "../term/ansi";
import type { StepResults, TestFailure } from "./types";

const ERROR_MAX = 240;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function filterObjects(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function coerceText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function summarizeFirstLine(message: string): string {
  const line =
    stripAnsi(message)
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line;
}

function findFirstError(results: readonly Json[]): string {
  for (const result of results) {
    const error = isObject(result.error) ? result.error : filterObjects(result.errors)[0];
    const line = summarizeFirstLine(coerceText(error?.message));
    if (line !== "") return line;
  }
  return "";
}

function collect(suite: Json, titles: readonly string[], out: { ran: number; failures: TestFailure[] }): void {
  for (const spec of filterObjects(suite.specs)) {
    for (const test of filterObjects(spec.tests)) {
      const results = filterObjects(test.results);
      out.ran += results.length;
      if (test.status !== "unexpected") continue;
      out.failures.push({
        engine: coerceText(test.projectName),
        spec: coerceText(spec.file),
        title: [...titles, coerceText(spec.title)].join(" › "),
        error: findFirstError(results),
      });
    }
  }
  for (const child of filterObjects(suite.suites)) collect(child, [...titles, coerceText(child.title)], out);
}

/** The failing tests a Playwright JSON report records, or `undefined` when it is unreadable or records no test result — the run never got past `webServer` or `globalSetup`. @internal */
export function readPlaywrightResults(json: string): readonly TestFailure[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isObject(parsed)) return undefined;
  const out = { ran: 0, failures: [] as TestFailure[] };
  // A top-level suite is a file, whose title only repeats the spec path.
  for (const file of filterObjects(parsed.suites)) collect(file, [], out);
  return out.ran === 0 ? undefined : out.failures;
}

/** The browser rows' results: Playwright's JSON reporter beside the console's `failures`, which prints only failing tests and the summary. @internal */
export const PLAYWRIGHT_RESULTS: StepResults = {
  args: ["--reporter=failures,json"],
  env: "PLAYWRIGHT_JSON_OUTPUT_FILE",
  read: readPlaywrightResults,
};
