import { convertToError } from "../../../result/result";
import type { QueryBudgetDeclaration } from "../../../testing/d1/types";
import { loadConfigModule } from "../../cli/config-module";
import type { LoadedConfigModule } from "../../cli/types";
import { createCheckResult, createFailure } from "../finding";
import type { CheckResult } from "../types";
import type { QueryBudgetCheckOptions } from "./types";

/** Where the query-budget check looks for a declaration when `module` names none. @public */
export const DEFAULT_QUERY_BUDGET_MODULE = "tests/query-budget.ts";

interface QueryMeasureModule {
  measureQueryBudgets(declaration: QueryBudgetDeclaration, options: { readonly root: string }): Promise<string[]>;
}

/** Measures each operation the declaration module exports as `queryBudgets`, one finding for each way it breaks its budget. @public */
export async function checkQueryBudget(config: QueryBudgetCheckOptions): Promise<CheckResult> {
  const { root, module = DEFAULT_QUERY_BUDGET_MODULE } = config;
  try {
    const { value: declaration } = (await loadConfigModule<QueryBudgetDeclaration>({
      root,
      path: module,
      explicit: true,
      what: "query budget declaration",
      exportName: "queryBudgets",
      option: "`queryBudget.module`",
    })) as LoadedConfigModule<QueryBudgetDeclaration>;
    // `as string` keeps the optional `wrangler` peer out of a consumer's type-check.
    const { measureQueryBudgets } = (await import("../../../testing/d1/query-measure" as string)) as QueryMeasureModule;
    const messages = await measureQueryBudgets(declaration, { root });
    return createCheckResult(
      messages.map((message) => createFailure(message, { file: module })),
      `all ${declaration.operations.length} operations \`${module}\` declares hold their query budget`,
    );
  } catch (thrown) {
    return createCheckResult([createFailure(convertToError(thrown).message, { file: module })], "");
  }
}
