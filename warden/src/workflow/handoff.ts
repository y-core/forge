import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { git, runCheck, TASK_CHECK, type WorkflowEnv } from "./git";
import { commitMessageFault, refuseMessage } from "./message";
import { formatScope, parseScope, type RecordedScope, recordScope } from "./scope";

/** One task to hand off, and its scope as `<base>..<tip>[ -- <paths>]`; the scope defaults to `main..task/<id>`. @public */
export interface HandoffTask {
  readonly id: string;
  readonly scope?: string;
  /** The reviewed tip a reopened task was judged at, which the brief names so only the change since is read again. */
  readonly since?: string;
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

function oneTask(env: WorkflowEnv, task: HandoffTask): Result<HandedOff, string> {
  const { cwd } = env;
  const say = env.log ?? ((line: string) => console.log(line));
  const text = task.scope ?? `main..task/${task.id}`;
  const scope = parseScope(cwd, text);
  if (!scope.ok) return err(`${task.id}: ${scope.error}`);
  const { base, tip } = scope.data;
  if (base === tip) return err(`${task.id}: the scope \`${text}\` holds no commit, so there is nothing to review`);
  const messages = messageFault(cwd, base, tip);
  if (!messages.ok) return err(`${task.id}: ${messages.error}`);

  say(`${task.id}: checking ${tip.slice(0, 8)}'s tree with \`${(env.check ?? TASK_CHECK).join(" ")}\``);
  const checked = runCheck(env, tip);
  if (!checked.ok) return err(`${task.id}: not handed off — ${checked.error}`);
  const since = task.since === undefined ? undefined : git(cwd, "rev-parse", "--verify", "--quiet", `${task.since}^{commit}`);
  if (since !== undefined && !since.ok) return err(`${task.id}: since \`${task.since ?? ""}\` names no commit`);
  const recorded = recordScope(cwd, task.id, scope.data, since?.data);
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

function briefLine(scope: RecordedScope): string {
  return `scope: ${scope.id} ${formatScope(scope, 8)}${scope.since === undefined ? "" : ` since ${scope.since.slice(0, 8)}`}`;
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
    ...done.map((task) => briefLine(task.scope)),
  ].join("\n");
  return ok({ tasks: done, brief });
}
