import { afterAll, describe, expect, it, mock } from "bun:test";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { createEvalCommand, defaultEvalEnv, listTaskIds } from "./commands";
import { serializeRound } from "./results";
import { roundFile, runRecord, taskResult } from "./round.fixture";
import { specHash } from "./spec";
import { removeAll, SAMPLE_FILES, sampleSpec, writeTaskDir } from "./task.fixture";
import type { RoundFile } from "./types";
import { answerChecksCleanly, callsTo, createFakeWorld, sessionRequests } from "./world.fixture";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function world(): ReturnType<typeof createFakeWorld> {
  const made = createFakeWorld();
  roots.push(made.root);
  return made;
}

class Exit extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

function io(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    stdout: (msg) => out.push(msg),
    stderr: (msg) => err.push(msg),
    exit: (code) => {
      throw new Exit(code);
    },
  };
}

async function exitCode(run: Promise<void>): Promise<number> {
  try {
    await run;
    return 0;
  } catch (error) {
    if (error instanceof Exit) return error.code;
    throw error;
  }
}

function writeRounds(w: ReturnType<typeof createFakeWorld>, before: string, after: string): void {
  mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
  writeFileSync(join(w.env.evalsDir, "results", "a.json"), before, "utf-8");
  writeFileSync(join(w.env.evalsDir, "results", "b.json"), after, "utf-8");
}

function addTask(w: ReturnType<typeof createFakeWorld>, id: string, evalsDir = w.env.evalsDir): string {
  const { root, dir } = writeTaskDir(sampleSpec(id), SAMPLE_FILES);
  roots.push(root);
  cpSync(dir, join(evalsDir, id), { recursive: true });
  return join(evalsDir, id);
}

describe("eval compare", () => {
  it("exits 0 when no figure regressed", async () => {
    const w = world();
    const log = mock((_line: string) => {});
    writeRounds(w, serializeRound(roundFile("a")), serializeRound(roundFile("b")));
    expect(await exitCode(execute(createEvalCommand({ ...w.env, log }), ["compare", "a", "b"], io()))).toBe(0);
    expect(log.mock.calls.at(-1)?.[0]).toBe("no regression");
  });

  it("exits 1 when a figure regressed", async () => {
    const w = world();
    writeRounds(w, serializeRound(roundFile("a")), serializeRound(roundFile("b", { t: taskResult({ runs: [runRecord({ accepted: false })] }) })));
    expect(await exitCode(execute(createEvalCommand(w.env), ["compare", "a", "b"], io()))).toBe(1);
  });

  it("exits 1 on a respecced task, and 0 under --allow-respec", async () => {
    const w = world();
    writeRounds(w, serializeRound(roundFile("a")), serializeRound(roundFile("b", { t: taskResult({ specHash: "spec-2" }) })));
    expect(await exitCode(execute(createEvalCommand(w.env), ["compare", "a", "b"], io()))).toBe(1);
    expect(await exitCode(execute(createEvalCommand(w.env), ["compare", "a", "b", "--allow-respec"], io()))).toBe(0);
  });

  it("refuses a headless round against an interactive one, and compares them under --allow-mixed-mode", async () => {
    const w = world();
    writeRounds(w, serializeRound(roundFile("a")), serializeRound({ ...roundFile("b"), mode: "interactive" }));
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["compare", "a", "b"], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain("--allow-mixed-mode");
    expect(await exitCode(execute(createEvalCommand(w.env), ["compare", "a", "b", "--allow-mixed-mode"], io()))).toBe(0);
  });
});

describe("eval check", () => {
  it("exits 0 for a task that checks clean, spending no session", async () => {
    const w = world();
    addTask(w, "sample-task");
    answerChecksCleanly(w);
    expect(await exitCode(execute(createEvalCommand(w.env), ["check", "--task", "sample-task"], io()))).toBe(0);
    expect(w.spawn.mock.calls.some(([command]) => command === "claude")).toBe(false);
  });

  it("spends no session, and exits 1 when a task has a problem", async () => {
    const w = world();
    addTask(w, "sample-task");
    const code = await exitCode(execute(createEvalCommand(w.env), ["check", "--task", "sample-task"], io()));
    expect(code).toBe(1);
    expect(w.spawn.mock.calls.some(([command]) => command === "claude")).toBe(false);
  });

  it("checks a consumer task against a checkout with uncommitted changes, packing the snapshot", async () => {
    const w = world();
    const { root, dir } = writeTaskDir({ ...sampleSpec("consumer-task"), tree: "consumer" }, SAMPLE_FILES);
    roots.push(root);
    cpSync(dir, join(w.env.evalsDir, "consumer-task"), { recursive: true });
    mkdirSync(join(w.env.checkout, "tests", "fixtures", "workers-consumer"), { recursive: true });
    writeFileSync(join(w.env.checkout, "tests", "fixtures", "workers-consumer", "worker.ts"), "export {};\n", "utf-8");
    mkdirSync(join(w.env.evalsDir, "consumer-base"), { recursive: true });
    writeFileSync(join(w.env.evalsDir, "consumer-base", "package.json"), "{}\n", "utf-8");
    mkdirSync(join(w.env.checkout, "src"), { recursive: true });
    writeFileSync(join(w.env.checkout, "src", "uncommitted.ts"), "export {};\n", "utf-8");
    answerChecksCleanly(w);
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["check", "--task", "consumer-task"], streams))).toBe(0);
    const [snapshot] = readdirSync(join(w.env.cacheDir, "snapshots"));
    expect(readdirSync(w.env.cacheDir).filter((name) => name.startsWith("consumer-"))).toEqual([`consumer-${snapshot}`]);
  });

  it("checks against the --source directory with its own task specs, and refuses one that does not exist", async () => {
    const w = world();
    answerChecksCleanly(w);
    const other = join(w.root, "released");
    mkdirSync(other);
    writeFileSync(join(other, "marker.ts"), "export {};\n", "utf-8");
    addTask(w, "sample-task", join(other, "tests", "evals"));
    expect(await exitCode(execute(createEvalCommand(w.env), ["check", "--task", "sample-task", "--source", other], io()))).toBe(0);
    const [snapshot = ""] = readdirSync(join(w.env.cacheDir, "snapshots"));
    expect(readdirSync(join(w.env.cacheDir, "snapshots", snapshot)).sort()).toEqual(["marker.ts", "tests"]);
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["check", "--source", join(w.root, "absent")], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain("does not exist");
  });

  it("refuses a task that does not exist", async () => {
    const w = world();
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["check", "--task", "nope"], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain("no eval task nope");
  });

  it("refuses a task the checkout holds but the --source directory does not", async () => {
    const w = world();
    addTask(w, "sample-task");
    const other = join(w.root, "released");
    mkdirSync(other);
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["check", "--task", "sample-task", "--source", other], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain("no eval task sample-task");
  });
});

describe("eval run", () => {
  it("runs on a checkout with uncommitted changes and records the snapshot of the --source directory", async () => {
    const w = world();
    writeFileSync(join(w.env.checkout, "package.json"), "{}\n", "utf-8");
    const other = join(w.root, "released");
    mkdirSync(other);
    writeFileSync(join(other, "package.json"), '{ "version": "0.8.6" }\n', "utf-8");
    addTask(w, "source-only", join(other, "tests", "evals"));
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", "--source", other], io()))).toBe(0);
    const round = JSON.parse(readFileSync(join(w.env.evalsDir, "results", "r1.json"), "utf-8")) as RoundFile;
    expect(readFileSync(join(w.env.cacheDir, "snapshots", round.snapshot, "package.json"), "utf-8")).toContain("0.8.6");
    expect(round.base).toBeNull();
    expect(Object.keys(round.tasks)).toEqual(["source-only"]);
  });

  it("runs the task specs the snapshot holds, not the checkout's later edits, and records the snapshot task's spec hash", async () => {
    const w = world();
    const checkoutTask = addTask(w, "sample-task");
    const other = join(w.root, "released");
    mkdirSync(other);
    const sourceTask = addTask(w, "sample-task", join(other, "tests", "evals"));
    writeFileSync(join(sourceTask, "prompt.md"), "the source's prompt\n", "utf-8");
    writeFileSync(join(checkoutTask, "prompt.md"), "the checkout's edited prompt\n", "utf-8");
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", "--source", other], io()))).toBe(0);
    const round = JSON.parse(readFileSync(join(w.env.evalsDir, "results", "r1.json"), "utf-8")) as RoundFile;
    const snapshotTask = join(w.env.cacheDir, "snapshots", round.snapshot, "tests", "evals", "sample-task");
    expect(round.tasks["sample-task"]?.specHash).toBe(specHash({ dir: snapshotTask }));
    expect(round.tasks["sample-task"]?.specHash).not.toBe(specHash({ dir: checkoutTask }));
    const [author] = callsTo(w.spawn, "claude").filter((args) => args[0] !== "--version");
    expect(author?.join(" ")).toContain("the source's prompt");
    expect(author?.join(" ")).not.toContain("the checkout's edited prompt");
  });

  it("refuses a rep count that is not a whole number", async () => {
    const w = world();
    addTask(w, "sample-task");
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", "--reps", "0"], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain("--reps");
  });
});

describe("eval run --interactive", () => {
  it("drives every session through the PTY driver with Code Mode off unless asked, and records the round as interactive", async () => {
    const w = world();
    addTask(w, "sample-task");
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", "--interactive"], io()))).toBe(0);
    expect(callsTo(w.spawn, "claude").filter((args) => args[0] !== "--version")).toEqual([]);
    expect(sessionRequests(w.spawn).map((request) => request.codeMode)).toEqual([false, false, false]);
    const round = JSON.parse(readFileSync(join(w.env.evalsDir, "results", "r1.json"), "utf-8")) as { mode: string; codeMode: boolean };
    expect(round).toMatchObject({ mode: "interactive", codeMode: false });
  });

  it("turns Code Mode on for --code-mode on", async () => {
    const w = world();
    addTask(w, "sample-task");
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", "--interactive", "--code-mode", "on"], io()))).toBe(0);
    expect(sessionRequests(w.spawn).every((request) => request.codeMode)).toBe(true);
  });

  it.each([
    [["--code-mode", "on"], "--code-mode needs --interactive"],
    [["--interactive", "--code-mode", "maybe"], "--code-mode must be on or off, got maybe"],
  ])("refuses %p without spending a session", async (flags, message) => {
    const w = world();
    addTask(w, "sample-task");
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", ...flags], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain(message);
    expect(w.spawn.mock.calls.some(([command, args]) => command === "claude" || args[0]?.endsWith("session-bin.ts"))).toBe(false);
  });

  it("fails the round when claude --version changed while it ran", async () => {
    const w = world();
    addTask(w, "sample-task");
    w.answers.session = () => {
      w.answers.version = "2.1.401 (Claude Code)";
      return undefined;
    };
    const streams = io();
    expect(await exitCode(execute(createEvalCommand(w.env), ["run", "--round", "r1", "--interactive"], streams))).toBe(1);
    expect(streams.err.join("\n")).toContain("claude changed from 2.1.400 (Claude Code) to 2.1.401 (Claude Code) during the round");
  });
});

describe("listTaskIds()", () => {
  it("lists the directories holding a task.json, and skips consumer-base and results", () => {
    const w = world();
    addTask(w, "b-task");
    addTask(w, "a-task");
    mkdirSync(join(w.env.evalsDir, "consumer-base"));
    mkdirSync(join(w.env.evalsDir, "results"));
    expect(listTaskIds(w.env.evalsDir)).toEqual(["a-task", "b-task"]);
  });
});

describe("defaultEvalEnv()", () => {
  it("reads specs from this checkout's tests/evals and keeps trees and diffs outside it", () => {
    const env = defaultEvalEnv();
    expect(env.evalsDir).toBe(join(env.checkout, "tests", "evals"));
    expect(env.treesDir.startsWith(env.checkout)).toBe(false);
    expect(env.cacheDir.startsWith(env.checkout)).toBe(false);
  });

  it("keeps the trees under the user's home, where no other local user can pre-create the directory", () => {
    expect(defaultEvalEnv().treesDir.startsWith(`${homedir()}/`)).toBe(true);
  });
});
