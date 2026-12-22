import { existsSync, readFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";

import type { ExportsMap } from "../../../src/tooling/gate/checks/types";
import { createFailure, createWarning } from "../../../src/tooling/gate/finding";
import type { Finding } from "../../../src/tooling/gate/types";

/** The wrapped-line counts past which a document warns and then fails. @public */
export interface SizeBand {
  warn: number;
  fail: number;
}

/** A governing document's band. @internal */
export const DOC_SIZE: SizeBand = { warn: 300, fail: 350 };

/** A README's band, per published subpath it documents. @internal */
export const README_SIZE: SizeBand = { warn: 500, fail: 600 };

const DEFAULT_WRAP_WIDTH = 148;

const SENTENCE = { warn: 30, fail: 40 } as const;
const PARAGRAPH_SENTENCES = 6;
const CELL_WORDS = 40;

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^\s*\|?[\s:|-]+\|?\s*$/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const THEMATIC_BREAK = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HTML_COMMENT = /<!--.*?-->/g;
const CODE_SPAN = /(`+)(?:(?!\1).)+?\1/g;
const IMAGE_OR_LINK = /!?\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g;
const URL = /<https?:[^>]*>|https?:\/\/\S+/g;
const HTML_TAG = /<\/?[A-Za-z][^>]*>/g;
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|cf|approx|Fig)\./gi;
const SENTENCE_BREAK = /(?<=[.!?]["'”’)\]*_]*)\s+(?=[^\s\p{Ll}])/u;
const WORD = /[\p{L}\p{N}]/u;
const SHALL = /\bshall\b/i;
const RULE_MARKER = /<!--\s*rule:\s*([a-z0-9-]+)/;

/** The column prose wraps at: the `printWidth` of `root`'s `.oxfmtrc.json`, or 148 where the file or the key is absent. @internal */
export function readWrapWidth(root: string): number {
  const file = resolve(root, ".oxfmtrc.json");
  if (!existsSync(file)) return DEFAULT_WRAP_WIDTH;
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON, so the docs check cannot read its \`printWidth\` — fix the file`, { cause: error });
  }
  const width = (config as { printWidth?: unknown } | null)?.printWidth;
  return typeof width === "number" && Number.isInteger(width) && width > 0 ? width : DEFAULT_WRAP_WIDTH;
}

/** How many lines `source` fills once wrapped at the prose column, every line counted, a table row as long as it runs. @internal */
export function countWrappedLines(source: string, width = DEFAULT_WRAP_WIDTH): number {
  const lines = (source.endsWith("\n") ? source.slice(0, -1) : source).split("\n");
  return lines.reduce((total, line) => total + Math.max(1, Math.ceil([...line].length / width)), 0);
}

/** A document past its band of wrapped lines at `width`; `scale` multiplies the band, as a README's does by the subpaths it documents. @internal */
export function validateDocSize(
  file: string,
  source: string,
  band: SizeBand,
  { scale = 1, width = DEFAULT_WRAP_WIDTH }: { scale?: number; width?: number } = {},
): Finding[] {
  const count = countWrappedLines(source, width);
  const per = scale === 1 ? "" : ` (${scale} published subpaths)`;
  const fix = "cut what a test, a type or the register already says, or split the document";
  if (count > band.fail * scale)
    return [createFailure(`${count} wrapped lines exceeds the ${band.fail * scale}-line limit${per} — ${fix}`, { file })];
  if (count > band.warn * scale)
    return [createWarning(`${count} wrapped lines exceeds the ${band.warn * scale}-line target${per} — ${fix}`, { file })];
  return [];
}

/** How many published subpaths each README documents: a subpath counts toward the README nearest above its target file. @internal */
export function countSubpathsByReadme(exports: ExportsMap, readmes: ReadonlySet<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [key, value] of Object.entries(exports)) {
    if (key.includes("*")) continue;
    const target = typeof value === "string" ? value : (value.import ?? value.types);
    if (target === undefined) continue;
    let dir = dirname(posix.normalize(target));
    for (;;) {
      const readme = dir === "." ? "README.md" : `${dir}/README.md`;
      if (readmes.has(readme)) {
        counts.set(readme, (counts.get(readme) ?? 0) + 1);
        break;
      }
      if (dir === ".") break;
      dir = dirname(dir);
    }
  }
  return counts;
}

interface Block {
  text: string;
  starts: { offset: number; line: number }[];
}

function flattenInline(line: string): string {
  return line
    .replace(HTML_COMMENT, " ")
    .replace(CODE_SPAN, " Code ")
    .replace(IMAGE_OR_LINK, "$1")
    .replace(URL, " Url ")
    .replace(HTML_TAG, " ")
    .replace(ABBREVIATION, (match) => match.replaceAll(".", ""));
}

function blankFrontmatter(lines: readonly string[]): string[] {
  const out = [...lines];
  if (out[0] !== "---") return out;
  const close = out.indexOf("---", 1);
  for (let i = 0; i <= (close === -1 ? 0 : close); i++) out[i] = "";
  return out;
}

function blankMultilineComments(lines: readonly string[]): string[] {
  let open = false;
  return lines.map((line) => {
    if (open) {
      const end = line.indexOf("-->");
      if (end === -1) return "";
      open = false;
      return line.slice(end + 3);
    }
    const start = line.replace(HTML_COMMENT, "").indexOf("<!--");
    if (start === -1) return line;
    open = true;
    return line.replace(HTML_COMMENT, "").slice(0, start);
  });
}

function countWords(text: string): number {
  return text.split(/\s+/).filter((token) => WORD.test(token)).length;
}

function splitCells(row: string): string[] {
  return row
    .trim()
    .replace(/^\||\|$/g, "")
    .replace(/\\\|/g, " ")
    .split("|");
}

/** Sentences past the word bands, paragraphs past the sentence limit and table cells past the word limit, on lines `stripFences` has already blanked code out of. @internal */
export function validateProseLength(file: string, stripped: readonly string[]): Finding[] {
  const lines = blankMultilineComments(blankFrontmatter(stripped));
  const findings: Finding[] = [];
  const blocks: Block[] = [];
  let current: Block | undefined;
  const close = (): void => {
    if (current !== undefined && current.text.trim() !== "") blocks.push(current);
    current = undefined;
  };

  lines.forEach((raw, index) => {
    const line = index + 1;
    const unquoted = raw.replace(/^\s{0,3}(?:>\s?)+/, "");
    if (unquoted.trim() === "" || HEADING.test(unquoted) || LINK_DEFINITION.test(unquoted) || THEMATIC_BREAK.test(unquoted)) {
      close();
      return;
    }
    if (TABLE_ROW.test(unquoted)) {
      close();
      if (TABLE_RULE.test(unquoted)) return;
      for (const cell of splitCells(flattenInline(unquoted.replace(/\\\|/g, " ")))) {
        const words = countWords(cell);
        if (words > CELL_WORDS) {
          findings.push(
            createFailure(`table cell runs ${words} words (max ${CELL_WORDS}) — cut it, or move the detail to prose below the table`, {
              file,
              line,
            }),
          );
        }
      }
      return;
    }
    if (LIST_ITEM.test(unquoted)) close();
    const text = flattenInline(unquoted.replace(LIST_ITEM, "")).trim();
    current ??= { text: "", starts: [] };
    current.starts.push({ offset: current.text.length, line });
    current.text += `${text} `;
  });
  close();

  for (const block of blocks) {
    const sentences: { text: string; line: number }[] = [];
    let offset = 0;
    for (const sentence of block.text.split(SENTENCE_BREAK)) {
      const at = block.text.indexOf(sentence, offset);
      offset = at + sentence.length;
      const line = block.starts.findLast((start) => start.offset <= at)?.line ?? block.starts[0]?.line ?? 1;
      if (countWords(sentence) > 0) sentences.push({ text: sentence, line });
    }
    for (const { text, line } of sentences) {
      const words = countWords(text);
      if (words > SENTENCE.fail) {
        findings.push(
          createFailure(`sentence runs ${words} words (fail above ${SENTENCE.fail}) — split it in two or cut a clause`, { file, line }),
        );
      } else if (words > SENTENCE.warn) {
        findings.push(createWarning(`sentence runs ${words} words (warn above ${SENTENCE.warn}) — split it or cut a clause`, { file, line }));
      }
    }
    if (sentences.length > PARAGRAPH_SENTENCES) {
      findings.push(
        createFailure(
          `paragraph holds ${sentences.length} sentences (max ${PARAGRAPH_SENTENCES}) — split it, or cut what a test, a type or a README already says`,
          { file, line: block.starts[0]?.line ?? 1 },
        ),
      );
    }
  }
  return findings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** A README stating a rule — a `shall` or a rule marker — where a README is usage only. @internal */
export function validateReadmeStatesNoRule(file: string, stripped: readonly string[]): Finding[] {
  return stripped.flatMap((text, index): Finding[] => {
    const marker = RULE_MARKER.exec(text)?.[1];
    if (marker !== undefined) {
      return [
        createFailure(`rule marker \`${marker}\` in a README — a README is usage only; move the rule's prose to the governing document`, {
          file,
          line: index + 1,
        }),
      ];
    }
    const prose = text.replace(CODE_SPAN, " ").replace(HTML_COMMENT, " ");
    if (!SHALL.test(prose)) return [];
    return [
      createFailure("`shall` in a README states a rule — say what the code does, and leave the rule to the register", { file, line: index + 1 }),
    ];
  });
}
