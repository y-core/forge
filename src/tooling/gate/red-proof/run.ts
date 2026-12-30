import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { ALTERATION_VAR, RUN_VAR } from "./preload";
import { killStrays } from "./scratch";
import type { AlterationRequest, NoticingTest, TestFileOutcome, TestRunner } from "./types";

const preloadPath = fileURLToPath(new URL("preload.ts", import.meta.url));

const SUITE_OR_CASE =
  /<testsuite name="(?<suite>[^"]*)"|<\/testsuite>|<testcase name="(?<name>[^"]*)"[^>]*? file="(?<file>[^"]*)"[^>]*?(?:\/>|>(?<body>[\s\S]*?)<\/testcase>)/g;

const ERROR_OUTSIDE_A_TEST = "(unhandled error)";

// The second is what Bun calls a hook that failed.
const NOT_A_TEST = new Set([ERROR_OUTSIDE_A_TEST, "(unnamed)"]);

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#9": "\t", "#10": "\n", "#13": "\r" };

const TEST_TIMEOUT_MS = 30_000;

const DRAIN_MS = 500;

/** Runs `argv` in its own process group and kills whatever the group still runs when it exits or `signal` aborts; the code is `null` when it was killed, and `stopped` says whether `signal` had aborted by then. @internal */
export function runGroup(
  argv: readonly [string, ...string[]],
  options: { cwd: string; env: Record<string, string | undefined>; signal: AbortSignal },
): Promise<{ code: number | null; output: string; stopped: boolean }> {
  return new Promise((settle, reject) => {
    const [bin, ...args] = argv;
    const child = spawn(bin, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let stopped = false;
    const collect = (): ((chunk: unknown) => void) => {
      const decoder = new TextDecoder();
      return (chunk) => {
        output += decoder.decode(chunk as Uint8Array, { stream: true });
      };
    };
    const kill = (): void => {
      try {
        process.kill(-Number(child.pid), "SIGKILL");
      } catch {
        // The group already ended, or never started.
      }
    };
    child.stdout?.on("data", collect());
    child.stderr?.on("data", collect());
    child.on("error", reject);
    // On `exit`, because `close` waits for every process that holds the output pipes.
    child.on("exit", (code) => {
      stopped = options.signal.aborted;
      kill();
      // The id may name another process by the time a later abort arrives.
      options.signal.removeEventListener("abort", kill);
      // A process that left the group can hold the pipes open for as long as it lives.
      setTimeout(() => settle({ code, output, stopped }), DRAIN_MS);
    });
    child.on("close", (code) => settle({ code, output, stopped }));
    if (options.signal.aborted) kill();
    else options.signal.addEventListener("abort", kill, { once: true });
  });
}

function decodeXml(text: string): string {
  return text.replace(/&(#?\w+);/g, (whole, entity: string) => ENTITIES[entity] ?? whole);
}

interface TestCase {
  file: string;
  titles: string[];
  ended: "passed" | "failed" | "error";
}

function parseTestCases(xml: string): TestCase[] {
  const cases: TestCase[] = [];
  const suites: string[] = [];
  for (const { groups = {} } of xml.matchAll(SUITE_OR_CASE)) {
    const { suite, name, file = "", body = "" } = groups;
    if (suite !== undefined) suites.push(suite);
    else if (name === undefined) suites.pop();
    else if (!body.includes("<skipped")) {
      const ended = name === ERROR_OUTSIDE_A_TEST ? "error" : body.includes("<failure") ? "failed" : "passed";
      // The outermost suite is the file.
      cases.push({ file, titles: [...suites.slice(1), name], ended });
    }
  }
  return cases;
}

/** The outcome of each test file in a `bun test` JUnit report. @internal */
export function parseTestOutcomes(xml: string): Map<string, TestFileOutcome> {
  const seen = new Map<string, Set<TestCase["ended"]>>();
  for (const { file, ended } of parseTestCases(xml)) seen.set(file, (seen.get(file) ?? new Set()).add(ended));
  return new Map(
    [...seen].map(([file, cases]) => {
      if (!cases.has("error")) return [file, cases.has("failed") ? "failed" : "passed"];
      return [file, cases.size > 1 ? "failed" : "unloaded"];
    }),
  );
}

function findFailed(xml: string): NoticingTest | undefined {
  const failed = parseTestCases(xml).find(({ ended }) => ended !== "passed");
  if (failed === undefined) return undefined;
  const { file: test, titles } = failed;
  return NOT_A_TEST.has(titles.at(-1) ?? "") ? { test } : { test, name: titles.map(decodeXml).join(" ") };
}

/** How a `bun test` run is handed the plugin at `path`: through BUN_OPTIONS, which also reaches the Bun processes a test starts, or as arguments where a space in the path would split it. @internal */
export function preloadThrough(path: string, stated: string | undefined): { args: string[]; env: Record<string, string> } {
  if (/\s/.test(path)) return { args: ["--preload", path], env: {} };
  return { args: [], env: { BUN_OPTIONS: `${stated ?? ""} --preload=${path}`.trim() } };
}

/** Runs test files with an alteration served in memory, each run's report and temp files in a folder of its own under `temp`. @internal */
export function createTestRunner(options: { root: string; temp: string; signal: AbortSignal }): TestRunner {
  let runs = 0;
  const preload = preloadThrough(preloadPath, env.BUN_OPTIONS);

  return async (tests, alteration, deadlineMs, name) => {
    const own = join(options.temp, `run-${++runs}`);
    mkdirSync(own);
    // The closing slash keeps `run-1` from naming `run-10`.
    const run = `${own}/`;
    const report = join(own, "report.xml");
    const request: AlterationRequest | undefined = alteration && {
      path: realpathSync(resolve(options.root, alteration.file)),
      start: alteration.start,
      end: alteration.end,
      text: alteration.text,
    };
    const signals = deadlineMs === undefined ? [options.signal] : [options.signal, AbortSignal.timeout(deadlineMs)];
    const started = Date.now();
    const args = ["test", "--isolate", "--timeout", String(TEST_TIMEOUT_MS), "--reporter=junit", `--reporter-outfile=${report}`];
    // One failure settles an altered run; an unaltered one must say how every file ends.
    if (request !== undefined) args.push("--bail");
    if (name !== undefined) args.push("-t", `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
    const { code, stopped } = await runGroup([process.execPath, ...args, ...preload.args, ...tests.map((test) => `./${test}`)], {
      cwd: options.root,
      env: { ...env, TMPDIR: own, ...preload.env, [RUN_VAR]: run, [ALTERATION_VAR]: JSON.stringify(request) },
      signal: AbortSignal.any(signals),
    });
    if (code === null) killStrays(run);
    const xml = existsSync(report) ? readFileSync(report, "utf-8") : "";
    return {
      // A crash or the system can end it too, which proves nothing.
      timedOut: stopped,
      ms: Date.now() - started,
      outcomes: parseTestOutcomes(xml),
      failed: findFailed(xml),
    };
  };
}
