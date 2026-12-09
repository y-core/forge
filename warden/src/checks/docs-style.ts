import { basename, dirname } from "node:path";

import { deriveGithubSlug } from "../../../src/tooling/gate/checks/markdown-parse";
import type { Finding } from "../../../src/tooling/gate/types";

/** The level each documentation-standard rule reports at — the one switch that moves a rule from `warn` to `fail`. @internal */
export const DOC_STANDARD_LEVELS = {
  "agent-guide-sentence-case-headings": "fail",
  "agent-guide-heading-length": "fail",
  "agent-guide-link-id-initials": "fail",
  "agent-guide-descriptive-link-text": "fail",
  "agent-guide-opening-blockquote": "fail",
  "agent-guide-readme-shape": "fail",
  "plain-language-us-spelling": "fail",
} as const satisfies Record<string, Finding["level"]>;

/** A rule the documentation standard adds to the docs check. @internal */
export type DocStandardRule = keyof typeof DOC_STANDARD_LEVELS;

/** Names, and the one fixed title, a sentence-case heading keeps capitalized wherever they stand. @internal */
export const PROPER_NOUNS: readonly string[] = [
  "Bun",
  "Chrome",
  "Chromium",
  "CLAUDE",
  "Claude",
  "Cloudflare",
  "Codex",
  "CORS",
  "CSRF",
  "CSS",
  "D1",
  "Durable Objects",
  "English",
  "Firefox",
  "Git",
  "GitHub",
  "Google",
  "HTML",
  "HTMX",
  "HTTP",
  "JavaScript",
  "JSON",
  "JSX",
  "JWT",
  "KV",
  "Markdown",
  "MCP",
  "Merriam-Webster",
  "Microsoft",
  "Node",
  "OAuth",
  "OIDC",
  "OKLab",
  "PDF",
  "Playwright",
  "Quick Reference",
  "R2",
  "Radix",
  "README",
  "Remix",
  "Safari",
  "SQLite",
  "SSR",
  "Tailwind",
  "TOML",
  "TOTP",
  "Turnstile",
  "TypeScript",
  "Unicode",
  "URL",
  "Valibot",
  "Vitest",
  "Web Crypto",
  "WebAuthn",
  "WebKit",
  "Worker",
  "Workers",
  "Wrangler",
  "YAML",
];

/** Which README shape a file is held to: a namespace's, a command's, or a container's that routes to its children. @internal */
export type ReadmeKind = "namespace" | "cli" | "container";

const SECTION_TITLE_WORDS = { min: 3, max: 8 } as const;
const NON_DESCRIPTIVE_LINK_TEXT = /\[(here|this page)\](?=[([])/gi;
const URL_TEXT = /\bhttps?:\/\/\S+|\bwww\.\S+/g;

const HEADING = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const NUMBERED_SECTION = /^#{2,3} (\d[A-Za-z0-9]*)\. (.+)$/;
const SECTION_PREFIX = /^\d[A-Za-z0-9]*\.\s+/;
const LINK_TO_TEXT = /\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g;
const INLINE_DESTINATION = /\]\([^)]*\)/g;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const TOKEN = /`[^`]*`|\S+/g;
const INLINE_CODE = /`[^`]*`/g;
const ABSOLUTE_HREF = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/;

const ACRONYM = /^(?:[A-Z0-9]*[A-Z][A-Z0-9]*[A-Z0-9](?:s|'s)?|[A-Z])$/;
const COMPOUND_OR_PATH = /[a-z][A-Z]|[._/\\]|\d/;
const SINGLE_WORD_NOUNS = new Set(PROPER_NOUNS.filter((noun) => !noun.includes(" ")));
const phraseNouns = PROPER_NOUNS.filter((noun) => noun.includes(" "));

const GETTING_STARTED = /^(?:\d[A-Za-z0-9]*\.\s+)?getting started$/i;
const SEE_ALSO = /^(?:\d[A-Za-z0-9]*\.\s+)?see also$/i;
const IMPORT_LINE = /^\s*import\b.*\bfrom\s*["']|^\s*import\s*["']/;
const PACKAGE_SUBPATH = /^@[\w.-]+\/[\w.-]+(?:\/[\w.*-]+)*$|^\.?\/?[a-z][\w-]*(?:\/[\w.*-]+)+$/;
const ONE_CODE_SPAN = /^`[^`]+`$/;
const BARE_IDENTIFIER = /^[A-Za-z_$][\w$]*\(\)$|^[a-z][a-z0-9]*[A-Z]\w*$|^[A-Z][a-z0-9]+[A-Z]\w*$/;

function createStandardFinding(rule: DocStandardRule, message: string, file: string, line?: number): Finding {
  return { level: DOC_STANDARD_LEVELS[rule], message, rule, file, ...(line === undefined ? {} : { line }) };
}

function listHeadings(stripped: readonly string[]): { level: number; title: string; line: number }[] {
  return stripped.flatMap((text, index) => {
    const match = HEADING.exec(text);
    return match === null ? [] : [{ level: match[1]?.length ?? 0, title: match[2] ?? "", line: index + 1 }];
  });
}

function splitHeadingTokens(title: string): string[] {
  return title.replace(SECTION_PREFIX, "").replace(LINK_TO_TEXT, "$1").match(TOKEN) ?? [];
}

function keepsItsCapital(part: string): boolean {
  const word = part.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  if (!/^[A-Z]/.test(word)) return true;
  return ACRONYM.test(word) || COMPOUND_OR_PATH.test(word) || SINGLE_WORD_NOUNS.has(word.replace(/'s$/, ""));
}

const ISE_STEMS = "custom|normal|recogn|organ|initial|serial|author|priorit|minim|optim|sanit|final|summar|emphas|special|general|util|real";
/** The British spellings of `PLAIN_LANGUAGE.md` §11a but the color word, shared by the markdown check and the code rule. @internal */
export const BRITISH_WORDS = String.raw`behaviour\w*|(?:hon|fav|lab|neighb|flav|hum|harb|rum|arm|vap|vig|endeav)our\w*|cancell(?:ed|ing)|(?:un)?(?:mod|lev|trav|fu|tunn)ell(?:ed|ing|ers?)|(?:sign|marsh|tot)all(?:ed|ing)|(?:un|re)?labell(?:ed|ing)(?!by)|enrolments?|licences?|centr(?:e|es|ed|ing)|catalogu(?:e|es|ed|ing)|judgements?|(?:un)?(?:${ISE_STEMS})is(?:e|es|ed|ing|ation|ations|er|ers|able)`;
const BRITISH = new RegExp(String.raw`(?<![A-Za-z0-9\x60./])(?:${BRITISH_WORDS}|colo(?:u)r\w*)(?![A-Za-z0-9\x60/]|\.\w)`, "gi");
const CODE_SPAN = /(\x60+)(?:(?!\n[ \t]*\n)[^])*?\1/g;
const NOT_PROSE = /<!--.*?-->|\]\([^)]*\)|^\s{0,3}\[[^\]]+\]:.*$|<https?:[^>]*>|https?:\/\/\S+/g;
const blank = (part: string): string => part.replace(/[^\n]/g, " ");

/** Prose spelled the British way, outside code, comments and link destinations (`PLAIN_LANGUAGE.md` §11a). @internal */
export function validateSpelling(file: string, stripped: readonly string[]): Finding[] {
  const lines = stripped.join("\n").replace(CODE_SPAN, blank).split("\n");
  return lines.flatMap((text, index) =>
    [...text.replace(NOT_PROSE, blank).matchAll(BRITISH)].map(([word]) =>
      createStandardFinding("plain-language-us-spelling", `\x60${word}\x60 is British spelling — write the US form`, file, index + 1),
    ),
  );
}

/** The words of a heading capitalized against sentence case, its first word, code spans and proper nouns aside. @internal */
export function findTitleCasedWords(title: string): string[] {
  const unphrased = phraseNouns.reduce((text, phrase) => text.replaceAll(phrase, "proper"), title);
  return splitHeadingTokens(unphrased)
    .flatMap((token) => (token.startsWith("`") || SINGLE_WORD_NOUNS.has(token.replace(/[^A-Za-z0-9-]+$/, "")) ? ["`"] : token.split(/[-/]/)))
    .slice(1)
    .filter((part) => !keepsItsCapital(part));
}

/** How many words a heading holds, its section number aside and each code span one word. @internal */
export function countHeadingWords(title: string): number {
  return splitHeadingTokens(title).filter((token) => token.startsWith("`") || /[A-Za-z0-9]/.test(token)).length;
}

/** Headings out of sentence case, and a heading whose anchor an earlier one in the file already takes. @internal */
export function validateHeadingCase(file: string, stripped: readonly string[]): Finding[] {
  const firstAt = new Map<string, number>();
  return listHeadings(stripped).flatMap(({ title, line }) => {
    const findings: Finding[] = [];
    const capitalized = findTitleCasedWords(title);
    if (capitalized.length > 0) {
      const words = capitalized.map((word) => `\`${word}\``).join(", ");
      findings.push(
        createStandardFinding("agent-guide-sentence-case-headings", `heading \`${title}\` is not sentence case — lower-case ${words}`, file, line),
      );
    }
    const slug = deriveGithubSlug(title);
    const earlier = firstAt.get(slug);
    if (earlier === undefined) firstAt.set(slug, line);
    else
      findings.push(
        createStandardFinding("agent-guide-sentence-case-headings", `heading \`${title}\` repeats the heading at line ${earlier}`, file, line),
      );
    return findings;
  });
}

/** Numbered section titles outside the word band, the Quick Reference aside. @internal */
export function validateSectionTitleLength(file: string, stripped: readonly string[]): Finding[] {
  const { min, max } = SECTION_TITLE_WORDS;
  return stripped.flatMap((text, index) => {
    const [, number = "0", title = ""] = NUMBERED_SECTION.exec(text) ?? [];
    if (number === "0") return [];
    const count = countHeadingWords(title);
    if (count >= min && count <= max) return [];
    return [
      createStandardFinding(
        "agent-guide-heading-length",
        `section title \`${title}\` is ${count} word${count === 1 ? "" : "s"} (${min} to ${max})`,
        file,
        index + 1,
      ),
    ];
  });
}

/** Link text that names the act of linking, or a URL standing as the text. @internal */
export function validateLinkText(file: string, stripped: readonly string[]): Finding[] {
  return stripped.flatMap((text, index) => {
    if (LINK_DEFINITION.test(text)) return [];
    const prose = text.replace(INLINE_CODE, " ");
    const vague = [...prose.matchAll(NON_DESCRIPTIVE_LINK_TEXT)].map((match) =>
      createStandardFinding(
        "agent-guide-descriptive-link-text",
        `link text \`[${match[1] ?? ""}]\` does not say where it leads — name the destination`,
        file,
        index + 1,
      ),
    );
    const urls = [...prose.replace(INLINE_DESTINATION, "]").matchAll(URL_TEXT)].map((match) =>
      createStandardFinding(
        "agent-guide-descriptive-link-text",
        `bare URL \`${match[0].replace(/[>)\].,;]+$/, "")}\` — link it under text naming what it leads to`,
        file,
        index + 1,
      ),
    );
    return [...vague, ...urls];
  });
}

/** The initials a link id opens with, from its target's filename — `TEST_RUNNERS.md` is `tr` — or undefined for a URL or a non-markdown target. @internal */
export function deriveDocumentInitials(destination: string): string | undefined {
  if (ABSOLUTE_HREF.test(destination) || destination.startsWith("<")) return undefined;
  const path = destination.split("#")[0] ?? "";
  const name = basename(path);
  if (!name.endsWith(".md")) return undefined;
  if (name === "README.md") {
    const directory = basename(dirname(path));
    return /^[A-Za-z]/.test(directory) ? directory.toLowerCase() : undefined;
  }
  const stem = name.slice(0, -".md".length);
  if (/[a-z]/.test(stem)) return stem.replace(/^[\d_.-]+/, "").toLowerCase() || undefined;
  return stem
    .split(/[_\-.\s]+/)
    .filter((word) => word !== "")
    .map((word) => word.charAt(0).toLowerCase())
    .join("");
}

/** Link ids that do not open with their target filename's initials. @internal */
export function validateLinkIds(file: string, definitions: ReadonlyMap<string, { destination: string; line: number }>): Finding[] {
  return [...definitions].flatMap(([id, { destination, line }]) => {
    const initials = deriveDocumentInitials(destination);
    if (initials === undefined || initials === "" || id === initials || id.startsWith(`${initials}-`)) return [];
    const path = destination.split("#")[0] ?? "";
    const name = basename(path);
    const source =
      name === "README.md"
        ? `the directory of \`${path}\``
        : /[a-z]/.test(name.slice(0, -".md".length))
          ? `the name of \`${name}\``
          : `the initials of \`${name}\``;
    return [createStandardFinding("agent-guide-link-id-initials", `link id \`[${id}]\` does not open with \`${initials}\`, ${source}`, file, line)];
  });
}

/** The blockquote after the H1: a purpose, then a `Reader:` line, then any `Defers to:` line. @internal */
export function validateOpening(file: string, stripped: readonly string[]): Finding[] {
  const title = stripped.findIndex((text) => /^# \S/.test(text));
  const report = (problem: string, line?: number): Finding[] => [
    createStandardFinding(
      "agent-guide-opening-blockquote",
      `${problem} — open with a purpose, then \`Reader:\`, then any \`Defers to:\``,
      file,
      line,
    ),
  ];
  if (title === -1) return report("no H1, so no opening blockquote follows one");

  const first = stripped.findIndex((text, index) => index > title && text.trim() !== "");
  if (first === -1 || !stripped[first]?.startsWith(">")) return report("no blockquote follows the H1", title + 1);

  const end = stripped.findIndex((text, index) => index > first && !text.startsWith(">"));
  const quote = stripped.slice(first, end === -1 ? undefined : end).map((text) => text.replace(/^>\s?/, ""));
  const labeled = (label: string): number => quote.findIndex((text) => new RegExp(`^[*_]*${label}:`).test(text));
  const reader = labeled("Reader");
  const defers = labeled("Defers to");
  if (reader === -1) return report("the opening blockquote has no `Reader:` line", first + 1);
  if (defers !== -1 && defers < reader) return report("the opening blockquote puts `Defers to:` before `Reader:`", first + defers + 1);
  if (quote.slice(0, reader).join("").trim() === "") return report("the opening blockquote states no purpose before `Reader:`", first + 1);
  return [];
}

function isBareSymbol(title: string): boolean {
  if (ONE_CODE_SPAN.test(title)) return true;
  return BARE_IDENTIFIER.test(title) && !SINGLE_WORD_NOUNS.has(title);
}

function listOpeningProblems(source: readonly string[], stripped: readonly string[], kind: ReadmeKind): string[] {
  const frontmatterEnd = stripped[0] === "---" ? stripped.indexOf("---", 1) : -1;
  const title = stripped.findIndex((text) => /^# \S/.test(text));
  const start = Math.max(frontmatterEnd, title) + 1;
  const firstSection = stripped.findIndex((text, index) => index >= start && text.startsWith("## "));
  const end = firstSection === -1 ? stripped.length : firstSection;
  const paragraph = stripped.findIndex(
    (text, index) => index >= start && index < end && /\S/.test(text) && !LINK_DEFINITION.test(text) && !/^(?:#|---)/.test(text),
  );
  const problems = paragraph === -1 ? ["no paragraph opens it, naming the problem the code solves"] : [];
  if (kind !== "namespace") return problems;
  const importLine = source.findIndex((text, index) => index >= start && index < end && IMPORT_LINE.test(text));
  if (importLine === -1) problems.push("its opening carries no import line");
  else if (paragraph !== -1 && importLine < paragraph) problems.push("its import line comes before the opening paragraph");
  return problems;
}

/** A README's opening, its `Getting started` first and `See also` last, and no section named for a bare subpath or symbol. @internal */
export function validateReadmeShape(file: string, source: string, stripped: readonly string[], kind: ReadmeKind): Finding[] {
  const report = (problem: string, line?: number): Finding => createStandardFinding("agent-guide-readme-shape", problem, file, line);
  const findings = listOpeningProblems(source.split("\n"), stripped, kind).map((problem) => report(problem));
  const sections = listHeadings(stripped).filter(({ level }) => level === 2);

  if (kind !== "container") {
    const start = sections.findIndex(({ title }) => GETTING_STARTED.test(title));
    if (start === -1) findings.push(report("no `## Getting started` section"));
    else if (start !== 0) findings.push(report("`## Getting started` is not the first section", sections[start]?.line));
  }
  const close = sections.findIndex(({ title }) => SEE_ALSO.test(title));
  if (close === -1) findings.push(report("no `## See also` section"));
  else if (close !== sections.length - 1) findings.push(report("`## See also` is not the last section", sections[close]?.line));

  for (const { title, line } of sections) {
    if (PACKAGE_SUBPATH.test(title.replace(/^`([^`]+)`$/, "$1"))) findings.push(report(`\`## ${title}\` names a subpath — name the task`, line));
    else if (isBareSymbol(title)) findings.push(report(`\`## ${title}\` names a symbol — name the task`, line));
  }
  return findings;
}
