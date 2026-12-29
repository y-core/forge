import { captureResult, err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { openTestD1 } from "./open";
import { explainPlan } from "./plan";
import { evaluateQueryBudget, listDistinctStatements } from "./query-budget";
import { createQueryRecorder } from "./query-recorder";
import type { OperationRuns, PlanStep, QueryBudgetDeclaration, QueryOperation, QueryOperationRun, QueryRecording, TestD1 } from "./types";

/** Declares the operations whose D1 queries are measured, and the budget each is held to. @public */
export function defineQueryBudgets(declaration: QueryBudgetDeclaration): QueryBudgetDeclaration {
  return declaration;
}

function describeRefusal(error: unknown): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : (JSON.stringify(error) ?? String(error));
}

async function recordRun(
  d1: TestD1,
  declaration: QueryBudgetDeclaration,
  operation: QueryOperation,
  { size, items }: Pick<QueryOperationRun, "size" | "items">,
): Promise<Result<QueryRecording, string>> {
  await d1.reset();
  await declaration.seed(d1.binding, size);
  const recorder = createQueryRecorder(d1.binding);
  const ran = await captureResult(async () => operation.run({ db: recorder.binding, size, items }));
  const answer = ran.ok ? ran.data : ran;
  return answer.ok ? ok(recorder.recording()) : err(describeRefusal(answer.error));
}

async function recordRuns(d1: TestD1, declaration: QueryBudgetDeclaration, operation: QueryOperation): Promise<Result<OperationRuns, string>> {
  const { items } = operation;
  const planned: Pick<QueryOperationRun, "size" | "items">[] = [
    { size: "small", items: items?.few ?? 0 },
    { size: "large", items: items?.few ?? 0 },
    ...(items === undefined ? [] : [{ size: "large", items: items.many } as const]),
  ];
  const recordings: QueryRecording[] = [];
  for (const at of planned) {
    const recorded = await recordRun(d1, declaration, operation, at);
    if (!recorded.ok) return recorded;
    recordings.push(recorded.data);
  }
  const [small, large, manyItems] = recordings as [QueryRecording, QueryRecording, QueryRecording?];
  return ok({ small, large, manyItems });
}

async function measureOperation(d1: TestD1, declaration: QueryBudgetDeclaration, operation: QueryOperation): Promise<string[]> {
  const { name, items } = operation;
  if (items !== undefined && items.many <= items.few) {
    return [`${name} — items: \`many\` is ${items.many} and \`few\` is ${items.few}, so no growth with the items can show — raise \`many\``];
  }

  const recorded = await recordRuns(d1, declaration, operation);
  if (!recorded.ok) return [`${operation.name} — refused: ${recorded.error}`];

  const plans = new Map<string, readonly PlanStep[]>();
  for (const { text, params } of listDistinctStatements(recorded.data)) plans.set(text, await explainPlan(d1, text, params));

  const { maxBytes, wideColumns = [] } = declaration;
  return evaluateQueryBudget({ operation: operation.name, budget: operation.budget ?? {}, maxBytes, runs: recorded.data, plans, wideColumns });
}

/** Runs each declared operation over a small and a large seed of one test database, `openTestD1` over `root` where the declaration opens none, and answers what breaks a budget; an empty list is a pass. @public */
export async function measureQueryBudgets(declaration: QueryBudgetDeclaration, options: { readonly root?: string } = {}): Promise<string[]> {
  if (declaration.operations.length === 0) return ["the declaration declares no operation"];

  const d1 = await (declaration.open?.() ?? openTestD1(options));
  try {
    const messages: string[] = [];
    for (const operation of declaration.operations) messages.push(...(await measureOperation(d1, declaration, operation)));
    return messages;
  } finally {
    await d1.dispose();
  }
}
