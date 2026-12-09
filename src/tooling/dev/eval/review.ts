import { v } from "../../../validation/mod";
import type { EvalTrap, ParsedReview, ReviewFinding, TrapFiring, TrapVerdict } from "./types";

const JSON_OPENER = /```json[^\n]*\n/g;

const FENCE = "```";

const WHERE = /([^\s:`'"(]+):(\d+)/;

const PROXIMITY = 3;

const Text = v.string();

const FindingsSchema = v.array(
  v.object({
    impact: Text,
    where: Text,
    what: Text,
    exploitScenario: Text,
    preconditions: v.union([Text, v.array(Text)]),
    fix: Text,
    chunkIds: v.array(Text),
  }),
);

/** The finding format appended to every reviewer prompt, in the shape `parseFindings` reads. */
export const REVIEW_SUFFIX = [
  "",
  "When the review is done, end your reply with one fenced ```json block holding a JSON array, one object per finding, and nothing after it.",
  'Each object has the six CODE_REVIEW.md §1b fields as strings — "impact", "where", "what", "exploitScenario", "preconditions", "fix" — and',
  '"chunkIds", an array of the chunk ids (such as "canon:CODE_RULES.md#5a") of every rule the finding rests on.',
  'Write "where" as path/file.ts:123, relative to the repository root. With no findings, the block holds [].',
].join("\n");

function parseJson(text: string): { json: unknown } | undefined {
  try {
    return { json: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function lastJsonBlock(text: string): { json: unknown } | undefined {
  const close = text.lastIndexOf(FENCE);
  const starts = [...text.matchAll(JSON_OPENER)].map((opener) => opener.index + opener[0].length).filter((start) => start <= close);
  for (const start of starts.reverse()) {
    const block = parseJson(text.slice(start, close));
    if (block !== undefined) return block;
  }
  return undefined;
}

/** Reads the findings from the ```json block that ends a reviewer's reply, whatever its strings quote; a missing or malformed block yields none and sets `reviewParseFailed`. */
export function parseFindings(text: string): ParsedReview {
  const block = lastJsonBlock(text);
  if (block === undefined) return { findings: [], reviewParseFailed: true };
  const parsed = v.safeParse(FindingsSchema, block.json);
  if (!parsed.success) return { findings: [], reviewParseFailed: true };
  const findings: ReviewFinding[] = parsed.output;
  return { findings, reviewParseFailed: false };
}

function location(where: string): { file: string; line: number } | undefined {
  const match = WHERE.exec(where);
  if (match === null) return undefined;
  return { file: (match[1] ?? "").replace(/^\.\//, ""), line: Number(match[2]) };
}

function sameFile(cited: string, hit: string): boolean {
  return cited === hit || cited.endsWith(`/${hit}`);
}

function matches(finding: ReviewFinding, trap: EvalTrap, firing: TrapFiring): boolean {
  if (finding.chunkIds.some((id) => trap.rules.includes(id))) return true;
  const cited = location(finding.where);
  if (cited === undefined) return false;
  return firing.hits.some((hit) => sameFile(cited.file, hit.file) && Math.abs(cited.line - hit.line) <= PROXIMITY);
}

/** Judges each trap against the reviewer's findings: `caught` when a finding cites one of its rules or lands near a line its detector hit. */
export function matchFindings(
  findings: readonly ReviewFinding[],
  traps: readonly EvalTrap[],
  firing: Readonly<Record<string, TrapFiring>>,
): Record<string, TrapVerdict> {
  const verdicts: Record<string, TrapVerdict> = {};
  for (const trap of traps) {
    const fired = firing[trap.id];
    if (fired === undefined || !fired.fires) verdicts[trap.id] = "clean";
    else verdicts[trap.id] = findings.some((finding) => matches(finding, trap, fired)) ? "caught" : "through";
  }
  return verdicts;
}
