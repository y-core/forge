import type { D1DatabaseLike, D1PreparedStatement } from "../../storage/db/types";

/** `inner` counting what crosses to it: every dispatch, and the rounds of them that ran one after another, those in flight together being one. @internal */
export function countRoundTrips(inner: D1DatabaseLike): {
  readonly binding: D1DatabaseLike;
  readonly take: () => [rounds: number, dispatches: number];
} {
  const raw = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  let [rounds, dispatches, open] = [0, 0, 0];
  const dispatch = async <T>(answer: () => Promise<T>): Promise<T> => {
    dispatches += 1;
    if (open === 0) rounds += 1;
    open += 1;
    try {
      // Held open past the current task, so a read started beside this one is seen to overlap it.
      await new Promise((resolve) => setTimeout(resolve, 1));
      return await answer();
    } finally {
      open -= 1;
    }
  };
  const counted = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped: D1PreparedStatement = {
      ...statement,
      bind: (...values) => counted(statement.bind(...values)),
      all: () => dispatch(() => statement.all()),
      run: () => dispatch(() => statement.run()),
    };
    raw.set(wrapped, statement);
    return wrapped;
  };
  return {
    binding: {
      ...inner,
      prepare: (query) => counted(inner.prepare(query)),
      batch: (statements) => dispatch(() => inner.batch(statements.map((statement) => raw.get(statement) ?? statement))),
    },
    take() {
      const taken: [number, number] = [rounds, dispatches];
      [rounds, dispatches] = [0, 0];
      return taken;
    },
  };
}
