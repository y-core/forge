import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

import { createFenceReader, stripFences } from "../checks/docs";
import { canonDir } from "../paths";
import type { CorpusFile, Divergence, SyncPlan, SyncTree } from "../types";
import { mergeLayeredTree, renderCorpusFile, walkSyncedTree } from "./sync";

// Both link forms: under reference style the destination is not on the prose line at all, it is in
// the definition block — which is exactly where a boundary-crossing path would now hide.
const DOCS_HREF = /\]\(([^)]*\bdocs\/[^)]*)\)|^ {0,3}\[[^\]]+\]:[ \t]+(\S*\bdocs\/\S*)/gm;

const LOCAL_SETTINGS = ".claude/settings.local.json";

// Spelled as `git check-ignore` reads a path: a trailing slash marks a directory, and the suffixed files stand for `.dev.vars.*` and `.env.*`.
/** What every repository's `.gitignore` must ignore. @public */
export const MUST_IGNORE: readonly string[] = [
  LOCAL_SETTINGS,
  ".dev.vars",
  ".dev.vars.production",
  ".env",
  ".env.local",
  ".env.production",
  ".forge/",
  "tmp/",
  "test-results/",
  "playwright-report/",
  "coverage/",
  ".wrangler/",
  ".DS_Store",
];

const REVIEW_SKILL = "warden-review";

// `source:line:pattern<TAB>path`; a path no pattern matches prints as `::<TAB>path`.
const CHECK_IGNORE_LINE = /^(.*?):(\d*):(.*)\t(.+)$/;

/** Compares one synced tree against the installed corpus, sources layered in the order `sync` copies them. @public */
export function checkTree(repo: string, { tree, from }: SyncTree, slug: string): Divergence[] {
  const to = resolve(repo, tree);
  const expected = mergeLayeredTree(from, slug);
  const actual = new Set(walkSyncedTree(to));
  const problems: Divergence[] = [];
  for (const [file, text] of expected) {
    if (!actual.has(file)) problems.push({ code: "missing", detail: `${tree}/${file}` });
    else if (text !== readFileSync(join(to, file), "utf-8")) problems.push({ code: "modified", detail: `${tree}/${file}` });
  }
  for (const file of actual) {
    if (!expected.has(file)) problems.push({ code: "extra", detail: `${tree}/${file}` });
  }
  return problems;
}

/** Compares each synced file against its rendered corpus source. @public */
export function checkFiles(repo: string, files: readonly CorpusFile[], slug: string): Divergence[] {
  return files.flatMap(({ file, from }): Divergence[] => {
    if (!existsSync(from)) return [];
    const to = resolve(repo, file);
    if (!existsSync(to)) return [{ code: "missing", detail: file }];
    return renderCorpusFile(from, slug) === readFileSync(to, "utf-8") ? [] : [{ code: "modified", detail: file }];
  });
}

/** Holds the repository's `.gitignore` and index to the fleet's git hygiene, reading git and never writing it. @public */
export function checkGit(repo: string, synced: readonly CorpusFile[]): Divergence[] {
  const git = (args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf-8" });
  if (git(["rev-parse", "--is-inside-work-tree"]).stdout.trim() !== "true") {
    return [{ code: "git", detail: "not a git repository — the .gitignore and tracking checks measured nothing" }];
  }

  const committed = synced.map(({ file }) => file);
  const verdicts = new Map<string, boolean>();
  for (const line of git(["check-ignore", "--no-index", "-v", "-n", "--", ...MUST_IGNORE, ...committed]).stdout.split("\n")) {
    const match = CHECK_IGNORE_LINE.exec(line);
    if (match === null) continue;
    const [, source = "", , pattern = "", path = ""] = match;
    verdicts.set(path, source !== "" && !isAbsolute(source) && basename(source) === ".gitignore" && !pattern.startsWith("!"));
  }

  const problems: Divergence[] = [];
  for (const path of MUST_IGNORE) {
    if (verdicts.get(path) !== true) problems.push({ code: "unignored", detail: `${path} — add it to .gitignore` });
  }
  for (const path of committed) {
    if (verdicts.get(path) === true)
      problems.push({ code: "ignored", detail: `${path} — sync writes it to be committed; .gitignore must not ignore it` });
  }
  // A tracked copy already deleted from the working tree is a removal awaiting its commit, so it is not reported as still tracked.
  const lines = (args: string[]) => git(args).stdout.split("\n").filter(Boolean);
  const tracked = (...paths: string[]): string[] => {
    const pending = new Set(lines(["ls-files", "--deleted", "--", ...paths]));
    return lines(["ls-files", "--", ...paths]).filter((file) => !pending.has(file));
  };
  for (const path of MUST_IGNORE.filter((entry) => entry !== LOCAL_SETTINGS)) {
    const [first, ...rest] = tracked(path);
    if (first === undefined) continue;
    const more = rest.length === 0 ? "" : ` and ${rest.length} more under ${path}`;
    problems.push({
      code: "tracked",
      detail: `${first}${more} — git tracks it, so .gitignore does not hold it back; remove it from the index, and replace any secret it held, because history keeps it`,
    });
  }
  for (const path of tracked(":(glob)**/settings.local.json")) {
    problems.push({ code: "tracked", detail: `${path} — personal settings; remove it from the index and keep it untracked` });
  }
  return problems;
}

/** Reconciles the agents `CLAUDE.md` names with the definitions under `.claude/agents`, and the review skill with `.claude/skills`. @public */
export function checkAgents(repo: string): Divergence[] {
  const claude = resolve(repo, "CLAUDE.md");
  const text = existsSync(claude) ? readFileSync(claude, "utf-8") : "";
  const defined = walkSyncedTree(resolve(repo, ".claude/agents"))
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -".md".length));
  const named = new Set([...text.matchAll(/\bcc-[a-z][a-z-]*\b/g)].map((match) => match[0] ?? ""));

  if (defined.length === 0 && named.size === 0) {
    return [{ code: "absent", detail: "no agent is defined and none is named — this check measured nothing" }];
  }

  const problems: Divergence[] = [];
  for (const name of named) {
    if (!defined.includes(name)) problems.push({ code: "undefined", detail: `${name} — CLAUDE.md names it and .claude/agents does not define it` });
  }
  for (const name of defined) {
    if (!named.has(name)) problems.push({ code: "unnamed", detail: `${name} — it is defined and CLAUDE.md never names it` });
  }
  if (existsSync(resolve(repo, ".claude/skills", REVIEW_SKILL)) && !new RegExp(`\\b${REVIEW_SKILL}\\b`).test(text)) {
    problems.push({ code: "unnamed", detail: `${REVIEW_SKILL} — a code review starts at it, and CLAUDE.md never says so` });
  }
  return problems;
}

const SEED_SLOT = /\{\{([A-Za-z_]\w*)(?::[^}]*)?\}\}/g;

const PLACEMENT_HEADING = /^##\s+Where new code goes\s*$/;

function splitTableCells(row: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let code = false;
  for (let i = 0; i < row.length; i++) {
    const char = row[i] ?? "";
    if (char === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (char === "`") {
      code = !code;
      cell += char;
    } else if (char === "|" && !code) {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells.slice(row.trimStart().startsWith("|") ? 1 : 0, row.trimEnd().endsWith("|") ? -1 : undefined);
}

/** Holds `CLAUDE.md` to a finished seed: no slot left unfilled outside code, and a `§` in the recipe of every placement-table row. @public */
export function checkPlacement(repo: string): Divergence[] {
  const claude = resolve(repo, "CLAUDE.md");
  if (!existsSync(claude)) return [];
  const lines = readFileSync(claude, "utf-8").split("\n");
  const problems: Divergence[] = [];
  const readFence = createFenceReader();
  for (const [index, line] of lines.entries()) {
    if (readFence(line).kind !== "outside") continue;
    for (const slot of line.replace(/`[^`]*`/g, "").matchAll(SEED_SLOT)) {
      problems.push({
        code: "unfilled",
        detail: `CLAUDE.md:${index + 1} {{${slot[1] ?? ""}}} — fill the seed's slot, or delete the line holding it`,
      });
    }
  }

  const heading = lines.findIndex((line) => PLACEMENT_HEADING.test(line));
  if (heading === -1) return problems;
  const end = lines.findIndex((line, index) => index > heading && /^#{1,2}\s/.test(line));
  const rows = lines
    .slice(heading + 1, end === -1 ? undefined : end)
    .map((line, offset) => ({ line, number: heading + 2 + offset }))
    .filter(({ line }) => line.trimStart().startsWith("|") && !/^\s*\|[\s:|-]+$/.test(line));
  const [header, ...body] = rows;
  if (header === undefined) return problems;
  const named = splitTableCells(header.line).findIndex((cell) => /^recipe$/i.test(cell));
  for (const { line, number } of body) {
    const cells = splitTableCells(line);
    const recipe = cells[named === -1 ? cells.length - 1 : named] ?? "";
    if (!recipe.includes("§"))
      problems.push({
        code: "recipe",
        detail: `CLAUDE.md:${number} "${cells[0] ?? ""}" — the row's recipe cites no section; name the document and its §`,
      });
  }
  return problems;
}

/** Reports any markdown link in the canon whose target reaches into a repository's own `docs/`. @public */
export function checkBoundary(canonRoot = canonDir): Divergence[] {
  const problems: Divergence[] = [];
  for (const file of walkSyncedTree(canonRoot).filter((name) => name.endsWith(".md"))) {
    const source = readFileSync(resolve(canonRoot, file), "utf-8");
    for (const match of source.matchAll(DOCS_HREF)) {
      problems.push({
        code: "boundary",
        detail: `${file} links \`${match[1] ?? match[2] ?? ""}\` — governance never cites a repository's own docs/`,
      });
    }
  }
  return problems;
}

const FRONTMATTER_KEY = /^[A-Za-z][\w-]*:/;
const RETURN_SECTION = /^##\s+(?:return|verdict) format\b/i;
const BOUNDARIES_SECTION = /^##\s+boundaries\s*$/i;
const NOT_FOR = /(?:^|[.!?]\s+|\n\s*)Not for\b/;
const EXAMPLES = /\bExamples\b/;

function readFrontmatterDescription(source: string): string {
  const lines = source.split("\n");
  if (lines[0] !== "---") return "";
  const end = lines.indexOf("---", 1);
  const block = lines.slice(1, end === -1 ? undefined : end);
  const start = block.findIndex((line) => line.startsWith("description:"));
  if (start === -1) return "";
  const rest = block.slice(start + 1);
  const next = rest.findIndex((line) => FRONTMATTER_KEY.test(line));
  const inline = (block[start] ?? "")
    .slice("description:".length)
    .trim()
    .replace(/^[>|][-+]?$/, "");
  return [inline, ...rest.slice(0, next === -1 ? undefined : next).map((line) => line.trim())].join("\n").trim();
}

function readBodyLines(source: string): string[] {
  const lines = stripFences(source);
  if (lines[0] !== "---") return lines;
  const end = lines.indexOf("---", 1);
  return lines.map((line, index) => (index <= end ? "" : line));
}

function checkAgentShape(file: string, source: string): string[] {
  const problems: string[] = [];
  const description = readFrontmatterDescription(source);
  const notFor = description.search(NOT_FOR);
  if (notFor <= 0) problems.push("its description states no role followed by a `Not for` sentence");
  else if (description.slice(notFor).search(EXAMPLES) === -1) problems.push("its description gives no examples after the `Not for` sentence");

  const lines = readBodyLines(source);
  if (lines.some((line) => /^# \S/.test(line))) problems.push("it carries an H1 — the frontmatter names the agent");
  if ((lines.find((line) => line.trim() !== "") ?? "#").startsWith("#")) problems.push("no role paragraph opens its body");
  const sections = lines.filter((line) => line.startsWith("## "));
  const boundaries = sections.findIndex((line) => BOUNDARIES_SECTION.test(line));
  const output = sections.findIndex((line) => RETURN_SECTION.test(line));
  if (boundaries === -1) problems.push("it has no `## Boundaries` section");
  if (output === -1) problems.push("it has no `## Return format` or `## Verdict format` section");
  else if (output !== sections.length - 1) problems.push("its return section is not its last section");
  if (boundaries !== -1 && output !== -1 && boundaries !== output - 1)
    problems.push("`## Boundaries` does not come just before its return section");
  return problems.map((problem) => `${file} — ${problem}`);
}

function checkSkillShape(file: string, source: string): string[] {
  const problems: string[] = [];
  if (!readFrontmatterDescription(source).startsWith("Use when")) problems.push("its description does not start `Use when`");
  const titles = readBodyLines(source).filter((line) => /^# \S/.test(line)).length;
  if (titles !== 1) problems.push(`it carries ${titles === 0 ? "no H1" : "more than one H1"} — a skill has exactly one`);
  return problems.map((problem) => `${file} — ${problem}`);
}

/** Holds the rendered agents and skills to the shape `AGENT_GUIDE.md` §11 sets for them. @internal */
export function checkShape(repo: string): Divergence[] {
  const agents = walkSyncedTree(resolve(repo, ".claude/agents"))
    .filter((file) => file.endsWith(".md"))
    .flatMap((file) => checkAgentShape(`.claude/agents/${file}`, readFileSync(resolve(repo, ".claude/agents", file), "utf-8")));
  const skills = walkSyncedTree(resolve(repo, ".claude/skills"))
    .filter((file) => basename(file) === "SKILL.md")
    .flatMap((file) => checkSkillShape(`.claude/skills/${file}`, readFileSync(resolve(repo, ".claude/skills", file), "utf-8")));
  return [...agents, ...skills].map((detail) => ({ code: "shape", detail }));
}

function listSyncedFiles(trees: readonly SyncTree[], slug: string): CorpusFile[] {
  return trees.flatMap(({ tree, from }) =>
    [...mergeLayeredTree(from, slug).keys()].map((file) => ({
      file: `${tree}/${file}`,
      from: join(from.findLast((source) => existsSync(join(source, file))) ?? "", file),
    })),
  );
}

/** Every divergence between the repository and what a sync plans for it. @public */
export function checkSyncDrift(repo: string, { trees, files, slug }: SyncPlan, canonRoot = canonDir): Divergence[] {
  return [
    ...trees.flatMap((tree) => checkTree(repo, tree, slug)),
    ...checkFiles(repo, files, slug),
    ...checkGit(repo, [...files, ...listSyncedFiles(trees, slug)]),
    ...checkAgents(repo),
    ...checkPlacement(repo),
    ...checkBoundary(canonRoot),
    ...checkShape(repo),
  ];
}
