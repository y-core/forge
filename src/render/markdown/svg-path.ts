const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
const SEGMENT = /([a-df-z])([^a-df-z]*)/gi;

/** How many numbers one run of each path command takes. @internal */
export const SEGMENT_NUMBERS: Readonly<Record<string, number>> = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7 };

function matchNumbers(text: string): string[] {
  return text.match(NUMBER) ?? [];
}

/** Every number a list or path data holds. @internal */
export function numbersIn(text: string): number[] {
  return matchNumbers(text).map(Number);
}

/** Path data's commands in order, each with the numbers that follow it as they are written. @internal */
export function* readSegments(d: string): Generator<{ command: string; written: string[] }> {
  for (const [, command = "", text = ""] of d.matchAll(SEGMENT)) yield { command, written: matchNumbers(text) };
}
