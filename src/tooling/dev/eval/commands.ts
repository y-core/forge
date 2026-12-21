import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { addCommand, createCommand } from "../../cli/command";
import { CliError } from "../../cli/errors";
import type { CliContext, Command, SpawnSync } from "../../cli/types";
import { compareRounds } from "./compare";
import { readRound, roundPath } from "./results";
import { checkTask, claudeVersion, runRound } from "./run";
import { snapshotEvalsDir, takeSnapshot } from "./snapshot";
import { loadTask } from "./spec";
import type { EvalEnv, EvalSession, EvalTask } from "./types";

const checkoutRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const systemSpawn: SpawnSync = (command, args, options) => spawnSync(command, args, { ...options, encoding: "utf-8" });

/** The environment the `eval` commands run in when nothing is injected: this checkout, its `tests/evals`, and the user's own directories. */
export function defaultEvalEnv(log: (line: string) => void = console.log): EvalEnv {
  return {
    checkout: checkoutRoot,
    evalsDir: join(checkoutRoot, "tests", "evals"),
    // Under the user's home, so no other local user can pre-create it.
    treesDir: join(homedir(), ".cache", "forge-eval", "trees"),
    cacheDir: join(homedir(), ".cache", "forge-eval"),
    projectsDir: join(homedir(), ".claude", "projects"),
    claudeJson: join(homedir(), ".claude.json"),
    spawn: systemSpawn,
    log,
  };
}

/** The ids of every task under the evals directory: each subdirectory holding a `task.json`. */
export function listTaskIds(evalsDir: string): string[] {
  if (!existsSync(evalsDir)) return [];
  return readdirSync(evalsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(evalsDir, entry.name, "task.json")))
    .map((entry) => entry.name)
    .sort();
}

function selectTasks(evalsDir: string, ids: readonly string[]): EvalTask[] {
  const known = listTaskIds(evalsDir);
  const chosen = ids.length === 0 ? known : [...ids];
  const unknown = chosen.filter((id) => !known.includes(id));
  if (unknown.length > 0) throw new CliError("invalid-args", `no eval task ${unknown.join(", ")} under ${evalsDir}`);
  if (chosen.length === 0) throw new CliError("invalid-args", `no eval tasks under ${evalsDir}`);
  return chosen.map((id) => loadTask(join(evalsDir, id)));
}

function parseCount(flag: string, value: string): number {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1) throw new CliError("invalid-args", `${flag} must be a whole number of at least 1, got ${value}`);
  return count;
}

function parseReps(value: string): number {
  return parseCount("--reps", value);
}

function parseSession(interactive: boolean, codeMode: string | undefined): EvalSession {
  if (!interactive) {
    if (codeMode !== undefined) throw new CliError("invalid-args", "--code-mode needs --interactive, since a headless session has no Code Mode");
    return { kind: "print" };
  }
  if (codeMode !== undefined && codeMode !== "on" && codeMode !== "off") {
    throw new CliError("invalid-args", `--code-mode must be on or off, got ${codeMode}`);
  }
  return { kind: "interactive", codeMode: codeMode === "on" };
}

function assertSameClaude(env: EvalEnv, written: readonly string[]): void {
  const now = claudeVersion(env);
  for (const path of written) {
    const recorded = readRound(path).claudeVersion;
    if (recorded !== now) throw new Error(`claude changed from ${recorded} to ${now} during the round, so ${path} mixes two versions`);
  }
}

function sourceDir(env: EvalEnv, source: string | undefined): string {
  if (source === undefined) return env.checkout;
  const dir = resolve(source);
  if (!existsSync(dir)) throw new CliError("invalid-args", `--source ${source} does not exist`);
  return dir;
}

function quit(ctx: CliContext | undefined, code: number): void {
  if (code !== 0) (ctx?.io.exit ?? process.exit)(code);
}

/** Assembles `eval run`, `eval check` and `eval compare`, which measure an agent's work on fixed tasks and hold a re-run to the last round. */
export function createEvalCommand(env: EvalEnv = defaultEvalEnv()): Command {
  const root = createCommand({ name: "eval", description: "Run agent evals against fixed tasks, prove their specs, and compare rounds" });

  addCommand(
    root,
    createCommand({
      name: "run",
      description: "Run each task in a fresh session and throwaway tree, and write tests/evals/results/<round>.json",
      flags: {
        round: { type: "string", required: true, description: "Name of the round file to write" },
        task: { type: "string", multiple: true, description: "Run only this task; repeat for more. Defaults to every task" },
        reps: { type: "string", default: "1", description: "Author runs per task, each with its own calibration review" },
        interactive: { type: "boolean", description: "Run each session interactively in a PTY rather than headless with -p" },
        "code-mode": { type: "string", description: "With --interactive: on or off; defaults to off" },
        source: { type: "string", description: "Measure this directory rather than the checkout; it need not be a git repository" },
      },
      args: { kind: "none" },
      run(_args, flags) {
        const session = parseSession(flags.interactive, flags["code-mode"]);
        const reps = parseReps(flags.reps);
        const source = sourceDir(env, flags.source);
        const snapshot = takeSnapshot(env, source);
        env.log(`snapshot ${snapshot.id} of ${source}`);
        const tasks = selectTasks(snapshotEvalsDir(snapshot), flags.task);
        const written = runRound({ ...env, session }, flags.round, tasks, reps, snapshot);
        for (const path of written) env.log(`wrote ${path}`);
        assertSameClaude(env, written);
      },
    }),
  );

  addCommand(
    root,
    createCommand({
      name: "check",
      description: "Prove each task's spec — base, reference, traps, plants and rules — without spending a session",
      flags: {
        task: { type: "string", multiple: true, description: "Check only this task; repeat for more. Defaults to every task" },
        source: { type: "string", description: "Check against this directory rather than the checkout; it need not be a git repository" },
      },
      args: { kind: "none" },
      run(_args, flags, ctx) {
        const snapshot = takeSnapshot(env, sourceDir(env, flags.source));
        const tasks = selectTasks(snapshotEvalsDir(snapshot), flags.task);
        let failed = false;
        for (const task of tasks) {
          const problems = checkTask(env, task, snapshot);
          env.log(problems.length === 0 ? `${task.id}: ok` : `${task.id}:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
          failed ||= problems.length > 0;
        }
        quit(ctx, failed ? 1 : 0);
      },
    }),
  );

  addCommand(
    root,
    createCommand({
      name: "compare",
      description: "Compare two rounds task by task, exiting 1 on any regression",
      flags: {
        "allow-respec": { type: "boolean", description: "Compare a task whose spec changed between the rounds, rather than failing it" },
        "allow-mixed-mode": { type: "boolean", description: "Compare a headless round with an interactive one, rather than refusing" },
      },
      args: { kind: "exact", count: 2 },
      run(args, flags, ctx) {
        const [before = "", after = ""] = args;
        const comparison = compareRounds(readRound(roundPath(env, before)), readRound(roundPath(env, after)), {
          allowRespec: flags["allow-respec"],
          allowMixedMode: flags["allow-mixed-mode"],
        });
        for (const line of comparison.lines) env.log(line);
        quit(ctx, comparison.regressed ? 1 : 0);
      },
    }),
  );

  return root;
}
