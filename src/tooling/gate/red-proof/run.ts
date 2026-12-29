import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { ALTERATION_VAR, RUN_VAR } from "./preload";
import { killStrays } from "./scratch";
import type { AlterationRequest, TestFileOutcome, TestRunner } from "./types";

const preloadPath = fileURLToPath(new URL("preload.ts", import.meta.url));

const TEST_CASE = /<testcase name="([^"]*)"[^>]*? file="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g;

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

/** The outcome of each test file in a `bun test` JUnit report. @internal */
export function parseTestOutcomes(xml: string): Map<string, TestFileOutcome> {
  const seen = new Map<string, Set<"passed" | "failed" | "error">>();
  for (const [, name, file = "", body = ""] of xml.matchAll(TEST_CASE)) {
    if (body.includes("<skipped")) continue;
    const cases = seen.get(file) ?? new Set();
    seen.set(file, cases.add(name === "(unhandled error)" ? "error" : body.includes("<failure") ? "failed" : "passed"));
  }
  return new Map(
    [...seen].map(([file, cases]) => {
      if (!cases.has("error")) return [file, cases.has("failed") ? "failed" : "passed"];
      return [file, cases.size > 1 ? "failed" : "unloaded"];
    }),
  );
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

  return async (tests, alteration, deadlineMs) => {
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
    const { code, stopped } = await runGroup([process.execPath, ...args, ...preload.args, ...tests.map((test) => `./${test}`)], {
      cwd: options.root,
      env: { ...env, TMPDIR: own, ...preload.env, [RUN_VAR]: run, [ALTERATION_VAR]: JSON.stringify(request) },
      signal: AbortSignal.any(signals),
    });
    if (code === null) killStrays(run);
    return {
      // A crash or the system can end it too, which proves nothing.
      timedOut: stopped,
      ms: Date.now() - started,
      outcomes: parseTestOutcomes(existsSync(report) ? readFileSync(report, "utf-8") : ""),
    };
  };
}
