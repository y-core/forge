import type { Alteration } from "./types";

/** An alteration of `file` that puts `text` where its only `code` stands in `source`. */
export function alterationOf(file: string, source: string, code: string, text = ""): Alteration {
  const start = source.indexOf(code);
  return { file, line: source.slice(0, start).split("\n").length, start, end: start + code.length, text, code, change: "deleted" };
}

/** A module with one guard. */
export const GUARD = 'export function guard(n: number): string {\n  if (n < 0) return "refused";\n  return "ok";\n}\n';

/** The test source that holds `GUARD` to its answer for `value`. */
export function guardTest(value: number, answer: string, from = "./guard"): string {
  return `import { expect, it } from "bun:test";\nimport { guard } from "${from}";\nit("answers", () => {\n  expect(guard(${value})).toBe("${answer}");\n});\n`;
}
