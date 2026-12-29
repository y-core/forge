import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import process, { env } from "node:process";

import type { AlterationRequest } from "./types";

/** The variable that names the alteration a test process loads. @internal */
export const ALTERATION_VAR = "FORGE_RED_PROOF";

/** The variable that names the folder of the run a test process belongs to, and the only processes it may signal. @internal */
export const RUN_VAR = "FORGE_RED_PROOF_RUN";

const EXEC_MS = 50;

type Kill = (pid: number, signal: string | number) => unknown;

interface Loaded {
  contents: string;
  loader: "ts" | "tsx";
}

interface PluginBuild {
  onLoad(match: { filter: RegExp }, load: () => Loaded): void;
}

/** The altered source `request` asks for, with everything else in the file as it is on disk. @internal */
export function loadAltered(request: AlterationRequest): Loaded {
  const source = readFileSync(request.path, "utf-8");
  const contents = source.slice(0, request.start) + request.text + source.slice(request.end);
  return { contents, loader: request.path.endsWith(".tsx") ? "tsx" : "ts" };
}

/** Matches the module at `path`, with or without the query a test adds to load it afresh. @internal */
export function matchModule(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\?.*)?$`);
}

function readStat(pid: number | string): { state: string | undefined; group: number } {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
  // The name before them may itself hold spaces and brackets.
  const [state, , group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { state, group: Number(group) };
}

function hasEnded(pid: number | string): boolean {
  try {
    // A process nobody has collected yet has nothing left to end.
    return readStat(pid).state === "Z";
  } catch {
    return !existsSync(`/proc/${pid}`);
  }
}

function isInRun(pid: number | string, dir: string): boolean {
  try {
    const end = Date.now() + EXEC_MS;
    let environ = "";
    // It reads as empty while the process starts another program.
    while (environ === "" && Date.now() < end) environ = readFileSync(`/proc/${pid}/environ`, "utf-8");
    return environ.includes(dir);
  } catch {
    // It ended, or belongs to another user.
    return false;
  }
}

function groupMembers(group: number): string[] {
  return readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readStat(pid).group === group;
    } catch {
      // It ended first.
      return false;
    }
  });
}

/** `kill`, refusing with `EPERM` any signal but `0` to a process outside the run whose folder is `dir`; where `proc` is absent it cannot tell, and refuses all but a signal to this process. @internal */
export function guardKill(kill: Kill, dir: string, proc = "/proc"): Kill {
  return (pid, signal) => {
    if (signal === 0 || Number(pid) === process.pid) return kill(pid, signal);
    // Throws what the signal itself would for an ended process or an id that is no number.
    kill(pid, 0);
    const id = Number(pid);
    const areInRun = (): boolean => {
      const targets = id > 0 ? [id] : groupMembers(id === 0 ? readStat("self").group : -id);
      return targets.every((target) => isInRun(target, dir) || hasEnded(target));
    };
    if (id === -1 || !existsSync(`${proc}/self/environ`) || !areInRun())
      throw Object.assign(new Error(`kill EPERM: ${id} is outside the red-proof run`), { code: "EPERM", syscall: "kill" });
    return kill(pid, signal);
  };
}

const run = env[RUN_VAR];
// Before the alteration is served, so no altered code runs without it.
if (run !== undefined) process.kill = guardKill(process.kill.bind(process), run) as typeof process.kill;

const stated = env[ALTERATION_VAR];
if (stated !== undefined) {
  const request = JSON.parse(stated) as AlterationRequest;
  // Forge's shipped stub declares no `plugin`.
  const { plugin } = createRequire(import.meta.url)("bun") as { plugin(definition: { name: string; setup(build: PluginBuild): void }): void };
  plugin({ name: "forge-red-proof", setup: (build) => build.onLoad({ filter: matchModule(request.path) }, () => loadAltered(request)) });
}
