import type { ChangelogHunk } from "./types";

/** The tree's changelog, whose patch hunks the harness applies by text inside `[Unreleased]` rather than by line. */
export const CHANGELOG = "CHANGELOG.md";

const SECTION = `diff --git a/${CHANGELOG} b/${CHANGELOG}`;

function sectionOf(patch: string): string[] {
  const lines = patch.split("\n");
  const start = lines.indexOf(SECTION);
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && line.startsWith("diff --git "));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

function hunkOf(body: readonly string[]): ChangelogHunk {
  const lastChange = body.findLastIndex((line) => line.startsWith("+") || line.startsWith("-"));
  const kept = body.slice(0, lastChange + 1);
  return {
    before: kept.filter((line) => !line.startsWith("+")).map((line) => line.slice(1)),
    after: kept.filter((line) => !line.startsWith("-")).map((line) => line.slice(1)),
  };
}

/** The hunks a patch makes to the root changelog, in order; none when it leaves the changelog alone. */
export function changelogHunks(patch: string): ChangelogHunk[] {
  const hunks: string[][] = [];
  for (const line of sectionOf(patch)) {
    if (line.startsWith("@@")) hunks.push([]);
    else if (/^[ +-]/.test(line)) hunks.at(-1)?.push(line);
  }
  return hunks.map(hunkOf);
}

function unreleasedRange(lines: readonly string[]): [number, number] | undefined {
  const start = lines.indexOf("## [Unreleased]");
  if (start === -1) return undefined;
  const next = lines.findIndex((line, index) => index > start && line.startsWith("## ["));
  return [start, next === -1 ? lines.length : next];
}

function blockAt(lines: readonly string[], block: readonly string[], [start, end]: [number, number]): number {
  for (let at = start; at + block.length <= end; at += 1) {
    if (block.every((line, offset) => lines[at + offset] === line)) return at;
  }
  return -1;
}

/** The subsection headings a version section holds, in the order every released section of the changelog keeps them. */
const SUBSECTIONS = ["### Breaking Changes", "### Added", "### Changed", "### Fixed", "### Upgrading"];

/** The placeholder release promotion writes into a fresh `[Unreleased]`. */
const PLACEHOLDER = "_Nothing yet._";

function isBlank(line: string | undefined): boolean {
  return line === undefined || line.trim() === "";
}

function trimBlank(lines: readonly string[]): string[] {
  const first = lines.findIndex((line) => !isBlank(line));
  if (first === -1) return [];
  return lines.slice(first, lines.findLastIndex((line) => !isBlank(line)) + 1);
}

/** The subsection heading a pure insertion is anchored on alone, if that is all its leading context holds. */
function headingAnchor(hunk: ChangelogHunk): string | undefined {
  const [heading, ...rest] = trimBlank(hunk.before);
  const insertsOnly = hunk.before.every((line, index) => hunk.after[index] === line);
  return insertsOnly && rest.length === 0 && heading !== undefined && SUBSECTIONS.includes(heading) ? heading : undefined;
}

function lastContentLine(lines: readonly string[], [start, end]: [number, number]): number {
  for (let at = end - 1; at > start; at -= 1) {
    if (!isBlank(lines[at]) && lines[at] !== "---") return at;
  }
  return start;
}

/** Writes `heading` and `entries` into `[Unreleased]`, before the first subsection that follows it in canonical order. */
function insertSubsection(lines: string[], heading: string, entries: readonly string[], range: [number, number]): void {
  const section = [heading, "", ...entries];
  const placeholder = lines.indexOf(PLACEHOLDER, range[0]);
  if (placeholder !== -1 && placeholder < range[1]) {
    lines.splice(placeholder, 1, ...section);
    return;
  }
  const rank = SUBSECTIONS.indexOf(heading);
  const later = lines.findIndex((line, at) => at > range[0] && at < range[1] && SUBSECTIONS.indexOf(line) > rank);
  if (later === -1) lines.splice(lastContentLine(lines, range) + 1, 0, "", ...section);
  else lines.splice(later, 0, ...section, "");
}

/** Applies each hunk where its leading context and removed lines stand inside `[Unreleased]`, or under a subsection heading it writes there. */
export function editUnreleased(changelog: string, hunks: readonly ChangelogHunk[]): string | undefined {
  const lines = changelog.split("\n");
  for (const hunk of hunks) {
    const range = unreleasedRange(lines);
    if (range === undefined) return undefined;
    const at = hunk.before.length > 0 ? blockAt(lines, hunk.before, range) : -1;
    const heading = at === -1 ? headingAnchor(hunk) : undefined;
    if (at !== -1) lines.splice(at, hunk.before.length, ...hunk.after);
    else if (heading !== undefined && !lines.slice(...range).includes(heading))
      insertSubsection(lines, heading, trimBlank(hunk.after.slice(hunk.before.length)), range);
    else return undefined;
  }
  return lines.join("\n");
}
