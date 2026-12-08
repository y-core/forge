import { describe, expect, test } from "bun:test";

import { DIALECT_HANDLERS, parseDialect } from "./dialect.fixture";
import { parseMarkdown } from "./document";
import { renderMarkdownHtml } from "./html";
import { atSize, PATHOLOGICAL_SHAPES } from "./pathological.fixture";
import { SPEC_SCHEMA } from "./spec-schema.fixture";
import { defineMarkdownSyntax, MAX_CONSTRUCT_LENGTH } from "./syntax";
import type { MarkdownExtensionInline, MarkdownSyntax } from "./types";
import { walkMarkdown } from "./walk";

const SMALL = 8 * 1024;
const GROWTH = 8;
const LARGE = SMALL * GROWTH;
const MAX_RATIO = 3 * GROWTH;
const MAX_COST_OF_PLAIN = 8;
const PLAIN_LINE = "plain words in a paragraph line\n\n";
const RUNS = 5;
const LOOKBEHIND = 2;
// A pause from the collector or the rest of the gate only ever adds time, so every budget is held by the fastest of several runs.
const ATTEMPTS = 3;

const PERCENT = 0x25;
const NO_MATCH = { type: "x" } as unknown as MarkdownExtensionInline;

function countOf(source: string, char: string): number {
  return source.split(char).length - 1;
}

function render(source: string, syntax?: MarkdownSyntax): void {
  renderMarkdownHtml(parseMarkdown(source, syntax), { schema: SPEC_SCHEMA });
}

function elapsed(work: (source: string) => void, source: string, times: number): number {
  const started = performance.now();
  for (let run = 0; run < times; run++) work(source);
  return performance.now() - started;
}

function fastestRatio(options: { work: (source: string) => void; base: string; heavy: string; batch: number; bound: number }): number {
  const { work, base, heavy, batch, bound } = options;
  work(base);
  work(heavy);
  let fastestBases = Infinity;
  let fastestHeavy = Infinity;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    for (let run = 0; run < RUNS; run++) {
      fastestBases = Math.min(fastestBases, elapsed(work, base, batch));
      fastestHeavy = Math.min(fastestHeavy, elapsed(work, heavy, 1));
    }
    if ((batch * fastestHeavy) / fastestBases <= bound) break;
  }
  return (batch * fastestHeavy) / fastestBases;
}

function growthOf(small: string, large: string): number {
  return fastestRatio({ work: render, base: small, heavy: large, batch: GROWTH, bound: MAX_RATIO });
}

describe("parseMarkdown and render grow linearly", () => {
  for (const shape of PATHOLOGICAL_SHAPES) {
    test(`${shape.name}: growing the input ${GROWTH}× costs at most ${MAX_RATIO}× the time`, () => {
      expect(growthOf(atSize(shape, SMALL), atSize(shape, LARGE))).toBeLessThanOrEqual(MAX_RATIO);
    }, 60_000);
  }
});

describe("renderMarkdownHtml on a long run of spaces or tabs with no line ending", () => {
  const RUN = 200_000;
  const BOUND_MS = 1_000;
  const LONG_RUNS = [
    { name: "spaces, without breaks", run: " ", breaks: false },
    { name: "spaces, with breaks", run: " ", breaks: true },
    { name: "tabs, without breaks", run: "\t", breaks: false },
    { name: "tabs, with breaks", run: "\t", breaks: true },
  ];

  for (const { name, run, breaks } of LONG_RUNS)
    test(`${name}: renders ${RUN} of them inside a paragraph, unchanged, within ${BOUND_MS} ms`, () => {
      const text = "a" + run.repeat(RUN) + "b";
      const document = parseMarkdown(text);
      const started = performance.now();
      const html = renderMarkdownHtml(document, { schema: SPEC_SCHEMA, breaks });
      const took = performance.now() - started;
      expect(html).toBe(`<p>${text}</p>`);
      expect(took).toBeLessThan(BOUND_MS);
    });
});

describe("an extension's lookahead keeps it linear", () => {
  test("a scan failing after its whole maxLength at every trigger reads at most lookbehind + maxLength per trigger", () => {
    let calls = 0;
    let read = 0;
    const syntax = defineMarkdownSyntax({
      inline: [
        {
          name: "unclosed",
          triggers: [PERCENT],
          maxLength: MAX_CONSTRUCT_LENGTH,
          scan: (content, at, limit) => {
            calls += 1;
            read += limit - at;
            for (let end = at + 1; end + 1 < limit; end++)
              if (content[end] === "%" && content[end + 1] === "%") return { end: end + 2, node: NO_MATCH };
            return null;
          },
        },
      ],
    });
    const unit = "%" + "a".repeat(40) + " ";
    const source = unit.repeat(Math.ceil((4 * MAX_CONSTRUCT_LENGTH) / unit.length));
    render(source, syntax);
    expect(calls).toBe(countOf(source, "%"));
    expect(read).toBeLessThanOrEqual(calls * MAX_CONSTRUCT_LENGTH);
  });

  test("a scan that ignores its limit sees only its window", () => {
    let calls = 0;
    let widest = 0;
    const syntax = defineMarkdownSyntax({
      inline: [
        {
          name: "unbounded",
          triggers: [PERCENT],
          maxLength: 8,
          scan: (content, at) => {
            calls += 1;
            widest = Math.max(widest, content.length);
            for (let end = at + 1; end < content.length; end++) if (content[end] === "!") return { end: end + 1, node: NO_MATCH };
            return null;
          },
        },
      ],
    });
    const source = "%a ".repeat(1024);
    render(source, syntax);
    expect(widest).toBeLessThanOrEqual(LOOKBEHIND + 8);
    expect(calls).toBe(countOf(source, "%"));
  });
});

function processUnderDialect(source: string): void {
  const document = parseDialect(source);
  renderMarkdownHtml(document, { schema: SPEC_SCHEMA, handlers: DIALECT_HANDLERS });
  walkMarkdown(document, () => undefined);
}

describe("64 KiB of every pathological shape costs a bounded multiple of 64 KiB of plain paragraphs", () => {
  const plain = PLAIN_LINE.repeat(Math.floor(LARGE / PLAIN_LINE.length));
  for (const shape of PATHOLOGICAL_SHAPES) {
    test(`${shape.name}: parses under the dialect, renders and walks within ${MAX_COST_OF_PLAIN}× the plain 64 KiB`, () => {
      const heavy = atSize(shape, LARGE);
      const costOfPlain = fastestRatio({ work: processUnderDialect, base: plain, heavy, batch: MAX_COST_OF_PLAIN, bound: MAX_COST_OF_PLAIN });
      expect(costOfPlain).toBeLessThanOrEqual(MAX_COST_OF_PLAIN);
    }, 60_000);
  }
});
