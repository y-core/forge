import { ESC, hasAnsi, RESET, SGR_PATTERN } from "./ansi";
import type { WidthOptions } from "./types";
import type { Align } from "./types";
import { measureStringWidth, truncate } from "./width";

/** Pads `input` out to `width` columns as `measureStringWidth` measures it, putting the slack where `align` says. @public */
export function padAlign(input: string, width: number, align: Align = "left", options?: WidthOptions): string {
  const slack = Math.max(0, width - measureStringWidth(input, options));
  if (slack === 0) return input;
  if (align === "right") return " ".repeat(slack) + input;
  if (align === "center") {
    const left = Math.floor(slack / 2);
    return " ".repeat(left) + input + " ".repeat(slack - left);
  }
  return input + " ".repeat(slack);
}

function hardBreak(word: string, width: number, options: WidthOptions | undefined, out: string[]): string {
  let rest = word;
  while (measureStringWidth(rest, options) > width) {
    const head = truncate(rest, width, { ...options, ellipsis: "" });
    if (head.index === 0) return rest;
    out.push(rest.slice(0, head.index));
    rest = rest.slice(head.index);
  }
  return rest;
}

const RE_SGR = new RegExp(SGR_PATTERN, "g");

function cancels(closer: number, open: number): boolean {
  if (closer === 0) return true;
  if (closer === 39) return (open >= 30 && open <= 38) || (open >= 90 && open <= 97);
  if (closer === 49) return (open >= 40 && open <= 48) || (open >= 100 && open <= 107);
  if (closer === 22) return open === 1 || open === 2;
  return closer - 20 === open;
}

const CLOSERS = new Set([0, 22, 23, 24, 27, 28, 29, 39, 49]);

function parseSgrParameters(list: string): { raw: string; code: number }[] {
  const codes = list.split(";").map((part) => Number.parseInt(part, 10) || 0);
  const parameters: { raw: string; code: number }[] = [];
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] ?? 0;
    const extended = code === 38 || code === 48 ? (codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0) : 0;
    parameters.push({ raw: `${ESC}[${codes.slice(i, i + 1 + extended).join(";")}m`, code });
    i += extended;
  }
  return parameters;
}

function rebalance(lines: readonly string[]): string[] {
  let active: { raw: string; code: number }[] = [];

  return lines.map((line) => {
    const prefix = active.map((entry) => entry.raw).join("");
    for (const match of line.matchAll(RE_SGR)) {
      for (const parameter of parseSgrParameters(match[1] ?? "")) {
        if (CLOSERS.has(parameter.code)) active = active.filter((entry) => !cancels(parameter.code, entry.code));
        else active.push(parameter);
      }
    }
    return active.length === 0 && prefix === "" ? line : `${prefix}${line}${active.length === 0 ? "" : RESET}`;
  });
}

/** Wraps `input` to `width` columns, greedily and on spaces, returning one string per line. @public */
export function wrapLines(input: string, width: number, options?: WidthOptions): string[] {
  if (width <= 0) return input.split("\n");

  const lines: string[] = [];
  for (const paragraph of input.split("\n")) {
    if (paragraph === "") {
      lines.push("");
      continue;
    }

    let current = "";
    for (const word of paragraph.split(" ")) {
      const candidate = current === "" ? word : `${current} ${word}`;
      if (measureStringWidth(candidate, options) <= width) {
        current = candidate;
        continue;
      }
      if (current !== "") lines.push(current);
      current = measureStringWidth(word, options) > width ? hardBreak(word, width, options, lines) : word;
    }
    lines.push(current);
  }

  return hasAnsi(input) ? rebalance(lines) : lines;
}
