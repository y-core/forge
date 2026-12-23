import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { basename, isAbsolute, posix, relative, resolve, sep } from "node:path";

import { worktreeIgnored } from "../../cli/worktree";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import type { CommentSpan, SourceLiteral } from "./types";

const TEST_SUFFIXES = [".test.ts", ".test.tsx", ".browser.ts", ".browser.tsx", ".fixture.ts", ".fixture.tsx"];

/** Whether `path` is test-only, decided by its suffix alone. @public */
export function isTestSource(path: string): boolean {
  return TEST_SUFFIXES.some((suffix) => path.endsWith(suffix));
}

const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

/** The source file a module path names — itself with `.ts` or `.tsx`, else the `mod` barrel or the `index` of the directory it names. @internal */
export function resolveModuleFile(root: string, modulePath: string): string | null {
  const candidates = [
    ...MODULE_EXTENSIONS.map((ext) => `${modulePath}${ext}`),
    ...MODULE_EXTENSIONS.map((ext) => `${modulePath}/mod${ext}`),
    ...MODULE_EXTENSIONS.map((ext) => `${modulePath}/index${ext}`),
  ];
  return candidates.find((candidate) => existsSync(resolve(root, candidate))) ?? null;
}

function entryKind(entry: Dirent, full: string): "file" | "directory" | undefined {
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  if (!entry.isSymbolicLink() || !existsSync(full)) return undefined;
  const target = statSync(full);
  return target.isDirectory() ? "directory" : target.isFile() ? "file" : undefined;
}

/** Every file under `dir` matching `accept` that git does not ignore, through symbolic links, repo-relative to `root`, posix-separated and sorted. @public */
export function collectFiles(root: string, dir: string, accept: (name: string) => boolean): string[] {
  const base = resolve(root, dir);
  if (!existsSync(base)) return [];
  const ignored = worktreeIgnored(root, dir) ?? new Set<string>();
  const out: string[] = [];
  const visited = new Set<string>();
  const walk = (current: string): void => {
    const real = realpathSync(current);
    if (visited.has(real)) return;
    visited.add(real);
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = resolve(current, entry.name);
      const path = relative(root, full).split(sep).join(posix.sep);
      const kind = entryKind(entry, full);
      if (kind === "directory" && !ignored.has(`${path}/`)) walk(full);
      else if (kind === "file" && accept(entry.name) && !ignored.has(path)) out.push(path);
    }
  };
  walk(base);
  return out.sort();
}

/** A finding for each entry of the option `field` naming no `admits` under `root`; a `!` exclusion is not judged. */
export function unresolvedSourceEntries(
  root: string,
  sources: readonly string[],
  admits: "directory" | "file or directory" = "directory",
  field = "sources",
): Finding[] {
  return sources
    .filter((entry) => !entry.startsWith("!"))
    .filter((entry) => {
      const full = resolve(root, entry);
      if (!existsSync(full)) return true;
      const stat = statSync(full);
      return !(stat.isDirectory() || (admits === "file or directory" && stat.isFile()));
    })
    .map((entry) =>
      createFailure(`\`${field}\` entry \`${entry}\` names no ${admits} under the root`, {
        detail: [`every \`${field}\` entry must exist, or the tree it declares is never scanned while the rest pass green`],
      }),
    );
}

function isCanonicalDir(dir: string): boolean {
  return dir !== "." && !isAbsolute(dir) && !dir.endsWith("/") && posix.normalize(dir) === dir && !dir.split("/").includes("..");
}

/** A finding when the `field` entry `entry` is not spelled as the walk reports a path, or names neither a directory nor a file `scanned` accepts; `null` when it does. @internal */
export function misnamedPathEntry(root: string, field: string, entry: string, scanned: (name: string) => boolean): Finding | null {
  if (!isCanonicalDir(entry)) {
    return createFailure(`${field} \`${entry}\` is not spelled as the walk reports it`, {
      detail: [`a ${field} path must be root-relative, spelled as the walk reports it — no leading \`./\`, no trailing \`/\`, no \`..\``],
    });
  }
  const full = resolve(root, entry);
  const stat = existsSync(full) ? statSync(full) : null;
  if (stat?.isDirectory() || (stat?.isFile() && scanned(entry))) return null;
  return createFailure(`${field} \`${entry}\` names no directory or source file under the root`, {
    detail: [`a ${field} directory or source file must exist, or the boundary it declares holds nothing`],
  });
}

/** The immediate file names under the absolute `base` matching `accept`, sorted. @public */
export function listFiles(base: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entryKind(entry, resolve(base, entry.name)) === "file" && accept(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** The immediate subdirectory names of the absolute `base`, sorted. @public */
export function listDirectories(base: string): string[] {
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entryKind(entry, resolve(base, entry.name)) === "directory")
    .map((entry) => entry.name)
    .sort();
}

/** Every file under `source` matching `accept`, where `source` may name a directory or a single file. @public */
export function collectSource(root: string, source: string, accept: (name: string) => boolean): string[] {
  const base = resolve(root, source);
  if (!existsSync(base)) return [];
  if (statSync(base).isFile()) {
    return accept(basename(base)) ? [relative(root, base).split(sep).join(posix.sep)] : [];
  }
  return collectFiles(root, source, accept);
}

/** Whether `file` is `prefix` or sits beneath it, where a prefix led by a `**` segment matches the rest at any depth. @public */
export function isExcludedBy(file: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) =>
    prefix.startsWith("**/") ? `/${file}/`.includes(`/${prefix.slice(3)}/`) : file === prefix || file.startsWith(`${prefix}/`),
  );
}

/** Every file under `sources`, honoring `!`-prefixed exclusions, deduped and sorted. @public */
export function resolveSources(root: string, sources: readonly string[], accept: (name: string) => boolean): string[] {
  const excluded = sources.filter((source) => source.startsWith("!")).map((source) => source.slice(1));
  const collected = sources.filter((source) => !source.startsWith("!")).flatMap((source) => collectSource(root, source, accept));
  return [...new Set(collected)].filter((file) => !isExcludedBy(file, excluded)).sort();
}

/** The 1-indexed line `index` falls on. @public */
export function findLineAtIndex(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

function createLineCounter(source: string): (index: number) => number {
  let counted = 0;
  let line = 1;
  return (index) => {
    if (index < counted) [counted, line] = [0, 1];
    for (; counted < index; counted++) {
      if (source[counted] === "\n") line++;
    }
    return line;
  };
}

/** A suppression reader for one marker word — a `/* <marker>: <rule> — <reason> *​/` comment on the line or the one above it. @public */
export function createSuppressionReader(marker: string): (lines: readonly string[], line: number, ruleId: string) => boolean {
  return (lines, line, ruleId) => {
    const pattern = new RegExp(`/\\*\\s*${marker}:\\s*${ruleId}\\s+—\\s+(?!\\*/)\\S`);
    return [lines[line - 1], lines[line - 2]].some((candidate) => candidate !== undefined && pattern.test(candidate));
  };
}

function endOfQuoted(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === quote) return i + 1;
    // A `'` or `"` cannot hold a raw newline, so one that reaches the line end is an apostrophe in
    // prose or JSX text — data, not a string that would swallow the `//` after it.
    if (char === "\n" && quote !== "`") return -1;
  }
  return -1;
}

/** Index just past the regex literal opening at `start`, or -1 when it never closes on its line. @internal */
export function endOfRegex(source: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === "\n") return -1;
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      let end = i + 1;
      while (end < source.length && /[a-z]/i.test(source[end] ?? "")) end++;
      return end;
    }
  }
  return -1;
}

// `<` and `>` are not openers, whatever they are in JavaScript: in a `.tsx` file the `/` after one
// closes a JSX tag, and reading `</p>` as a regex swallows the `//` comment on the same line.
const OPENS_REGEX = /(?:=>|[({[,;:=!&|?+\-*%~^]|\b(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await))\s*$/;

type LiteralOpener = "'" | '"' | "`" | "/";

function endOfTemplateChunk(source: string, start: number): number {
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === "`" || (char === "$" && source[i + 1] === "{")) return i;
  }
  return -1;
}

function scan(source: string, lineComments: boolean, onLiteral?: (start: number, end: number, opener: LiteralOpener) => void): CommentSpan[] {
  const spans: CommentSpan[] = [];
  let line = 1;
  let counted = 0;
  const lineOf = (index: number): number => {
    for (; counted < index; counted++) {
      if (source[counted] === "\n") line++;
    }
    return line;
  };

  let tail = "";
  let depth = 0;
  const resumes: number[] = [];
  const chunk = (start: number): number => {
    const stop = endOfTemplateChunk(source, start);
    if (stop === -1) return -1;
    onLiteral?.(start, stop, "`");
    if (source[stop] === "`") return stop;
    resumes.push(depth);
    depth++;
    return stop + 1;
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (lineComments && char === "`") {
      const stop = chunk(i + 1);
      if (stop !== -1) {
        i = stop;
        tail = source[stop] === "`" ? "x" : "{";
        continue;
      }
      tail = (tail + char).slice(-16);
      continue;
    }
    if (lineComments && resumes.length > 0 && (char === "{" || char === "}")) {
      if (char === "{") depth++;
      else if (--depth === resumes.at(-1)) {
        resumes.pop();
        const stop = chunk(i + 1);
        if (stop !== -1) {
          i = stop;
          tail = source[stop] === "`" ? "x" : "{";
          continue;
        }
      }
      tail = (tail + char).slice(-16);
      continue;
    }
    if (char === "'" || char === '"') {
      const end = lineComments ? endOfQuoted(source, i) : endOfCssString(source, i);
      if (end !== -1) {
        onLiteral?.(i + 1, end - 1, char);
        i = end - 1;
        tail = "x";
        continue;
      }
      tail = (tail + char).slice(-16);
      continue;
    }
    if (char !== "/") {
      tail = (tail + char).slice(-16);
      continue;
    }

    const next = source[i + 1];
    if (next === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? source.length : close + 2;
      spans.push({ kind: "block", start: i, end, line: lineOf(i), text: source.slice(i, end) });
      i = end - 1;
      continue;
    }
    if (lineComments && next === "/") {
      const lineEnd = source.indexOf("\n", i);
      const end = lineEnd === -1 ? source.length : lineEnd;
      spans.push({ kind: "line", start: i, end, line: lineOf(i), text: source.slice(i, end) });
      i = end - 1;
      continue;
    }

    // Only for TypeScript: a CSS `url(/path/x.png)` would read as one, and CSS has no regex literal.
    if (lineComments && (tail.trim() === "" || OPENS_REGEX.test(tail))) {
      const end = endOfRegex(source, i);
      if (end !== -1) {
        onLiteral?.(i + 1, source.lastIndexOf("/", end - 1), "/");
        i = end - 1;
        tail = "x";
        continue;
      }
    }
    tail = (tail + char).slice(-16);
  }
  return spans;
}

function blank(source: string, lineComments: boolean, literals = false): string {
  // Split by code unit, never by code point: every index in this file is a UTF-16 offset, and an
  // astral character reassembled from a code-point split would move every offset after it.
  const out = source.split("");
  const blankSpan = (start: number, end: number): void => {
    for (let j = start; j < end; j++) {
      if (out[j] !== "\n") out[j] = " ";
    }
  };
  for (const span of scan(source, lineComments, literals ? blankSpan : undefined)) blankSpan(span.start, span.end);
  return out.join("");
}

/** Every comment in `source`, in source order, each with its 1-indexed opening line. @public */
export function findComments(source: string): CommentSpan[] {
  return scan(source, true);
}

/** Every block comment in a stylesheet, in source order, each with its 1-indexed opening line. @public */
export function findStylesheetComments(source: string): CommentSpan[] {
  return scan(source, false);
}

/** Replaces every block-comment body with spaces, so offsets and line numbers survive the blanking. @public */
export function maskComments(source: string): string {
  return blank(source, false);
}

/** `source` with block and `//` comments blanked space-for-space. @public */
export function maskSourceComments(source: string): string {
  return blank(source, true);
}

/** `source` with comments and the bodies of string, template and regex literals blanked space-for-space, delimiters kept. @internal */
export function blankSourceLiterals(source: string): string {
  return blank(source, true, true);
}

/** Every string literal and template chunk in `source`, each with its opening line — comments, regex bodies and `${…}` code excluded. @public */
export function extractStringLiterals(source: string): SourceLiteral[] {
  const out: SourceLiteral[] = [];
  const lineAt = createLineCounter(source);
  scan(source, true, (start, end, opener) => {
    if (opener !== "/") out.push({ line: lineAt(start), text: source.slice(start, end) });
  });
  return out;
}

/** {@link extractStringLiterals} with each literal's offset in `source`, the first character after its opening delimiter. @internal */
export function extractPlacedStringLiterals(source: string): (SourceLiteral & { start: number })[] {
  const out: (SourceLiteral & { start: number })[] = [];
  const lineAt = createLineCounter(source);
  scan(source, true, (start, end, opener) => {
    if (opener !== "/") out.push({ start, line: lineAt(start), text: source.slice(start, end) });
  });
  return out;
}

/** Index just past the string literal opening at `start`, or -1 when it never closes. @internal */
export function endOfString(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === quote) return i + 1;
    if (quote === "`" && char === "$" && source[i + 1] === "{") {
      const close = findClosingBracket(source, i + 1);
      if (close === -1) return -1;
      i = close;
    }
  }
  return -1;
}

/** Index just past the CSS string opening at `start`, the index of the unescaped newline that ends it as a bad string, or -1 at end of file. @internal */
export function endOfCssString(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === quote) return i + 1;
    if (char === "\n") return i;
  }
  return -1;
}

function opensRegexAt(source: string, i: number): boolean {
  if (source[i] !== "/" || source[i + 1] === "/" || source[i + 1] === "*") return false;
  return OPENS_REGEX.test(source.slice(Math.max(0, i - 16), i));
}

/** Index of the bracket closing the one at `open`, or -1 when the span is unbalanced. @public */
export function findClosingBracket(source: string, open: number): number {
  const opener = source[open];
  if (opener !== "(" && opener !== "{") return -1;
  const closer = opener === "(" ? ")" : "}";

  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const char = source[i] ?? "";
    if (char === "'" || char === '"' || char === "`") {
      const end = endOfString(source, i);
      if (end === -1) return -1;
      i = end - 1;
      continue;
    }
    if (opensRegexAt(source, i)) {
      const end = endOfRegex(source, i);
      if (end !== -1) {
        i = end - 1;
        continue;
      }
    }
    if (char === opener) depth++;
    else if (char === closer && --depth === 0) return i;
  }
  return -1;
}
