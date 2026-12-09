import { join } from "node:path";

import { createCheckStep } from "../../gate/builders";
import { createCheckResult, createFailure } from "../../gate/finding";
import type { CheckResult, CheckStep, StepOptions } from "../../gate/types";
import { defaultEvalEnv, listTaskIds } from "./commands";
import { checkTask } from "./run";
import { readHead } from "./scaffold";
import { loadTask } from "./spec";
import type { EvalEnv } from "./types";

/** Runs `checkTask` over every task under `env.evalsDir`, one `fail` finding per problem. */
export function checkEvalTasks(env: EvalEnv): CheckResult {
  const ids = listTaskIds(env.evalsDir);
  if (ids.length === 0) return createCheckResult([createFailure(`no eval tasks under ${env.evalsDir}`)], "");
  const head = readHead(env.checkout, env.spawn);
  const findings = ids.flatMap((id) => {
    const file = `tests/evals/${id}/task.json`;
    try {
      return checkTask(env, loadTask(join(env.evalsDir, id)), head).map((problem) => createFailure(`${id}: ${problem}`, { file }));
    } catch (error) {
      return [createFailure(`${id}: ${error instanceof Error ? error.message : String(error)}`, { file })];
    }
  });
  return createCheckResult(findings, `${ids.length} eval tasks checked`);
}

/** `eval check` as a gate row. */
export function evalCheckStep(options: StepOptions = {}, env: EvalEnv = defaultEvalEnv(() => {})): CheckStep {
  return createCheckStep("eval:check", () => checkEvalTasks(env), options);
}
