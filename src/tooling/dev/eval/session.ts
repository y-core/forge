import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { findTranscripts, turnState } from "./transcript";
import type { PtyProcess, PtySpawn, SessionClock, SessionDeps, SessionFs, SessionRequest, SessionResult } from "./types";

const POLL_MS = 1_000;
const QUIET_MS = 5_000;
const FIRST_TRANSCRIPT_MS = 60_000;
const PROGRESS_MS = 120_000;
const EXIT_GRACE_MS = 10_000;
const TERM_GRACE_MS = 5_000;
const SCREEN_CHARS = 64 * 1024;
const DIALOG_WINDOW = 4_000;
const CODE_MODE = "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE";

const esc = String.fromCharCode(27);
const bel = String.fromCharCode(7);
const CURSOR_FORWARD = new RegExp(`${esc}\\[(\\d*)C`, "g");
const ANSI = new RegExp(`${esc}\\[[0-?]*[ -/]*[@-~]|${esc}\\][^${bel}${esc}]*(?:${bel}|${esc}\\\\)|${esc}[@-_]`, "g");

const DIALOGS: readonly (readonly [string, RegExp])[] = [
  ["trust", /Do you trust the files in this folder|Is this a project you created or one you trust/i],
  ["permission", /Do you want to (?:proceed|make this edit|create|allow)/i],
];

/** The file system `driveSession` and the trust helpers use unless a test injects another. */
export const NODE_SESSION_FS: SessionFs = {
  exists: existsSync,
  read: (path) => readFileSync(path, "utf-8"),
  write: (path, text) => writeFileSync(path, text, "utf-8"),
  rename: renameSync,
  realpath: (path) => realpathSync(path),
  stamp: (path) => {
    const stats = statSync(path);
    return `${stats.size}:${stats.mtimeMs}`;
  },
  mkdir: (path) => mkdirSync(path, { recursive: true }),
};

/** The real clock, `Bun.spawn`, the node file system and this process's environment. */
export function defaultSessionDeps(): SessionDeps {
  const bun: { spawn: PtySpawn } = Reflect.get(globalThis, "Bun");
  return {
    clock: { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    spawn: (argv, options) => bun.spawn(argv, options),
    fs: NODE_SESSION_FS,
    env: process.env,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConfig(claudeJson: string, text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {};
  const config: unknown = JSON.parse(text);
  if (!isRecord(config)) throw new Error(`${claudeJson} does not hold a JSON object`);
  return config;
}

const readText = (claudeJson: string, fs: SessionFs): string | undefined => (fs.exists(claudeJson) ? fs.read(claudeJson) : undefined);

function readConfig(claudeJson: string, fs: SessionFs): Record<string, unknown> {
  return parseConfig(claudeJson, readText(claudeJson, fs));
}

const UPDATE_ATTEMPTS = 5;

function updateConfig(claudeJson: string, fs: SessionFs, update: (config: Record<string, unknown>) => Record<string, unknown> | undefined): void {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    const before = readText(claudeJson, fs);
    const next = update(parseConfig(claudeJson, before));
    if (next === undefined) return;
    // A live Claude Code process rewrites this file at will, so a change since the read is merged rather than overwritten.
    if (readText(claudeJson, fs) !== before) continue;
    const staged = `${claudeJson}.forge-eval-${process.pid}.tmp`;
    fs.write(staged, JSON.stringify(next, null, 2) + "\n");
    fs.rename(staged, claudeJson);
    return;
  }
  throw new Error(`${claudeJson} changed under every one of ${UPDATE_ATTEMPTS} attempts to update it — retry once Claude Code is idle`);
}

function projectsOf(config: Record<string, unknown>): Record<string, unknown> {
  return isRecord(config.projects) ? config.projects : {};
}

/** Marks the tree trusted in Claude Code's global config, keeping every other key and merging any write it sees land before its own. */
export function seedTrust(claudeJson: string, tree: string, fs: SessionFs = NODE_SESSION_FS): void {
  const key = fs.realpath(tree);
  updateConfig(claudeJson, fs, (config) => {
    const projects = projectsOf(config);
    const entry = projects[key];
    return { ...config, projects: { ...projects, [key]: { ...(isRecord(entry) ? entry : {}), hasTrustDialogAccepted: true } } };
  });
}

/** Removes the tree's entry from Claude Code's global config, merging any write it sees land before its own, and leaving the file untouched when it has none. */
export function unseedTrust(claudeJson: string, tree: string, fs: SessionFs = NODE_SESSION_FS): void {
  const key = fs.exists(tree) ? fs.realpath(tree) : tree;
  updateConfig(claudeJson, fs, (config) => {
    const projects = projectsOf(config);
    if (!(key in projects)) return undefined;
    const { [key]: _removed, ...rest } = projects;
    return { ...config, projects: rest };
  });
}

/** Refuses a Code Mode session unless the user has accepted Code Mode's caveats themselves, which the harness never does for them. */
export function assertCodeModeAccepted(claudeJson: string, fs: SessionFs = NODE_SESSION_FS): void {
  if (readConfig(claudeJson, fs).codeModeCaveatsAcceptedV1 !== true) {
    throw new Error(
      `${claudeJson} has not accepted Code Mode's caveats — accept them once in your own interactive session before an --code-mode on round`,
    );
  }
}

const PARENT_SESSION_MARKERS = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_TTY",
]);

/** `base` without its unset entries and the markers that tell a session it runs inside another. */
export function withoutParentSession(base: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) if (value !== undefined && !PARENT_SESSION_MARKERS.has(key)) env[key] = value;
  return env;
}

/** The environment an interactive session runs under: Code Mode set only for the "on" arm, no parent-session marker, a 256-color terminal and no auto-update. */
export function sessionEnv(base: Readonly<Record<string, string | undefined>>, codeMode: boolean): Record<string, string> {
  const env = withoutParentSession(base);
  delete env[CODE_MODE];
  if (codeMode) env[CODE_MODE] = "1";
  return { ...env, TERM: "xterm-256color", DISABLE_AUTOUPDATER: "1" };
}

/** Terminal output as plain text: a cursor-forward becomes the spaces it skips, and every other escape sequence is dropped. */
export function stripAnsi(text: string): string {
  return text.replace(CURSOR_FORWARD, (_match, count: string) => " ".repeat(Number(count || "1"))).replace(ANSI, "");
}

function screenBuffer(): { append: (bytes: Uint8Array) => void; text: () => string; dialog: () => string | undefined } {
  const decoder = new TextDecoder();
  let raw = "";
  const text = (): string => stripAnsi(raw);
  return {
    append: (bytes) => {
      raw = (raw + decoder.decode(bytes, { stream: true })).slice(-SCREEN_CHARS);
    },
    text,
    dialog: () => {
      const tail = text().slice(-DIALOG_WINDOW);
      return DIALOGS.find(([, pattern]) => pattern.test(tail))?.[0];
    },
  };
}

interface Child {
  readonly process: PtyProcess;
  exited: boolean;
  exitCode: number | null;
}

function track(process: PtyProcess): Child {
  const child: Child = { process, exited: false, exitCode: null };
  void process.exited.then((code) => {
    child.exited = true;
    child.exitCode = code;
  });
  return child;
}

async function waitForExit(child: Child, clock: SessionClock, ms: number): Promise<boolean> {
  for (let waited = 0; !child.exited && waited < ms; waited += POLL_MS) await clock.sleep(POLL_MS);
  return child.exited;
}

async function stop(child: Child, clock: SessionClock): Promise<void> {
  child.process.kill("SIGTERM");
  if (await waitForExit(child, clock, TERM_GRACE_MS)) return;
  child.process.kill("SIGKILL");
  child.exitCode = await child.process.exited;
  child.exited = true;
}

type Ending = { kind: "exited" | "settled" | "timedOut" } | { kind: "stalled"; reason: string };

async function watch(request: SessionRequest, child: Child, screen: ReturnType<typeof screenBuffer>, deps: SessionDeps): Promise<Ending> {
  const { clock, fs } = deps;
  const start = clock.now();
  let stamp = "";
  let changedAt = start;
  for (;;) {
    await clock.sleep(POLL_MS);
    if (child.exited) return { kind: "exited" };
    const now = clock.now();
    if (now - start >= request.timeoutMs) return { kind: "timedOut" };
    const paths = findTranscripts(request.sessionId, request.projectsDir);
    if (paths === undefined) {
      const dialog = screen.dialog();
      if (dialog !== undefined) return { kind: "stalled", reason: `${dialog} dialog on screen` };
      if (now - start >= FIRST_TRANSCRIPT_MS) return { kind: "stalled", reason: `no transcript after ${FIRST_TRANSCRIPT_MS / 1000} s` };
      continue;
    }
    const next = [paths.main, ...paths.subagents].map((path) => `${path}=${fs.stamp(path)}`).join("\n");
    if (next !== stamp) {
      stamp = next;
      changedAt = now;
    }
    const turn = turnState(paths);
    const dialog = turn.pendingTools > 0 ? screen.dialog() : undefined;
    if (dialog !== undefined) return { kind: "stalled", reason: `${dialog} dialog on screen` };
    if (turn.settled && now - changedAt >= QUIET_MS) return { kind: "settled" };
    if (!turn.settled && turn.pendingTools === 0 && now - changedAt >= PROGRESS_MS) {
      return { kind: "stalled", reason: `no progress for ${PROGRESS_MS / 1000} s` };
    }
  }
}

/** Runs one interactive Claude Code session in a PTY until its turn settles and it exits, it stalls, or the wall clock runs out. */
export async function driveSession(request: SessionRequest, deps: SessionDeps): Promise<SessionResult> {
  if (request.codeMode) assertCodeModeAccepted(request.claudeJson, deps.fs);
  seedTrust(request.claudeJson, request.tree, deps.fs);
  const screen = screenBuffer();
  const child = track(
    deps.spawn(request.argv, {
      cwd: request.tree,
      env: sessionEnv(deps.env, request.codeMode),
      terminal: { cols: 200, rows: 50, data: (_terminal, bytes) => screen.append(bytes) },
    }),
  );
  try {
    const ending = await watch(request, child, screen, deps);
    if (ending.kind === "settled") {
      child.process.terminal?.write("/exit\r");
      if (!(await waitForExit(child, deps.clock, EXIT_GRACE_MS))) await stop(child, deps.clock);
    }
    if (ending.kind === "timedOut" || ending.kind === "stalled") await stop(child, deps.clock);
    if (ending.kind === "stalled") {
      deps.fs.mkdir(dirname(request.screenLog));
      deps.fs.write(request.screenLog, screen.text());
    }
    return {
      settled: ending.kind === "settled",
      exitCode: child.exitCode,
      timedOut: ending.kind === "timedOut",
      stalled: ending.kind === "stalled" ? ending.reason : null,
    };
  } finally {
    if (!child.exited) await stop(child, deps.clock);
    child.process.terminal?.close();
  }
}
