import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { findAllowMarkers, listProseLines, stripAllowMarker } from "./markers";
import type { AllowMarkerProblem, RegisteredRule, RgDetector } from "./types";

/** One line a rule's pattern matched. @public */
export interface CheckFinding {
  readonly rule: string;
  readonly level: RgDetector["level"];
  /** Repository-relative, posix-separated. */
  readonly file: string;
  readonly line: number;
  /** The matched line, trimmed and capped. */
  readonly match: string;
}

/** What a finding's rule says, given once per rule rather than per finding. @public */
export interface CheckedRule {
  readonly id: string;
  readonly statement: string;
  /** The chunk id of the section arguing the rule. */
  readonly rationale: string;
  readonly triage?: string;
}

/** Every finding `check` made, and the rules they name. @public */
export interface CheckReport {
  readonly findings: readonly CheckFinding[];
  readonly rules: readonly CheckedRule[];
  /** How many files the detectors read. */
  readonly scanned: number;
  /** Text files a detector reaches that hold a NUL byte, which `rg` reads as binary and so no pattern checks. */
  readonly skipped: readonly string[];
  /** Allow markers stating no reason or covering no warn-level hit of their rule; the gate fails each. */
  readonly allowProblems: readonly AllowMarkerProblem[];
}

/** What `check` matches, and over which files. @public */
export interface CheckOptions {
  /** Repository root; every path is relative to it. */
  readonly root: string;
  readonly rules: readonly RegisteredRule[];
  /** Only these repository-relative files, each still narrowed by a detector's paths and globs. */
  readonly files?: readonly string[];
  /** Only files changed against this git ref, untracked ones included. */
  readonly diff?: string;
  /** Only these rule ids. */
  readonly ids?: readonly string[];
  /** Only detectors at this level. */
  readonly level?: RgDetector["level"];
}

const LOOKAROUND = /\(\?<?[=!]|\\[1-9]/;

const MATCH_CAP = 200;

const ALLOW_WORD = "warden-allow";

/** The `rg` command a detector stands for. @public */
export function buildRgArgv(detector: RgDetector): string[] {
  return [
    "rg",
    "-n",
    ...(detector.pcre === true ? ["-P"] : []),
    ...(detector.ignoreCase === true ? ["-i"] : []),
    "-e",
    detector.pattern,
    ...detector.paths,
    ...(detector.include ?? []).flatMap((glob) => ["--glob", glob]),
    ...(detector.exclude ?? []).flatMap((glob) => ["--glob", `!${glob}`]),
  ];
}

/** The detector's pattern compiled as `warden check` runs it, or why it cannot be. @public */
export function compileDetector(detector: RgDetector): Result<RegExp, string> {
  if (detector.pcre !== true && LOOKAROUND.test(detector.pattern)) return err("uses lookaround or a backreference without `pcre: true`");
  try {
    return ok(new RegExp(detector.pattern, detector.ignoreCase === true ? "iu" : "u"));
  } catch (error) {
    return err(`does not compile — ${error instanceof Error ? error.message : String(error)}`);
  }
}

function translateGlob(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] ?? "";
    if (char === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else if (char === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close === -1) out += "\\[";
      else {
        const body = glob.slice(i + 1, close);
        out += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
        i = close;
      }
    } else if (char === "{") {
      const close = glob.indexOf("}", i + 1);
      if (close === -1) out += "\\{";
      else {
        out += `(?:${glob
          .slice(i + 1, close)
          .split(",")
          .map(translateGlob)
          .join("|")})`;
        i = close;
      }
    } else out += char.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return out;
}

/** An rg `--glob` as a test of a repository-relative path: anchored when it holds a `/`, else against any one segment. @internal */
export function compileGlobMatcher(glob: string, mode: "include" | "exclude"): (path: string) => boolean {
  const trimmed = glob.replace(/^\//, "").replace(/\/$/, "");
  const pattern = new RegExp(`^${translateGlob(trimmed)}$`);
  if (trimmed.includes("/")) {
    return (path) => {
      if (pattern.test(path)) return true;
      if (mode === "include") return false;
      const segments = path.split("/");
      return segments.slice(1).some((_segment, index) => pattern.test(segments.slice(0, index + 1).join("/")));
    };
  }
  return (path) => {
    const segments = path.split("/");
    return mode === "include" ? pattern.test(segments.at(-1) ?? "") : segments.some((segment) => pattern.test(segment));
  };
}

function runGit(root: string, args: readonly string[]): string | undefined {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 });
  return run.status === 0 ? run.stdout : undefined;
}

function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(relative(root, full).split(sep).join(posix.sep));
    }
  };
  visit(root);
  return out;
}

/** The files `rg` could search under `root`, hidden ones included: git's tracked and untracked-but-not-ignored files where `root` is a work tree, else a walk skipping `.git` and `node_modules`. @internal */
export function searchableFiles(root: string): string[] {
  const listed = runGit(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (listed === undefined) return walk(root).sort();
  return [...new Set(listed.split("\0"))].filter((path) => path !== "" && existsSync(resolve(root, path))).sort();
}

function listChangedFiles(root: string, ref: string): Result<string[], string> {
  const changed = runGit(root, ["diff", "-z", "--name-only", "--relative", "--diff-filter=d", ref]);
  if (changed === undefined) return err(`\`git diff ${ref}\` failed — is \`${ref}\` a ref in ${root}?`);
  const untracked = runGit(root, ["ls-files", "-z", "--others", "--exclude-standard"]) ?? "";
  return ok([...new Set([...changed.split("\0"), ...untracked.split("\0")])].filter((path) => path !== "").sort());
}

function normalizeFileList(root: string, files: readonly string[]): Result<string[], string> {
  const normalized: string[] = [];
  for (const file of files) {
    const full = resolve(root, file);
    const within = relative(root, full);
    if (within === "" || within.startsWith("..") || isAbsolute(within)) return err(`\`${file}\` is not a file under ${root}`);
    if (!existsSync(full) || !statSync(full).isFile()) return err(`\`${file}\` names no file under ${root}`);
    normalized.push(within.split(sep).join(posix.sep));
  }
  return ok([...new Set(normalized)]);
}

function isUnderPath(file: string, path: string): boolean {
  const base = posix.normalize(path.split(sep).join(posix.sep)).replace(/\/$/, "");
  if (file === base) return true;
  const below = base === "." ? file : file.startsWith(`${base}/`) ? file.slice(base.length + 1) : undefined;
  return below !== undefined && !below.split("/").some((segment) => segment.startsWith("."));
}

/** Whether a detector's paths and globs reach `file`. @internal */
export function detectorReaches(detector: RgDetector, file: string): boolean {
  if (!detector.paths.some((path) => isUnderPath(file, path))) return false;
  const include = detector.include ?? [];
  if (include.length > 0 && !include.some((glob) => compileGlobMatcher(glob, "include")(file))) return false;
  return !(detector.exclude ?? []).some((glob) => compileGlobMatcher(glob, "exclude")(file));
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

function isUtf8(bytes: Uint8Array): boolean {
  try {
    strictUtf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function readText(path: string): string | "nul" | undefined {
  try {
    if (!statSync(path).isFile()) return undefined;
    const bytes = readFileSync(path);
    if (!bytes.includes(0)) return bytes.toString("utf-8");
    return isUtf8(bytes) ? "nul" : undefined;
  } catch {
    return undefined;
  }
}

/** Why `warden check` refuses an allow marker, and what to write instead. @internal */
export function describeAllowProblem(problem: AllowMarkerProblem): string {
  return problem.kind === "no-reason"
    ? `the \`warden-allow ${problem.rule}\` marker states no reason — write \`warden-allow ${problem.rule} — <reason>\``
    : `the \`warden-allow ${problem.rule}\` marker covers no warn-level hit of its rule on its line or, alone on a line, the line below — delete it`;
}

function applyAllowMarkers(
  file: string,
  lines: readonly string[],
  hits: readonly CheckFinding[],
  judgesMarker: (id: string) => boolean,
): { kept: CheckFinding[]; problems: AllowMarkerProblem[] } {
  const allowed = new Set<CheckFinding>();
  const problems: AllowMarkerProblem[] = [];
  // A markdown file's fences and code spans only show a marker, so they hold none.
  const markerLines = file.endsWith(".md") ? listProseLines(lines.join("\n")) : lines;
  for (const marker of findAllowMarkers(markerLines)) {
    if (!judgesMarker(marker.rule)) continue;
    const at = { rule: marker.rule, file, line: marker.line };
    if (marker.reason === "") {
      problems.push({ kind: "no-reason", ...at });
      continue;
    }
    const covers = (hit: CheckFinding): boolean =>
      hit.rule === marker.rule && hit.level === "warn" && (hit.line === marker.line || (marker.standalone && hit.line === marker.line + 1));
    const covered = hits.filter(covers);
    if (covered.length === 0) problems.push({ kind: "orphan", ...at });
    for (const hit of covered) allowed.add(hit);
  }
  return { kept: hits.filter((hit) => !allowed.has(hit)), problems };
}

function isExcludedByAll(detectors: readonly RgDetector[], file: string): boolean {
  return detectors.length > 0 && detectors.every((detector) => (detector.exclude ?? []).some((glob) => compileGlobMatcher(glob, "exclude")(file)));
}

function judgeUnreachedMarkers(root: string, file: string, detectors: readonly RgDetector[]): AllowMarkerProblem[] {
  const text = readText(resolve(root, file));
  if (text === undefined || text === "nul" || !text.includes(ALLOW_WORD) || isExcludedByAll(detectors, file)) return [];
  return applyAllowMarkers(file, text.split("\n"), [], () => true).problems;
}

/** Matches every `rg` detector of `rules` over the tree, a file list or a diff, line by line as `rg -n` does, dropping each warn hit a reasoned `warden-allow` marker covers — judging, in a run no id or level narrows, every marker in every file — and naming each text file it skips for a NUL byte. @public */
export function matchRulePatterns(options: CheckOptions): Result<CheckReport, string> {
  const { root } = options;
  const ids = options.ids === undefined ? undefined : new Set(options.ids);
  if (ids !== undefined) {
    const unknown = [...ids].filter((id) => !options.rules.some((rule) => rule.id === id));
    if (unknown.length > 0) return err(`no registered rule is named ${unknown.map((id) => `\`${id}\``).join(", ")}`);
  }

  const detectors: { rule: RegisteredRule; detector: RgDetector; pattern: RegExp }[] = [];
  for (const rule of options.rules) {
    if (ids !== undefined && !ids.has(rule.id)) continue;
    for (const detector of rule.detectors) {
      if (detector.kind !== "rg" || (options.level !== undefined && detector.level !== options.level)) continue;
      const pattern = compileDetector(detector);
      if (!pattern.ok) return err(`rule \`${rule.id}\`'s pattern ${pattern.error}`);
      detectors.push({ rule, detector, pattern: pattern.data });
    }
  }

  let candidates: string[];
  if (options.diff !== undefined) {
    const changed = listChangedFiles(root, options.diff);
    if (!changed.ok) return changed;
    candidates = changed.data;
  } else if (options.files === undefined) candidates = searchableFiles(root);
  else {
    const listed = normalizeFileList(root, options.files);
    if (!listed.ok) return listed;
    candidates = listed.data;
  }

  const registered = new Set(options.rules.map((rule) => rule.id));
  const matched = new Set(detectors.map(({ rule }) => rule.id));
  const judgesAll = ids === undefined && options.level === undefined;
  const judgesMarker = (id: string): boolean => judgesAll || matched.has(id) || !registered.has(id);
  const everyRgDetector = options.rules.flatMap((rule) => rule.detectors.filter((detector): detector is RgDetector => detector.kind === "rg"));

  const findings: CheckFinding[] = [];
  const skipped: string[] = [];
  const allowProblems: AllowMarkerProblem[] = [];
  let scanned = 0;
  for (const file of candidates) {
    const reaching = detectors.filter(({ detector }) => detectorReaches(detector, file));
    if (reaching.length === 0) {
      if (judgesAll) allowProblems.push(...judgeUnreachedMarkers(root, file, everyRgDetector));
      continue;
    }
    const text = readText(resolve(root, file));
    if (text === "nul") skipped.push(file);
    if (text === undefined || text === "nul") continue;
    scanned++;
    const lines = text.split("\n");
    const hits: CheckFinding[] = [];
    for (const { rule, detector, pattern } of reaching) {
      lines.forEach((line, index) => {
        if (pattern.test(stripAllowMarker(line)))
          hits.push({ rule: rule.id, level: detector.level, file, line: index + 1, match: line.trim().slice(0, MATCH_CAP) });
      });
    }
    const allowed = applyAllowMarkers(file, lines, hits, judgesMarker);
    findings.push(...allowed.kept);
    allowProblems.push(...allowed.problems);
  }

  const named = new Set(findings.map((finding) => finding.rule));
  const rules = options.rules
    .filter((rule) => named.has(rule.id))
    .map((rule): CheckedRule => {
      const triage = rule.detectors.find((detector): detector is RgDetector => detector.kind === "rg" && detector.triage !== undefined)?.triage;
      return { id: rule.id, statement: rule.statement, rationale: rule.rationale.chunk, ...(triage === undefined ? {} : { triage }) };
    });
  return ok({ findings, rules, scanned, skipped, allowProblems });
}
