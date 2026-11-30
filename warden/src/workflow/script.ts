import type { WorkflowEnv } from "./git";
import { handoff, type HandoffTask } from "./handoff";
import { clean, type CleanOptions, type CleanReport, push, pushStatus, type PushStatus } from "./push";
import { formatScope, type ReviewedTask, type StaleTask } from "./scope";

const SWITCHES = new Set(["full", "structure-approved"]);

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

const HANDOFF_USAGE = "usage: handoff.ts <task-id>[=<base>..<tip>[ -- <paths>]] … [--since <task-id>=<reviewed tip>]";

/** Runs the `handoff` skill's script over `argv`, printing the resolutions and the brief, and answering the exit code. @public */
export function handoffScript(argv: readonly string[], env: WorkflowEnv): number {
  const { positional, flags } = split(argv);
  const since = new Map((flags.get("since") ?? []).map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const named = new Set(positional.map((arg) => (arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg)));
  const strayFlag = [...flags.keys()].some((flag) => flag !== "since");
  const straySince = [...since.keys()].some((id) => id === "" || !named.has(id)) || [...since.values()].some((tip) => tip === "");
  if (positional.length === 0 || positional.some((arg) => arg.startsWith("-") || arg.startsWith("=")) || strayFlag || straySince) {
    console.error(HANDOFF_USAGE);
    return 2;
  }
  const tasks = positional.map((arg): HandoffTask => {
    const eq = arg.indexOf("=");
    const id = eq === -1 ? arg : arg.slice(0, eq);
    const tip = since.get(id);
    return { id, ...(eq === -1 ? {} : { scope: arg.slice(eq + 1) }), ...(tip === undefined ? {} : { since: tip }) };
  });
  const result = handoff(env, tasks);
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
  "usage: push.ts status <X> --reviewed <id>=<tip> …",
  "       push.ts push <X> --subject <subject> --reviewed <id>=<tip> … [--full --checked <sha>] [--structure-approved]",
  "       push.ts clean [--ids a,b]",
].join("\n");

function reviewedOf(flags: Map<string, string[]>): ReviewedTask[] | undefined {
  const pairs = (flags.get("reviewed") ?? []).flatMap((value) => value.split(",")).filter((pair) => pair !== "");
  const tasks = pairs.map((pair) => {
    const eq = pair.indexOf("=");
    return { id: eq === -1 ? "" : pair.slice(0, eq), tip: eq === -1 ? "" : pair.slice(eq + 1) };
  });
  return tasks.length === 0 || tasks.some((task) => task.id === "" || task.tip === "") ? undefined : tasks;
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

function statusLines(status: PushStatus): string[] {
  const { coverage } = status;
  const covered = coverage.files.filter((file) => file.state === "covered").length;
  return [
    `candidate: ${status.x} tree ${status.tree}`,
    `upstream: origin/main ${status.upstream}${status.contained ? "" : " — not an ancestor of the candidate; rebase the branch you push from onto it"}`,
    `coverage: ${covered} of ${coverage.files.length} file(s) covered by ${coverage.covering.join(", ") || "no task"}`,
    ...staleLines(coverage.stale),
    ...(coverage.uncovered.length === 0 ? [] : [`uncovered: ${coverage.uncovered.join(", ")}`]),
    `structure: ${status.structure.length === 0 ? "nothing new" : status.structure.join("; ")}`,
    `check: ${status.checked ? `green on tree ${status.tree.slice(0, 8)}` : "not yet green on this tree"}`,
  ];
}

function cleanLines(report: CleanReport): string[] {
  return [
    ...report.items.map((entry) => `${entry.state.padEnd(9)} ${entry.item} — ${entry.detail}`),
    `clean: ${report.green ? "green" : "needs attention"}`,
  ];
}

/** Runs the `push` skill's script over `argv` — its `status`, `push` or `clean` step — printing its report and answering the exit code; `sweep.tmp` is where its clean sweeps. @public */
export function pushScript(argv: readonly string[], env: WorkflowEnv, sweep: Pick<CleanOptions, "tmp"> = {}): number {
  const [step, ...rest] = argv;
  const { positional, flags } = split(rest);
  const reviewed = reviewedOf(flags);
  const x = positional[0];
  if (step === "status" && x !== undefined && reviewed !== undefined) {
    const status = pushStatus(env, { x, reviewed });
    if (!status.ok) {
      console.error(`status stopped: ${status.error}`);
      return 1;
    }
    for (const line of statusLines(status.data)) console.log(line);
    return 0;
  }
  const subject = flags.get("subject")?.at(-1);
  if (step === "push" && x !== undefined && reviewed !== undefined && subject !== undefined) {
    const checked = flags.get("checked")?.at(-1);
    const pushed = push(env, {
      x,
      subject,
      reviewed,
      ...(flags.has("full") ? { full: true } : {}),
      ...(checked === undefined ? {} : { checked }),
      ...(flags.has("structure-approved") ? { structureApproved: true } : {}),
      ...sweep,
    });
    if (!pushed.ok) {
      console.error(`push stopped: ${pushed.error}`);
      return 1;
    }
    const { s, tree, main, line: from, clean: cleaned } = pushed.data;
    const replay = from === "main" ? [] : [`line: ${from} replayed onto ${s}`];
    for (const line of [`pushed ${s} for ${pushed.data.x}: tree equal (${tree})`, `main: ${main}`, ...replay, ...cleanLines(cleaned)])
      console.log(line);
    return 0;
  }
  if (step === "clean" && positional.length === 0) {
    const ids = (flags.get("ids") ?? []).flatMap((value) => value.split(",")).filter((id) => id !== "");
    const report = clean(env, { ids, ...sweep });
    for (const line of cleanLines(report)) console.log(line);
    return report.green ? 0 : 1;
  }
  console.error(PUSH_USAGE);
  return 2;
}
