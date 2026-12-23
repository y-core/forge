import type { PlanStep, TestD1 } from "./types";

/** Asks the test database how it would run `query`, binding `params` as the client would. @public */
export async function explainPlan(d1: TestD1, query: string, params: readonly unknown[] = []): Promise<PlanStep[]> {
  const res = await d1.binding
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .bind(...params)
    .all<{ id: number; parent: number; detail: string }>();
  return res.results.map(({ id, parent, detail }) => ({ id, parent, detail }));
}

const quoted = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when some step reaches its rows through the named index. @public */
export function hasIndexLookup(plan: readonly PlanStep[], index: string): boolean {
  const pattern = new RegExp(`\\bUSING (?:COVERING )?INDEX ${quoted(index)}(?:\\s|$)`);
  return plan.some((step) => pattern.test(step.detail));
}

/** True when some step reads every entry of the named index, which `hasIndexLookup` also answers true for. @public */
export function hasIndexScan(plan: readonly PlanStep[], index: string): boolean {
  const pattern = new RegExp(`^SCAN .+ USING (?:COVERING )?INDEX ${quoted(index)}(?:\\s|$)`);
  return plan.some((step) => pattern.test(step.detail));
}

/** True when some step reads every row of a table with no index to narrow it; `name` is what the query calls the table, its alias where it gives one. @public */
export function hasTableScan(plan: readonly PlanStep[], name: string): boolean {
  const pattern = new RegExp(`^SCAN ${quoted(name)}(?: LEFT-JOIN)?$`);
  return plan.some((step) => pattern.test(step.detail));
}
