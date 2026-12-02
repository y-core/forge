import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import type { WorkflowEnv } from "./git";
import { handoff, type HandoffTask } from "./handoff";
import { integrate } from "./integrate";
import { clean, type CleanOptions, type CleanReport, push, type PushReport, pushStatus, type PushStatus, realignDev } from "./push";
import { formatScope, type ReviewedTask, type StaleTask } from "./scope";
import { resolveWorkspace, reviewWorktree, taskWorktree, workspaceEnv, worktreeHolding } from "./workspace";

const SWITCHES = new Set(["hotfix", "structure-approved"]);

function split(argv: readonly string[]): { positional: string[]; flags: Map<string, string[]> } {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const value = eq !== -1 ? arg.slice(eq + 1) : SWITCHES.has(name) ? "true" : (argv[++i] ?? "");
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { positional, flags };
}

const HANDOFF_USAGE = "usage: handoff.ts <task-id>[=<base>..<tip>[ -- <paths>]] … [--since <task-id>=<reviewed tip>] [--integrated <task-id>]";

/** Runs the `handoff` skill's script over `argv`, printing the resolutions and the brief, and answering the exit code. @public */
export function handoffScript(argv: readonly string[], env: WorkflowEnv): number {
  const { positional, flags } = split(argv);
  const since = new Map((flags.get("since") ?? []).map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const integrated = new Set(flags.get("integrated") ?? []);
  const named = new Set(positional.map((arg) => (arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg)));
  const strayFlag = [...flags.keys()].some((flag) => flag !== "since" && flag !== "integrated");
  const straySince = [...since.keys()].some((id) => id === "" || !named.has(id)) || [...since.values()].some((tip) => tip === "");
  const strayIntegrated = [...integrated].some((id) => !named.has(id));
  if (
    positional.length === 0 ||
    positional.some((arg) => arg.startsWith("-") || arg.startsWith("=")) ||
    strayFlag ||
    straySince ||
    strayIntegrated
  ) {
    console.error(HANDOFF_USAGE);
    return 2;
  }
  const tasks = positional.map((arg): HandoffTask => {
    const eq = arg.indexOf("=");
    const id = eq === -1 ? arg : arg.slice(0, eq);
    const tip = since.get(id);
    return {
      id,
      ...(eq === -1 ? {} : { scope: arg.slice(eq + 1) }),
      ...(tip === undefined ? {} : { since: tip }),
      ...(integrated.has(id) ? { integrated: true } : {}),
    };
  });
  const moved = workspaceEnv(env);
  if (!moved.ok) {
    console.error(`handoff stopped: ${moved.error}`);
    return 1;
  }
  const result = handoff(moved.data.env, tasks);
  if (!result.ok) {
    console.error(`handoff stopped: ${result.error}`);
    return 1;
  }
  for (const task of result.data.tasks)
    console.log(`${task.id} resolution: ${task.resolution} …   (check log: ${task.log}${task.cached ? ", reused" : ""})`);
  console.log(`\ncc-reviewer brief:\n${result.data.brief}`);
  return 0;
}

const PUSH_USAGE = [
  "usage: push.ts status [<X>] [--integrated <id>=<X>]",
  "       push.ts status <X> --hotfix --reviewed <id>=<tip> …",
  "       push.ts push <X> --subject <subject> --checked <X> --integrated <id>=<X> [--structure-approved]",
  "       push.ts push <X> --hotfix --subject <subject> --checked <X> --reviewed <id>=<tip> … [--structure-approved]",
  "       push.ts realign",
  "       push.ts clean [--ids a,b]",
].join("\n");

function pairOf(pair: string): ReviewedTask | undefined {
  const eq = pair.indexOf("=");
  return eq <= 0 || eq === pair.length - 1 ? undefined : { id: pair.slice(0, eq), tip: pair.slice(eq + 1) };
}

/** The `--reviewed` pairs: absent when none is given, `"malformed"` when one lacks its id or tip. */
function reviewedOf(flags: Map<string, string[]>): ReviewedTask[] | "malformed" | undefined {
  const pairs = (flags.get("reviewed") ?? []).flatMap((value) => value.split(",")).filter((pair) => pair !== "");
  if (!flags.has("reviewed")) return undefined;
  const tasks = pairs.map(pairOf);
  return tasks.length === 0 || tasks.some((task) => task === undefined) ? "malformed" : tasks.filter((task) => task !== undefined);
}

/** A push step's mode and the tasks it names, or undefined when the flags do not fit the mode. */
function modeOf(flags: Map<string, string[]>): { hotfix: boolean; reviewed?: ReviewedTask[]; integrated?: ReviewedTask } | undefined {
  const hotfix = flags.has("hotfix");
  const reviewed = reviewedOf(flags);
  const pairs = flags.get("integrated") ?? [];
  const integrated = pairs.length === 1 ? pairOf(pairs[0] ?? "") : undefined;
  if (reviewed === "malformed" || pairs.length > 1 || (pairs.length === 1 && integrated === undefined)) return undefined;
  if (hotfix) return reviewed === undefined || integrated !== undefined ? undefined : { hotfix, reviewed };
  return reviewed === undefined ? { hotfix, ...(integrated === undefined ? {} : { integrated }) } : undefined;
}

function unresolvedLine(task: StaleTask, why: string): string {
  const scope = formatScope({ ...task.reopen, base: "<base>" });
  return `stale: ${task.id} on ${task.files.join(", ")} — base unresolved: ${why}; choose the commit its review starts from, then reopen with handoff.ts '${task.id}=${scope}' --since ${task.id}=${task.reopen.since ?? ""}`;
}

// Tasks migrated together share one scope, so one drifted file would otherwise print a reopen line per task.
function staleLines(stale: readonly StaleTask[]): string[] {
  const groups = new Map<string, StaleTask[]>();
  for (const task of stale.filter((entry) => entry.unresolved === undefined)) {
    const key = JSON.stringify([formatScope(task.reopen), task.reopen.since ?? "", task.files]);
    groups.set(key, [...(groups.get(key) ?? []), task]);
  }
  const lines = [...groups.values()].map((tasks) => {
    const scopes = tasks.map((task) => `'${task.id}=${formatScope(task.reopen)}'`).join(" ");
    const since = tasks.map((task) => `--since ${task.id}=${task.reopen.since ?? ""}`).join(" ");
    return `stale: ${tasks.map((task) => task.id).join(", ")} on ${tasks[0]?.files.join(", ") ?? ""} — reopen with handoff.ts ${scopes} ${since}`;
  });
  const unresolved = stale.flatMap((task) => (task.unresolved === undefined ? [] : [unresolvedLine(task, task.unresolved)]));
  return [...lines, ...unresolved];
}

function integratedLine(status: PushStatus): string {
  const { integrated } = status;
  if (integrated === undefined)
    return `integrated: none — hand off a "Promote dev to main" task with scope origin/main..${status.x} and --integrated, then pass --integrated <id>=${status.x}`;
  return `integrated: ${integrated.id} at ${integrated.tip}${integrated.fault === undefined ? " — covers this promotion" : ` — ${integrated.fault}`}`;
}

// A promotion's drifted files are the combined ones the integrated review covers; a hotfix's reopen their tasks.
function coverageLines(status: PushStatus): string[] {
  const { coverage } = status;
  const covered = coverage.files.filter((file) => file.state === "covered").length;
  const combined = coverage.files.filter((file) => file.state === "stale").map((file) => file.path);
  return [
    `coverage: ${covered} of ${coverage.files.length} file(s) covered by ${coverage.covering.join(", ") || "no task"}`,
    ...(status.mode === "promotion" ? [`combined: ${combined.join(", ") || "none"}`] : staleLines(coverage.stale)),
    ...(coverage.uncovered.length === 0 ? [] : [`uncovered: ${coverage.uncovered.join(", ")}`]),
    `overlap: ${status.overlap.join(", ") || "none"}`,
  ];
}

function statusLines(status: PushStatus): string[] {
  const promotion = status.mode === "promotion";
  return [
    `mode: ${status.mode}`,
    `candidate: ${status.x} tree ${status.tree}`,
    `upstream: origin/main ${status.upstream}${status.contained ? "" : promotion ? " — not an ancestor of the candidate; run push.ts realign" : " — not an ancestor of the candidate; rebase the hotfix onto it"}`,
    `dev: ${status.dev}`,
    ...status.tasks.map((task) => `task: ${task.id} ${task.commit.slice(0, 8)} ${task.subject}`),
    ...coverageLines(status),
    ...(promotion ? [integratedLine(status)] : []),
    `waiting: ${status.waiting.join(", ") || "none"}`,
    `realign: ${status.realign ?? (status.contained ? "dev replays onto the pushed commit" : "not read until origin/main is an ancestor of the candidate")}`,
    `structure: ${status.structure.length === 0 ? "nothing new" : status.structure.join("; ")}`,
    `check: ${status.checked ? `green on tree ${status.tree.slice(0, 8)}` : "not yet green on this tree"}; the push needs --checked ${status.x} from cc-tester's bun run verify`,
  ];
}

function cleanLines(report: CleanReport): string[] {
  return [
    ...report.items.map((entry) => `${entry.state.padEnd(9)} ${entry.item} — ${entry.detail}`),
    `clean: ${report.green ? "green" : "needs attention"}`,
  ];
}

// From the host checkout a step acts on the clone, and a hotfix push on the one worktree whose branch holds the candidate.
function stepEnv(env: WorkflowEnv, holding?: { readonly x: string; readonly ids: readonly string[] }): Result<WorkflowEnv, string> {
  const moved = workspaceEnv(env);
  if (!moved.ok) return moved;
  if (moved.data.from === "clone" || holding === undefined) return ok(moved.data.env);
  const cwd = worktreeHolding(moved.data.env.cwd, holding.x, holding.ids);
  return cwd.ok ? ok({ ...moved.data.env, cwd: cwd.data }) : err(cwd.error);
}

function pushStopped(why: string): number {
  console.error(`push stopped: ${why}`);
  return 1;
}

function pushLines(report: PushReport): string[] {
  const { s, tree, main, dev, line, clean: cleaned } = report;
  return [
    `pushed ${s} for ${report.x}: tree equal (${tree})`,
    `main: ${main}`,
    `dev: ${dev}`,
    ...(line === undefined ? [] : [`line: ${line} replayed onto ${s}`]),
    ...cleanLines(cleaned),
  ];
}

/** Runs the `push` skill's script over `argv` — its `status`, `push`, `realign` or `clean` step — on the clone under the work root, printing its report and answering the exit code; `sweep.tmp` is where its clean sweeps. @public */
export function pushScript(argv: readonly string[], env: WorkflowEnv, sweep: Pick<CleanOptions, "tmp"> = {}): number {
  const [step, ...rest] = argv;
  const { positional, flags } = split(rest);
  const mode = modeOf(flags);
  const x = positional[0];
  if (step === "status" && mode !== undefined && positional.length <= 1 && (x !== undefined || !mode.hotfix)) {
    const at = stepEnv(env);
    if (!at.ok) return pushStopped(at.error);
    const status = pushStatus(at.data, { ...mode, ...(x === undefined ? {} : { x }) });
    if (!status.ok) {
      console.error(`status stopped: ${status.error}`);
      return 1;
    }
    for (const line of statusLines(status.data)) console.log(line);
    return 0;
  }
  const subject = flags.get("subject")?.at(-1);
  if (step === "push" && mode !== undefined && x !== undefined && positional.length === 1 && subject !== undefined) {
    const at = stepEnv(env, mode.hotfix ? { x, ids: (mode.reviewed ?? []).map((task) => task.id) } : undefined);
    if (!at.ok) return pushStopped(at.error);
    const pushed = push(at.data, {
      x,
      subject,
      checked: flags.get("checked")?.at(-1) ?? "",
      ...mode,
      ...(flags.has("structure-approved") ? { structureApproved: true } : {}),
      ...sweep,
    });
    if (!pushed.ok) return pushStopped(pushed.error);
    for (const line of pushLines(pushed.data)) console.log(line);
    return 0;
  }
  if (step === "realign" && rest.length === 0) {
    const at = stepEnv(env);
    if (!at.ok) return pushStopped(at.error);
    const realigned = realignDev(at.data);
    if (!realigned.ok) return pushStopped(realigned.error);
    const { previous, dev } = realigned.data;
    console.log(previous === dev ? `dev: ${dev} already descends from origin/main` : `dev: ${dev}, realigned from ${previous}`);
    return 0;
  }
  if (step === "clean" && positional.length === 0) {
    const at = stepEnv(env);
    if (!at.ok) return pushStopped(at.error);
    const ids = (flags.get("ids") ?? []).flatMap((value) => value.split(",")).filter((id) => id !== "");
    const report = clean(at.data, { ids, ...sweep });
    for (const line of cleanLines(report)) console.log(line);
    return report.green ? 0 : 1;
  }
  console.error(PUSH_USAGE);
  return 2;
}

const INTEGRATE_USAGE = "usage: integrate.ts <task-id>=<reviewed tip> --subject <task summary>";

/** Runs the `handoff` skill's integrate script over `argv`, landing one reviewed task on `dev` and printing what it did and the clean; a refusal exits 1 having moved nothing. @public */
export function integrateScript(argv: readonly string[], env: WorkflowEnv): number {
  const { positional, flags } = split(argv);
  const [pair = ""] = positional;
  const eq = pair.indexOf("=");
  const subject = flags.get("subject") ?? [];
  const only = [...flags.keys()].every((flag) => flag === "subject");
  if (positional.length !== 1 || eq <= 0 || eq === pair.length - 1 || subject.length !== 1 || subject[0] === "" || !only) {
    console.error(INTEGRATE_USAGE);
    return 2;
  }
  const moved = workspaceEnv(env);
  if (!moved.ok) {
    console.error(`integrate stopped: ${moved.error}`);
    return 1;
  }
  const task = { id: pair.slice(0, eq), tip: pair.slice(eq + 1) };
  const done = integrate(moved.data.env, { task, subject: subject[0] ?? "" });
  if (!done.ok) {
    console.error(`integrate stopped: ${done.error}`);
    return 1;
  }
  const { id, previous, dev, commit, overlap, clean: cleaned } = done.data;
  const landed =
    commit === undefined ? `${id}: already on dev at ${dev}, so no commit was made` : `${id}: landed ${commit} on dev over ${previous}`;
  for (const line of [landed, ...(overlap.length === 0 ? [] : [`overlap: ${overlap.join(", ")}`]), ...cleanLines(cleaned)]) console.log(line);
  return 0;
}

const WORKSPACE_USAGE = [
  "usage: workspace.ts                         — prints the clone under the work root, making or fetching it",
  "       workspace.ts task <id> [--from main] — prints task/<id>'s worktree, cutting the branch from dev, or from origin/main",
  "       workspace.ts review <id> <tip>       — prints the task's review worktree, detached at <tip>",
].join("\n");

function workspaceStep(argv: readonly string[], env: WorkflowEnv): Result<string, string> | undefined {
  if (argv.length === 0) {
    const workspace = resolveWorkspace(env);
    if (!workspace.ok) return workspace;
    for (const note of workspace.data.notes) console.error(note);
    return ok(workspace.data.clone);
  }
  const [verb, ...rest] = argv;
  const { positional, flags } = split(rest);
  const [id, tip] = positional;
  const from = flags.get("from") ?? [];
  const fromOnly = [...flags.keys()].every((flag) => flag === "from") && from.length <= 1;
  if (verb === "task" && id !== undefined && positional.length === 1 && fromOnly) {
    const [base = "dev"] = from;
    return base === "dev" || base === "main" ? taskWorktree(env, id, base) : undefined;
  }
  if (verb === "review" && id !== undefined && tip !== undefined && positional.length === 2 && flags.size === 0)
    return reviewWorktree(env, id, tip);
  return undefined;
}

/** Runs the workspace script over `argv`: prints the clone under the work root, a task's worktree or its review worktree, making what is missing, with any note on stderr, and answers the exit code. @public */
export function workspaceScript(argv: readonly string[], env: WorkflowEnv): number {
  const printed = workspaceStep(argv, env);
  if (printed === undefined) {
    console.error(WORKSPACE_USAGE);
    return 2;
  }
  if (!printed.ok) {
    console.error(`workspace stopped: ${printed.error}`);
    return 1;
  }
  console.log(printed.data);
  return 0;
}
