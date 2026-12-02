import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { commitOf, git, isAncestor, runCheck, TASK_CHECK, type WorkflowEnv } from "./git";
import { commitMessageFault, refuseMessage } from "./message";
import { formatScope, loadScope, parseScope, type RecordedScope, recordScope, taskId } from "./scope";

/** One task to hand off, and its scope as `<base>..<tip>[ -- <paths>]`; the scope defaults to `dev..task/<id>`, or to the branch's fork point from `dev` once `dev` was rewritten under it. @public */
export interface HandoffTask {
  readonly id: string;
  readonly scope?: string;
  /** The reviewed tip a reopened task was judged at, which the brief names so only the change since is read again; after a rebase, with the base of the scope it ended. */
  readonly since?: string;
  /** The task is a promotion's integrated review: its scope is `origin/main..<X>` whole, and the brief marks it to be read for coherence across tasks. */
  readonly integrated?: boolean;
}

/** A task whose scope is recorded and whose tip's tree is checked green. @public */
export interface HandedOff {
  readonly id: string;
  readonly scope: RecordedScope;
  /** What the task's resolution starts with when it moves to `review`. */
  readonly resolution: string;
  /** Where the task check's whole stream was written. */
  readonly log: string;
  /** Whether a green log for the tip's tree was reused, so the check did not run. */
  readonly cached: boolean;
}

/** The recorded scopes, and the brief the `cc-reviewer` dispatch carries verbatim. @public */
export interface HandoffReport {
  readonly tasks: readonly HandedOff[];
  readonly brief: string;
}

function messageFault(cwd: string, base: string, tip: string): Result<void, string> {
  const shas = git(cwd, "rev-list", "--reverse", `${base}..${tip}`);
  if (!shas.ok) return shas;
  for (const sha of shas.data.split("\n").filter((line) => line !== "")) {
    const message = git(cwd, "log", "-1", "--format=%B", sha);
    const fault = message.ok ? commitMessageFault(cwd, message.data) : message.error;
    if (fault !== undefined) return err(`commit ${sha.slice(0, 8)}: ${refuseMessage(fault)}`);
  }
  return ok(undefined);
}

// A promotion rewrites dev under a branch cut from it, so the branch's own commits start at its fork point in dev's reflog.
function defaultScope(cwd: string, id: string): Result<string, string> {
  const checked = taskId(id);
  if (!checked.ok) return checked;
  const branch = `task/${id}`;
  const tip = commitOf(cwd, `refs/heads/${branch}`);
  if (!tip.ok) return err(`the scope's tip \`${branch}\` names no commit`);
  const dev = commitOf(cwd, "refs/heads/dev");
  if (dev.ok && isAncestor(cwd, dev.data, tip.data)) return ok(`${dev.data}..${branch}`);
  const fork = git(cwd, "merge-base", "--fork-point", "refs/heads/dev", branch);
  if (fork.ok && fork.data !== "") return ok(`${fork.data}..${branch}`);
  const why = dev.ok ? `dev is not an ancestor of ${branch} and has no fork point with it` : "there is no dev to take the scope's base from";
  return err(`${why} — name the scope as ${id}=<base>..${branch}`);
}

// A rebase onto a moved dev leaves the reviewed tip off the new tip's history, so `since..tip` would hold dev's own changes; the old scope is named instead, for a range-diff.
/** The base of the reviewed scope ending at `since` when `since` is no ancestor of `tip`: the recorded one when the record still ends there, else their merge base. */
function sinceBase(cwd: string, id: string, since: string, tip: string): Result<string | undefined, string> {
  if (isAncestor(cwd, since, tip)) return ok(undefined);
  const recorded = loadScope(cwd, id);
  if (recorded.ok && recorded.data?.tip === since) return ok(recorded.data.base);
  const fork = git(cwd, "merge-base", since, tip);
  return fork.ok && fork.data !== "" ? ok(fork.data) : err(`since ${since.slice(0, 8)} shares no history with the tip ${tip.slice(0, 8)}`);
}

function oneTask(env: WorkflowEnv, task: HandoffTask): Result<HandedOff, string> {
  const { cwd } = env;
  const say = env.log ?? ((line: string) => console.log(line));
  const named = task.scope === undefined ? defaultScope(cwd, task.id) : ok(task.scope);
  if (!named.ok) return err(`${task.id}: ${named.error}`);
  const text = named.data;
  const scope = parseScope(cwd, text);
  if (!scope.ok) return err(`${task.id}: ${scope.error}`);
  const { base, tip } = scope.data;
  if (base === tip) return err(`${task.id}: the scope \`${text}\` holds no commit, so there is nothing to review`);
  if (task.integrated === true && scope.data.paths.length > 0)
    return err(`${task.id}: an integrated review reads the promotion whole, so its scope \`${text}\` names no paths`);
  const messages = messageFault(cwd, base, tip);
  if (!messages.ok) return err(`${task.id}: ${messages.error}`);

  say(`${task.id}: checking ${tip.slice(0, 8)}'s tree with \`${(env.check ?? TASK_CHECK).join(" ")}\``);
  const checked = runCheck(env, tip);
  if (!checked.ok) return err(`${task.id}: not handed off — ${checked.error}`);
  const since = task.since === undefined ? undefined : git(cwd, "rev-parse", "--verify", "--quiet", `${task.since}^{commit}`);
  if (since !== undefined && !since.ok) return err(`${task.id}: since \`${task.since ?? ""}\` names no commit`);
  const oldBase = since === undefined ? ok(undefined) : sinceBase(cwd, task.id, since.data, tip);
  if (!oldBase.ok) return err(`${task.id}: ${oldBase.error}`);
  const recorded = recordScope(cwd, task.id, scope.data, since?.data, oldBase.data);
  if (!recorded.ok) return err(`${task.id}: ${recorded.error}`);
  const label = env.check === undefined ? "verify:unit" : env.check.join(" ");
  return ok({
    id: task.id,
    scope: recorded.data,
    resolution: `scope: ${formatScope(recorded.data)}; check: ${label} green;`,
    log: checked.data.log,
    cached: checked.data.cached,
  });
}

function briefLine(scope: RecordedScope, integrated: boolean): string {
  const old = scope.sinceBase === undefined ? "" : `${scope.sinceBase.slice(0, 8)}..`;
  const since = scope.since === undefined ? "" : ` since ${old}${scope.since.slice(0, 8)}`;
  return `scope: ${scope.id} ${formatScope(scope, 8)}${since}${integrated ? " integrated" : ""}`;
}

/** Checks each task's commit messages and its tip's tree, records its scope, and returns the reviewer's brief. @public */
export function handoff(env: WorkflowEnv, tasks: readonly HandoffTask[]): Result<HandoffReport, string> {
  if (tasks.length === 0) return err("name at least one task id to hand off");
  const done: HandedOff[] = [];
  for (const task of tasks) {
    const result = oneTask(env, task);
    if (!result.ok) return result;
    done.push(result.data);
  }
  const brief = [
    `handoff: ${done.length} task(s) in review`,
    `ids: ${done.map((task) => task.id).join(", ")}`,
    ...done.map((task, i) => briefLine(task.scope, tasks[i]?.integrated === true)),
  ].join("\n");
  return ok({ tasks: done, brief });
}
