import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SpawnOptions, SpawnOutcome } from "../../cli/types";
import { seedTrust } from "./session";
import type { EvalEnv, SessionRequest, SessionResult, Snapshot } from "./types";

const FIRING_DIFF = [
  "diff --git a/src/sample/mod.ts b/src/sample/mod.ts",
  "--- a/src/sample/mod.ts",
  "+++ b/src/sample/mod.ts",
  "@@ -1 +1,2 @@",
  " export {};",
  '+import { readFileSync } from "node:fs";',
  "",
].join("\n");

interface WorldAnswers {
  diff: () => string;
  review: string;
  claude: (args: string[]) => SpawnOutcome | undefined;
  version: string;
  session: (request: SessionRequest) => SpawnOutcome | undefined;
  transcript: (sessionId: string, args: string[]) => string;
  failing: (command: string, args: string[]) => boolean;
  output: (command: string, args: string[]) => string;
  // What `git for-each-ref refs/tags` prints in the checkout; with none, `git cat-file -e` finds no base either.
  tags: string;
}

function argAfter(args: readonly string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? "";
}

function emulateRg(args: string[], input: string): SpawnOutcome {
  const pattern = new RegExp(argAfter(args, "-e"));
  const hits = input
    .split("\n")
    .slice(0, -1)
    .flatMap((line, index) => (pattern.test(line) ? [`${index + 1}:${line}`] : []));
  return hits.length === 0 ? { status: 1, stdout: "" } : { status: 0, stdout: hits.join("\n") + "\n" };
}

function transcript(sessionId: string): string {
  const usage = { input_tokens: 5, cache_creation_input_tokens: 50, cache_read_input_tokens: 500, output_tokens: 7 };
  const block = { type: "tool_use", id: `tu-${sessionId}`, name: "Read", input: { file_path: "/x/docs/NAMESPACES.md" } };
  return JSON.stringify({ type: "assistant", message: { id: `msg-${sessionId}`, usage, content: [block] } }) + "\n";
}

/** The result the session driver prints for a session whose turn settled and that exited at `/exit`. */
export const SETTLED: SessionResult = { settled: true, exitCode: 0, timedOut: false, stalled: null };

function reply(sessionId: string, text: string): string {
  return (
    JSON.stringify({ type: "assistant", message: { id: `reply-${sessionId}`, stop_reason: "end_turn", content: [{ type: "text", text }] } }) + "\n"
  );
}

/** A temporary checkout, evals, trees, cache and projects directory, and a spawner that plays git, bun, rg and claude in them. */
export function createFakeWorld() {
  const root = mkdtempSync(join(tmpdir(), "forge-eval-world-"));
  const env = {
    checkout: join(root, "checkout"),
    evalsDir: join(root, "checkout", "tests", "evals"),
    treesDir: join(root, "trees"),
    cacheDir: join(root, "cache"),
    projectsDir: join(root, "projects"),
    claudeJson: join(root, "claude.json"),
    log: () => {},
  };
  mkdirSync(join(env.checkout, "node_modules"), { recursive: true });
  mkdirSync(env.evalsDir, { recursive: true });
  const answers: WorldAnswers = {
    diff: () => FIRING_DIFF,
    review: "```json\n[]\n```",
    claude: () => undefined,
    version: "2.1.400 (Claude Code)",
    session: () => undefined,
    transcript,
    failing: () => false,
    output: () => "",
    tags: "",
  };
  let commits = 0;
  let head = "0".repeat(40);
  const parents = new Map<string, string>();

  const writeTranscript = (sessionId: string, text: string): void => {
    const dir = join(env.projectsDir, "-tree");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sessionId}.jsonl`), text, "utf-8");
  };

  const answerSession = (request: SessionRequest): SpawnOutcome => {
    const text = answers.transcript(request.sessionId, request.argv.slice(1));
    writeTranscript(request.sessionId, text === "" ? "" : text + reply(request.sessionId, answers.review));
    seedTrust(env.claudeJson, request.tree);
    return answers.session(request) ?? { status: 0, stdout: JSON.stringify(SETTLED) };
  };

  const spawn = mock((command: string, args: string[], options: SpawnOptions): SpawnOutcome => {
    if (Array.isArray(options.stdio) && typeof options.stdio[1] === "number") writeSync(options.stdio[1], answers.output(command, args));
    if (answers.failing(command, args)) return { status: 1, stdout: "", stderr: `${command} failed` };
    if (command === "rg") return emulateRg(args, options.input ?? "");
    if (command === "claude" && args[0] === "--version") return { status: 0, stdout: `${answers.version}\n` };
    if (command === "bun" && args[0]?.endsWith("session-bin.ts") === true)
      return answerSession(JSON.parse(options.input ?? "{}") as SessionRequest);
    if (command === "claude") {
      const sessionId = argAfter(args, "--session-id");
      writeTranscript(sessionId, answers.transcript(sessionId, args));
      const answer = answers.claude(args);
      if (answer !== undefined) return answer;
      return { status: 0, stdout: JSON.stringify({ type: "result", result: answers.review }) };
    }
    if (command !== "git") return { status: 0, stdout: "" };
    const [verb, ...rest] = args.filter((arg, index) => args[index - 1] !== "-c" && arg !== "-c");
    // Only the checkout is a work tree's top: any other source is outside git, as an extracted release is.
    if (verb === "rev-parse" && rest[0] === "--show-toplevel") {
      return options.cwd === env.checkout
        ? { status: 0, stdout: `${env.checkout}\n` }
        : { status: 128, stdout: "", stderr: "not a git repository" };
    }
    if (verb === "rev-parse" && rest.includes("--git-common-dir")) {
      return options.cwd === env.checkout
        ? { status: 0, stdout: `${join(env.checkout, ".git")}\n` }
        : { status: 128, stdout: "", stderr: "not a git repository" };
    }
    if (verb === "for-each-ref") return { status: 0, stdout: answers.tags };
    if (verb === "cat-file") return { status: answers.tags === "" ? 1 : 0, stdout: "" };
    if (verb === "update-ref" && rest[0] === "HEAD") head = rest[1] ?? head;
    if (verb === "rev-parse") return { status: 0, stdout: `${head}\n` };
    if (verb === "commit") {
      commits += 1;
      const sha = String(commits).padStart(40, "0");
      parents.set(sha, head);
      head = sha;
    }
    if (verb === "reset") head = rest.at(-1) ?? head;
    if (verb === "diff") return { status: 0, stdout: answers.diff() };
    return { status: 0, stdout: "" };
  });

  const parentOf = (sha: string): string | undefined => parents.get(sha);
  const world: { root: string; env: EvalEnv; answers: WorldAnswers; spawn: typeof spawn; parentOf: typeof parentOf } = {
    root,
    env: { ...env, spawn },
    answers,
    spawn,
    parentOf,
  };
  return world;
}

/** Answers the sample task's checks as a clean task would: a clean reference, and each plant firing only its own trap. */
export function answerChecksCleanly(world: ReturnType<typeof createFakeWorld>): void {
  let planted: string | undefined;
  world.answers.failing = (command, args) => {
    if (command === "git" && args[0] === "apply") planted = /plants\/(.+)\.patch$/.exec(args.at(-1) ?? "")?.[1];
    if (command === "git" && args[0] === "reset" && args.includes("--hard")) planted = undefined;
    if (planted === "co-location") return command === "bun" && args[1] === "verify";
    if (planted === "refusal-shape") return command === "bun" && args[0] === "test";
    return false;
  };
  world.answers.diff = () => (planted === "node-import" ? FIRING_DIFF : "");
}

/** Every request the fake spawner's session driver was handed, in order. */
export function sessionRequests(spawn: ReturnType<typeof createFakeWorld>["spawn"]): SessionRequest[] {
  return spawn.mock.calls
    .filter(([command, args]) => command === "bun" && args[0]?.endsWith("session-bin.ts") === true)
    .map(([, , options]) => JSON.parse(options.input ?? "{}") as SessionRequest);
}

/** Every argv the fake spawner was handed for `command`. */
export function callsTo(spawn: ReturnType<typeof createFakeWorld>["spawn"], command: string): string[][] {
  return spawn.mock.calls.filter(([cmd]) => cmd === command).map(([, args]) => args);
}

/** A snapshot holding `files` — relative path to text — under `root`, as `takeSnapshot` would leave it, with no git commit behind it. */
export function snapshotWith(root: string, files: Record<string, string> = {}): Snapshot {
  const dir = mkdtempSync(join(root, "snapshot-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, "utf-8");
  }
  return { id: "f".repeat(64), dir, base: null };
}

/** What `bun run verify:unit --json` prints when the gate fails: bun's command line, the failures array, then bun's exit notice. */
export function printUnitFailures(failures: readonly { step: string; message: string }[]): string {
  return `$ forge verify --tier unit --json\n${JSON.stringify(failures, null, 2)}\nerror: script "verify:unit" exited with code 1\n`;
}
