import { defineQueryBudgets } from "../src/testing/d1/query-measure";
import type { QueryBudgetDeclaration, TestD1 } from "../src/testing/d1/types";
import { authOperations } from "./query-budget-auth.fixture";
import { issuerOperations } from "./query-budget-issuer.fixture";
import { openSeededAuthD1, SEED_COUNTS } from "./query-budget-seed.fixture";

function declareSeededOperations(): Pick<QueryBudgetDeclaration, "open" | "operations" | "seed"> {
  let seeded: Awaited<ReturnType<typeof openSeededAuthD1>>;
  return {
    async open(): Promise<TestD1> {
      seeded = await openSeededAuthD1();
      return seeded.d1;
    },
    seed: (_, size) => seeded.seed(size),
    operations: [...authOperations, ...issuerOperations].map(({ run, ...operation }) => ({
      ...operation,
      run: (at) => run({ ...at, counts: SEED_COUNTS[at.size], unmeasured: seeded.d1.binding }),
    })),
  };
}

export const queryBudgets = defineQueryBudgets({
  maxBytes: 4_000,
  wideColumns: ["public_key", "secret", "redirect_uris", "post_logout_uris"],
  ...declareSeededOperations(),
});
