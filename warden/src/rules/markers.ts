import { readFileSync } from "node:fs";

import { findRuleMarkers, findSplitRuleMarkers } from "../../../src/tooling/gate/checks/design-parse";
import { parseSections, stripFences } from "../checks/docs";
import { deriveRepoRelativePath } from "../corpus/source";
import type { SourceDoc } from "../types";
import type { AllowMarker, RuleMarkerScan, RuleMarkerSite, SplitRuleMarker } from "./types";

const CODE_SPAN = /(`+).+?\1/g;

const ANY_MARKER = /<!--\s*rule:\s*[^\s>]*?\s*-->/g;

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;

const BLOCK_BOUNDARY = /^\s*(?:#{1,6}\s|-{3,}\s*$|\*{3,}\s*$)/;

function blankCodeSpans(lines: readonly string[], fill: string): string[] {
  return lines.map((line) => line.replace(CODE_SPAN, (span) => fill.repeat(span.length)));
}

/** A document's lines with fenced, indented and inline code blanked. @internal */
export function listProseLines(source: string): string[] {
  return blankCodeSpans(stripFences(source), " ");
}

function opensBlock(lines: readonly string[], index: number, column: number): boolean {
  const line = lines[index] ?? "";
  const before = line.slice(0, column).replace(ANY_MARKER, "");
  if (line.trimStart().startsWith("|")) return before.slice(before.lastIndexOf("|") + 1).trim() === "";
  const item = LIST_ITEM.exec(before);
  if ((item === null ? before : before.slice(item[0].length)).trim() !== "") return false;
  if (item !== null) return true;
  const previous = lines[index - 1];
  return previous === undefined || previous.trim() === "" || BLOCK_BOUNDARY.test(previous);
}

function readBlockAfter(unfenced: readonly string[], judged: readonly string[], index: number, column: number): string {
  const line = judged[index] ?? "";
  const markerEnd = line.indexOf("-->", column) + 3;
  const inTable = line.trimStart().startsWith("|");
  const cellEnd = inTable ? line.indexOf("|", markerEnd) : -1;
  const parts = [(unfenced[index] ?? "").slice(markerEnd, cellEnd === -1 ? undefined : cellEnd)];
  for (let next = index + 1; !inTable && next < unfenced.length; next++) {
    const following = judged[next] ?? "";
    if (following.trim() === "" || BLOCK_BOUNDARY.test(following) || LIST_ITEM.test(following)) break;
    parts.push(unfenced[next] ?? "");
  }
  return parts.join(" ").replace(ANY_MARKER, "").replaceAll("`", "").replace(/\s+/g, " ").trim();
}

function findMarkerColumn(line: string, id: string, from: number): number {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`<!--\\s*rule:\\s*${escaped}\\s*-->`, "g");
  match.lastIndex = from;
  return match.exec(line)?.index ?? from;
}

const ALLOW_MARKER = /(\/\/|\/\*|<!--)\s*warden-allow\s+([a-z0-9]+(?:-[a-z0-9]+)*)/;

const ALLOW_REASON = /^\s+(?:—|--?)\s+(.*?)\s*$/;

const COMMENT_CLOSE: Readonly<Record<string, string>> = { "/*": "*/", "<!--": "-->" };

interface AllowMarkerSpan {
  readonly rule: string;
  readonly start: number;
  readonly end: number;
  readonly reason: string;
}

function locateAllowMarker(line: string): AllowMarkerSpan | undefined {
  const found = ALLOW_MARKER.exec(line);
  if (found === null) return undefined;
  const [opening, opener = "", rule = ""] = found;
  const close = COMMENT_CLOSE[opener];
  const closeAt = close === undefined ? -1 : line.indexOf(close, found.index + opening.length);
  const bodyEnd = closeAt === -1 ? line.length : closeAt;
  const reason = ALLOW_REASON.exec(line.slice(found.index + opening.length, bodyEnd))?.[1] ?? "";
  return { rule, start: found.index, end: closeAt === -1 ? line.length : closeAt + (close?.length ?? 0), reason };
}

/** The line without its allow marker's own comment, so no pattern reads the marker's rule id or reason and every pattern still reads the code around it. @internal */
export function stripAllowMarker(line: string): string {
  const span = locateAllowMarker(line);
  return span === undefined ? line : `${line.slice(0, span.start)}${line.slice(span.end)}`;
}

/** Every `warden-allow <rule-id> — <reason>` marker in a file's lines, `--` or `-` standing for the em dash; a reasonless one carries `""`. @internal */
export function findAllowMarkers(lines: readonly string[]): AllowMarker[] {
  const markers: AllowMarker[] = [];
  lines.forEach((text, index) => {
    const span = locateAllowMarker(text);
    if (span === undefined) return;
    const rest = `${text.slice(0, span.start)}${text.slice(span.end)}`.trim();
    markers.push({ rule: span.rule, line: index + 1, reason: span.reason, standalone: rest === "" || rest === "{}" });
  });
  return markers;
}

/** Every rule marker outside code in `docs`, each with its numbered section and whether it opens its block. @public */
export function collectMarkers(root: string, docs: readonly SourceDoc[]): RuleMarkerScan {
  const sites: RuleMarkerSite[] = [];
  const split: SplitRuleMarker[] = [];
  for (const doc of docs) {
    const file = deriveRepoRelativePath(root, doc.file);
    const unfenced = stripFences(readFileSync(doc.file, "utf-8"));
    const lines = blankCodeSpans(unfenced, " ");
    const judged = blankCodeSpans(unfenced, "x");
    const prose = lines.join("\n");
    const { sections } = parseSections(file, lines);
    for (const marker of findSplitRuleMarkers(prose)) split.push({ ...marker, file });

    const cursor = new Map<number, number>();
    for (const { line, id } of findRuleMarkers(prose)) {
      const text = lines[line - 1] ?? "";
      const column = findMarkerColumn(text, id, cursor.get(line) ?? 0);
      cursor.set(line, column + 1);
      const section = sections.findLast((candidate) => candidate.line < line)?.number;
      sites.push({
        id,
        corpus: doc.corpus === "canon" ? "canon" : "project",
        ...(doc.tree === undefined ? {} : { tree: doc.tree }),
        path: doc.path,
        file,
        line,
        section,
        opensBlock: opensBlock(judged, line - 1, column),
        block: readBlockAfter(unfenced, judged, line - 1, column),
      });
    }
  }
  return { sites, split };
}
