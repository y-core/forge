import type { D1PreparedStatement, D1Queryable, D1Result } from "../../storage/db/types";
import type { QueryRecorder, RecordedStatement } from "./types";

interface PreparedSource {
  readonly original: D1PreparedStatement;
  readonly text: string;
  readonly params: readonly unknown[];
}

/** Wraps `target` in a binding that keeps every statement sent through it, with its rows and D1's own meta, and counts the calls. @public */
export function createQueryRecorder(target: D1Queryable): QueryRecorder {
  const sources = new WeakMap<D1PreparedStatement, PreparedSource>();
  const statements: RecordedStatement[] = [];
  let calls = 0;

  const keep = ({ text, params }: PreparedSource, call: number, result: D1Result): void => {
    statements.push({ text, params, call, rows: result.results, meta: result.meta });
  };

  const track = (source: PreparedSource): D1PreparedStatement => {
    const send = async <T>(run: () => Promise<D1Result<T>>): Promise<D1Result<T>> => {
      calls += 1;
      const call = calls;
      const result = await run();
      keep(source, call, result);
      return result;
    };

    const tracked: D1PreparedStatement = {
      bind: (...values) => track({ ...source, original: source.original.bind(...values), params: values }),
      run: () => send(() => source.original.run()),
      all: <T>() => send(() => source.original.all<T>()),
    };
    sources.set(tracked, source);
    return tracked;
  };

  const sourceOf = (statement: D1PreparedStatement): PreparedSource => {
    const source = sources.get(statement);
    if (source === undefined) throw new TypeError("a recorded batch takes only statements its own binding prepared");
    return source;
  };

  return {
    binding: {
      prepare: (text) => track({ original: target.prepare(text), text, params: [] }),
      async batch<T>(batched: D1PreparedStatement[]) {
        const sent = batched.map(sourceOf);
        calls += 1;
        const call = calls;
        const results = await target.batch<T>(sent.map((source) => source.original));
        for (const [index, result] of results.entries()) keep(sent[index] as PreparedSource, call, result);
        return results;
      },
    },
    recording: () => ({ calls, statements: [...statements] }),
  };
}
