import { FEATURE_MARKER } from "../../curate/types";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import { LEDGER_ID, ledgerIdMessage } from "./ledger-ids";
import { blankSourceLiterals, findComments, findStylesheetComments } from "./source-scan";
import type { CommentSpan } from "./types";

const PERMITTED_TAGS = new Set(["public", "internal", "jsxImportSource", "jsxRuntime"]);

const PERMITTED_FORMS = `${[...PERMITTED_TAGS].map((tag) => `\`@${tag}\``).join(", ")} and an inline \`{@link}\``;

const TAG = /(?<![\w/])@([A-Za-z]+)/g;

const UNACTIONABLE = /\b(TODO|FIXME|XXX)\b/;

const TOOLING = /^(?:oxlint-|eslint-|biome-ignore|prettier-ignore|warden-allow\s|@ts-(?:ignore|expect-error|nocheck|check)\b|@jsx[A-Za-z]+\b)/;

// The linters read `global` only from a block comment, and only as a list of names.
const GLOBAL_NAME = String.raw`[A-Za-z_$][\w$]*(?:\s*:\s*[a-z]+)?`;
const GLOBALS = new RegExp(String.raw`^globals?\s+${GLOBAL_NAME}(?:\s*,\s*${GLOBAL_NAME})*\s*,?$`);

// A suppression reader matches one line, so a block running past it is prose nothing reads.
const SUPPRESSION = /^\/\*\s*[a-z][a-z0-9-]*:\s*\S+\s+—\s+[^\n]*\*\/$/;

const TRIPLE_SLASH = /^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b/;

const TALLY =
  /\bthe\s+(?:both|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:[A-Za-z][A-Za-z-]*\s+){0,3}?([A-Za-z][A-Za-z-]{2,}s)\b/i;

const NOT_A_PLURAL = new Set([
  "always",
  "perhaps",
  "thus",
  "less",
  "plus",
  "was",
  "has",
  "does",
  "its",
  "this",
  "else",
  "unless",
  "across",
  "versus",
  "whereas",
]);

const LOAD_BEARING_NUMBER = /\b(?:RFC|NIST|L3|WebAuthn|bytes|bits|ms|rem|digits|characters|columns)\b|§|\b\d+-bit\b/;

const ENUMERATION = /^\s*(?:[—:(]|-\s)/;

const BANNER = /^(?:\/\/|\/\*+)\s*(?:[-=*#~_+]{3,}|[─-╿]{2,})/;

const COMMENTED_OUT = [
  /^\/\/\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*[=:]/,
  /^\/\/\s*(?:import|export)\s+(?:type\s+)?[{*A-Za-z_$"']/,
  /^\/\/\s*(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*[(<]/,
  /^\/\/\s*(?:interface|class|enum)\s+[A-Za-z_$][\w$]*\s*[{<]/,
  /^\/\/\s*return\s[^.?!]*;\s*$/,
  /^\/\/\s*[})\]][;,)\]}]*\s*$/,
  /^\/\/\s*[\w$.[\]]+\s*\([^)]*\)\s*;\s*$/,
];

function body(span: CommentSpan): string {
  return span.text
    .replace(/^\/\*+/, "")
    .replace(/\*+\/$/, "")
    .replace(/^\/\//, "")
    .trim();
}

const ANNOTATION = /^--[ \t]*[a-z][a-z0-9-]*:[ \t]*\S+$/;

function isAnnotationBlock(span: CommentSpan): boolean {
  if (span.kind !== "block" || span.text.startsWith("/**")) return false;
  // A marker sharing a line with `/*` or `*/` is one no whole-line reader can parse.
  const lines = span.text.split("\n");
  const closer = lines.pop();
  const opener = lines.shift();
  if (opener?.trim() !== "/*" || closer?.trim() !== "*/") return false;
  const marked = lines.map((line) => line.trim()).filter((line) => line !== "");
  return marked.length > 0 && marked.every((line) => ANNOTATION.test(line));
}

/** Whether a comment is machine-readable directive rather than prose — outside the budget entirely. @public */
export function isToolingDirective(span: CommentSpan): boolean {
  const text = body(span);
  const declaresGlobals = span.kind === "block" && GLOBALS.test(text);
  const singleLineTooling = TOOLING.test(text) && !text.includes("\n");
  const curationMarker = !span.text.includes("\n") && !span.text.startsWith("/**") && FEATURE_MARKER.test(text);
  return (
    singleLineTooling || declaresGlobals || curationMarker || SUPPRESSION.test(span.text) || TRIPLE_SLASH.test(span.text) || isAnnotationBlock(span)
  );
}

const INLINE_LINK = /\{@link\s[^}]*\}/g;

const CODE_SPAN = /`[^`\n]*`/g;

function rejectedTags(span: CommentSpan): string[] {
  return [...span.text.replace(INLINE_LINK, "").replace(CODE_SPAN, "").matchAll(TAG)]
    .map((match) => match[1] ?? "")
    .filter((tag) => !PERMITTED_TAGS.has(tag));
}

function judgeBlock(file: string, span: CommentSpan, stylesheet: boolean): Finding[] {
  const lines = span.text.split("\n").length;
  const tsdoc = !stylesheet && span.text.startsWith("/**");
  const findings: Finding[] = [];
  if (BANNER.test(span.text.trim())) {
    findings.push(createFailure("section banner — file structure is what files and exports are for", { file, line: span.line }));
  }
  if (lines > (tsdoc ? 1 : 2)) {
    findings.push(
      tsdoc
        ? createFailure(`TSDoc spans ${lines} lines — the comment budget permits one`, {
            rule: "code-rules-comment-budget",
            file,
            line: span.line,
            detail: ["cut it to one sentence on one line, or delete it — a claim about behavior belongs in a test"],
          })
        : createFailure(`inline why spans ${lines} lines — the comment budget caps one at two`, {
            rule: "code-rules-comment-budget",
            file,
            line: span.line,
            detail: ["keep the part a reader could not derive and would get wrong, in one or two lines; delete the rest"],
          }),
    );
  }
  for (const tag of stylesheet ? [] : rejectedTags(span)) {
    findings.push(
      createFailure(`\`@${tag}\` — the comment budget permits only ${PERMITTED_FORMS}`, {
        rule: "code-rules-comment-budget",
        file,
        line: span.line,
        detail: ["delete the tag; the signature is the parameter documentation, and usage belongs in the unit's `README.md`"],
      }),
    );
  }
  return findings;
}

function judgeLine(file: string, span: CommentSpan): Finding[] {
  if (BANNER.test(span.text.trim())) {
    return [createFailure("section banner — file structure is what files and exports are for", { file, line: span.line })];
  }
  if (COMMENTED_OUT.some((pattern) => pattern.test(span.text.trim()))) {
    return [createFailure("commented-out code — git holds it", { file, line: span.line })];
  }
  return [];
}

const STOP_WORDS = new Set([
  "all",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "by",
  "each",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "per",
  "that",
  "the",
  "these",
  "this",
  "those",
  "to",
  "was",
  "were",
  "with",
]);

const GLOSSED_MEMBER = /^[^\S\n]*\n?[^\S\n]*(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*([:(<])/;

const NOT_A_MEMBER = new Set(["if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "new"]);

const FILLER = new Set(["carries", "contains", "draws", "gets", "given", "holds", "one", "own", "returns"]);

const SECOND_CLAUSE = /[;:—]|\.\s+\S/;

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

function nameWords(name: string): string[] {
  return contentWords(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2"));
}

const KEYED_TYPE = /\b(?:Record|Map|ReadonlyMap|WeakMap)\s*</;

const LISTED_TYPE = /\[\]|\b(?:Array|ReadonlyArray)\s*</;

function declaredType(rest: string): string {
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const char = rest[i] ?? "";
    if ("<([{".includes(char)) depth++;
    else if (">)]}".includes(char) && rest[i - 1] !== "=") depth--;
    if (depth < 0 || (depth === 0 && (char === ";" || char === "\n" || char === ","))) return rest.slice(0, i);
  }
  return rest;
}

function singular(word: string): string {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

function typeWords(type: string): Set<string> {
  return new Set([
    ...nameWords(type),
    ...(KEYED_TYPE.test(type) ? ["keyed", "key", "keys", "map", "mapping"] : []),
    ...(LISTED_TYPE.test(type) ? ["list", "array"] : []),
  ]);
}

function expands(word: string, part: string): boolean {
  return word === part || (part.length >= 3 && word.length >= part.length + 3 && word.startsWith(part));
}

const TOP_LEVEL_EXPORT =
  /^[^\S\n]*\n(?:export\s+)(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/;

const INFLECTION = /^(?:s|es|ed|d|ing)$/;

function namesPart(word: string, part: string): boolean {
  return expands(word, part) || (word.startsWith(part) && INFLECTION.test(word.slice(part.length)));
}

function judgeExportGloss(file: string, span: CommentSpan, name: string): Finding[] {
  const prose = body(span).replace(/@(?:public|internal)\b/g, "");
  if (SECOND_CLAUSE.test(prose)) return [];
  const own = nameWords(name);
  const said = contentWords(prose);
  const spellsTheNameBack = own.length > 0 && own.every((part) => said.some((word) => namesPart(word, part)));
  const adds = said.filter((word) => !own.some((part) => namesPart(word, part)) && !FILLER.has(word));
  if (!spellsTheNameBack || adds.length > 0) return [];
  return [
    createFailure(`\`${name}\` — the TSDoc spells the export's name back, which the comment budget has no room for`, {
      rule: "agent-guide-tsdoc-restates-name",
      file,
      line: span.line,
      detail: ["delete it, or say what the name and the signature do not: a default, a unit, a constraint, a caveat"],
    }),
  ];
}

function judgeGloss(file: string, source: string, span: CommentSpan): Finding[] {
  if (span.kind !== "block" || !span.text.startsWith("/**")) return [];
  const rest = source.slice(span.end);
  const exported = span.text.includes("\n") || (span.start > 0 && source[span.start - 1] !== "\n") ? undefined : TOP_LEVEL_EXPORT.exec(rest)?.[1];
  if (exported !== undefined) return judgeExportGloss(file, span, exported);
  const declared = GLOSSED_MEMBER.exec(rest);
  const field = declared?.[1];
  if (declared === null || field === undefined || NOT_A_MEMBER.has(field)) return [];

  const prose = body(span).replace(/@(?:public|internal)\b/g, "");
  if (SECOND_CLAUSE.test(prose)) return [];

  const own = new Set(nameWords(field));
  const typed = typeWords(declaredType(rest.slice(declared[0].length - (declared[2] === ":" ? 0 : 1))));
  const said = contentWords(prose);
  const spellsTheNameBack = own.size > 0 && [...own].every((part) => said.some((word) => expands(word, part)));
  const adds = said.filter((word) => ![...own].some((part) => expands(word, part)) && !typed.has(word) && !FILLER.has(word));
  const onlyTheType = said.length > 0 && said.every((word) => FILLER.has(word) || typed.has(singular(word)));
  const spellsBack = spellsTheNameBack && adds.length <= 1;
  if (!spellsBack && !onlyTheType) return [];

  const what = spellsBack ? "spells the field name back" : "restates the declared type";
  return [
    createFailure(`\`${field}\` — the gloss ${what}, which the comment budget has no room for`, {
      rule: "code-rules-field-gloss",
      file,
      line: span.line,
      detail: ["delete it, or say what the name and the type do not: a default, a unit, a constraint, a caveat"],
    }),
  ];
}

const DECLARATION =
  /^(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/;

const LOCAL_DECLARATION = /^(?:async\s+)?(?:(?:function\s*\*?|class|interface|type|enum)\s+[A-Za-z_$]|(?:const|let|var)\s+[A-Za-z_$[{])/;

// What a `declare global` or `declare module` block holds is the surface of the scope it augments.
const AMBIENT_SCOPE = /^(?:export\s+)?declare\s+(?:global\b|module\s)/;

const EXPORT_LIST = /\bexport\s+(?:type\s+)?\{([^}]*)\}(?!\s*from\b)/g;

const EXPORT_DEFAULT_NAME = /^export\s+default\s+([A-Za-z_$][\w$]*)\s*;/gm;

function locallyExportedNames(code: string): Set<string> {
  const listed = [...code.matchAll(EXPORT_LIST)].flatMap((match) =>
    (match[1] ?? "").split(",").map((item) => /^(?:type\s+)?([A-Za-z_$][\w$]*)/.exec(item.trim())?.[1] ?? ""),
  );
  const defaulted = [...code.matchAll(EXPORT_DEFAULT_NAME)].map((match) => match[1] ?? "");
  return new Set([...listed, ...defaulted].filter((name) => name !== ""));
}

interface Statement {
  start: number;
  text: string;
  name: string | undefined;
  exported: boolean;
  ambient: boolean;
}

interface Layout {
  statements: Statement[];
  depths: number[];
}

function layOut(code: string, offsets: readonly number[]): Layout {
  // A statement starts in column 0 at bracket depth 0, which the formatter guarantees.
  const starts: number[] = [];
  const depths: number[] = [];
  let depth = 0;
  let next = 0;
  for (let i = 0; i < code.length; i++) {
    for (; offsets[next] === i; next++) depths.push(depth);
    const char = code[i] ?? "";
    if (depth === 0 && (i === 0 || code[i - 1] === "\n") && /[^\s})\]>]/.test(char)) starts.push(i);
    if (char === "{" || char === "(" || char === "[") depth++;
    else if (char === "}" || char === ")" || char === "]") depth--;
  }
  const exportedNames = locallyExportedNames(code);
  const statements = starts.map((start, index): Statement => {
    const text = code.slice(start, starts[index + 1] ?? code.length);
    const name = DECLARATION.exec(text)?.[1];
    const ambient = AMBIENT_SCOPE.test(text);
    const exported = ambient || /^export\b/.test(text) || (name !== undefined && exportedNames.has(name));
    return { start, text, name, exported, ambient };
  });
  return { statements, depths };
}

const RE_EXPORT_LIST = /^export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*,[^}]*\})\s*from\b/;

const mentions = (text: string, name: string): boolean => new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(text);

const TYPE_DECLARATION = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:interface|type|enum|namespace|module)\b/;

const ANNOTATION_END = /[\w$>\])}]$/;

function closingIndex(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i] ?? "";
    if (char === "{" || char === "(" || char === "[") depth++;
    else if ((char === "}" || char === ")" || char === "]") && --depth === 0) return i;
  }
  return text.length;
}

function opensBody(text: string, brace: number): boolean {
  const before = text.slice(0, brace).trimEnd();
  if (before.endsWith("=>") || before.endsWith(")")) return true;
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const char = before[i] ?? "";
    if (char === ")" && depth === 0) {
      const annotation = before.slice(i + 1).trim();
      const angles = (annotation.replaceAll("=>", "").match(/</g)?.length ?? 0) - (annotation.replaceAll("=>", "").match(/>/g)?.length ?? 0);
      return annotation.startsWith(":") && annotation.length > 1 && angles === 0 && ANNOTATION_END.test(annotation);
    }
    if (char === ")" || char === "]" || char === "}") depth++;
    else if (char === "(" || char === "[" || char === "{") {
      if (depth === 0) return false;
      depth--;
    } else if (depth === 0 && (char === ";" || char === "=")) return false;
  }
  return false;
}

function signatureOf(text: string): string {
  if (TYPE_DECLARATION.test(text)) return text;
  const out = text.split("");
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{" || !opensBody(text, i)) continue;
    const end = closingIndex(text, i);
    for (let j = i + 1; j < end; j++) if (out[j] !== "\n") out[j] = " ";
    i = end;
  }
  return out.join("");
}

function reachedFromExports(statements: readonly Statement[]): Set<string> {
  const reached = new Set<string>();
  let frontier = statements.filter((statement) => statement.exported).map((statement) => signatureOf(statement.text));
  while (frontier.length > 0) {
    const text = frontier.join("\n");
    const found = statements.filter(
      (statement) => !statement.exported && statement.name !== undefined && !reached.has(statement.name) && mentions(text, statement.name),
    );
    for (const statement of found) reached.add(statement.name ?? "");
    frontier = found.map((statement) => signatureOf(statement.text));
  }
  return reached;
}

function placementFailure(file: string, span: CommentSpan, what: string): Finding {
  return createFailure(`TSDoc on ${what} — the comment budget permits TSDoc only on an exported symbol`, {
    rule: "code-rules-comment-budget",
    file,
    line: span.line,
    detail: ["delete it: a claim about behavior belongs in a test, and a why the budget permits is a one-line `//`"],
  });
}

function judgePlacements(file: string, source: string, spans: readonly CommentSpan[]): Finding[] {
  const docs = spans.filter((span) => span.kind === "block" && span.text.startsWith("/**") && span.text !== "/**/");
  if (docs.length === 0 || file.endsWith(".d.ts")) return [];
  const code = blankSourceLiterals(source);
  const { statements, depths } = layOut(
    code,
    docs.map((span) => span.start),
  );
  let reached: Set<string> | undefined;

  return docs.flatMap((span, index): Finding[] => {
    const depth = depths[index] ?? 0;
    const between = depth === 0 && (span.start === 0 || source[span.start - 1] === "\n");
    const holder = between
      ? statements.find((statement) => statement.start >= span.end)
      : statements.findLast((statement) => statement.start <= span.start);
    if (holder?.ambient === true) return [];
    if (depth > 0 && LOCAL_DECLARATION.test(code.slice(span.end).trimStart())) return [placementFailure(file, span, "a local declaration")];
    if (between && holder !== undefined && RE_EXPORT_LIST.test(holder.text))
      return [placementFailure(file, span, "a re-export list, which documents no one symbol")];
    if (holder?.exported === true) return [];
    if (between) {
      return [
        placementFailure(
          file,
          span,
          holder?.name === undefined ? "a statement that declares nothing" : `\`${holder.name}\`, which is not exported`,
        ),
      ];
    }
    if (holder?.name === undefined) return [placementFailure(file, span, "a symbol inside a statement that exports nothing")];
    reached ??= reachedFromExports(statements);
    return reached.has(holder.name) ? [] : [placementFailure(file, span, `a member of \`${holder.name}\`, which no export reaches`)];
  });
}

const HELPER =
  /^(?:async\s+)?function\b|^(?:const|let)\s+[A-Za-z_$][\w$]*\s*(?::[^=\n]*)?=\s*(?:async\s+)?(?:function\b|[A-Za-z_$][\w$]*\s*=>|\([^\n]*=>)/;

function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let i = source.indexOf("\n"); i !== -1 && i < offset; i = source.indexOf("\n", i + 1)) line++;
  return line;
}

const HELPER_SUMMARY = "`//` on ";

/** Whether `finding` is a `//` run over an unexported helper, the one finding a comment-budget baseline may hold. @internal */
export function isHelperSummary(finding: Finding): boolean {
  return finding.message.startsWith(HELPER_SUMMARY);
}

function blankDirectives(source: string, directives: readonly CommentSpan[]): string {
  let blanked = "";
  let from = 0;
  for (const span of directives) {
    blanked += source.slice(from, span.start) + span.text.replace(/[^\n]/g, " ");
    from = span.end;
  }
  return blanked + source.slice(from);
}

function belowDirectiveLines(sourceLines: readonly string[], transparentLines: readonly string[], line: number): number {
  let below = line + 1;
  while ((transparentLines[below - 1] ?? "x").trim() === "" && (sourceLines[below - 1] ?? "").trim() !== "") below++;
  return below;
}

function judgeHelperSummaries(file: string, source: string, transparent: string, spans: readonly CommentSpan[]): Finding[] {
  const runs = spans.filter((span) => span.kind === "line" && (span.start === 0 || source[span.start - 1] === "\n"));
  if (runs.length === 0 || file.endsWith(".d.ts")) return [];
  const code = blankSourceLiterals(source);
  const helpers = new Map(
    layOut(code, [])
      .statements.filter((statement) => !statement.exported && statement.name !== undefined && HELPER.test(statement.text))
      .map((statement) => [lineOf(source, statement.start), statement.name ?? ""]),
  );
  const sourceLines = source.split("\n");
  const transparentLines = transparent.split("\n");
  const findings: Finding[] = [];
  for (let index = 0; index < runs.length; index++) {
    const span = runs[index];
    const next = runs[index + 1];
    if (span === undefined || (next !== undefined && next.line === span.line + 1)) continue;
    const helper = helpers.get(belowDirectiveLines(sourceLines, transparentLines, span.line));
    if (helper === undefined) continue;
    let head = span;
    for (let back = index - 1; back >= 0 && runs[back]?.line === head.line - 1; back--) head = runs[back] ?? head;
    findings.push(
      createFailure(`${HELPER_SUMMARY}\`${helper}\`, which is not exported — the comment budget permits a summary only on an exported symbol`, {
        rule: "code-rules-comment-budget",
        file,
        line: head.line,
        detail: ["delete it, or move a why the budget permits into the body, beside the line it explains"],
      }),
    );
  }
  return findings;
}

function glossedMember(source: string, span: CommentSpan): string | undefined {
  if (span.start === 0 || source[span.start - 1] === "\n") return undefined;
  const member = GLOSSED_MEMBER.exec(source.slice(span.end))?.[1];
  return member === undefined || NOT_A_MEMBER.has(member) ? undefined : member;
}

function judgeDoubledGlosses(file: string, source: string, spans: readonly CommentSpan[]): Finding[] {
  return spans.flatMap((span, index): Finding[] => {
    if (span.kind !== "block" || !span.text.startsWith("/**")) return [];
    const name = glossedMember(source, span);
    if (name === undefined) return [];
    let head: CommentSpan | undefined;
    for (let back = index - 1; back >= 0; back--) {
      const previous = spans[back];
      const below = head ?? span;
      if (previous?.kind !== "line" || !ownsItsLine(source, previous) || previous.line !== below.line - 1) break;
      head = previous;
    }
    if (head === undefined) return [];
    return [
      createFailure(`\`//\` beside the TSDoc gloss on \`${name}\` — one symbol earns one gloss, which the comment budget counts across both`, {
        rule: "code-rules-field-gloss",
        file,
        line: head.line,
        detail: ["keep the one-line gloss and delete the `//`, or fold the fact it carries into the gloss"],
      }),
    ];
  });
}

function judgeLedgerId(file: string, span: CommentSpan): Finding[] {
  const match = LEDGER_ID.exec(span.text);
  if (match === null) return [];
  const line = span.line + (span.text.slice(0, match.index).match(/\n/g)?.length ?? 0);
  return [
    createFailure(ledgerIdMessage(match[0], "a comment"), {
      rule: "code-rules-comment-forbidden",
      file,
      line,
      detail: ["say why in the comment itself; the row stays in the ledger"],
    }),
  ];
}

function judgeTally(file: string, span: CommentSpan): Finding[] {
  const text = body(span);
  if (LOAD_BEARING_NUMBER.test(text)) return [];
  const match = TALLY.exec(text);
  if (match === null || NOT_A_PLURAL.has((match[1] ?? "").toLowerCase())) return [];
  if (ENUMERATION.test(text.slice(match.index + match[0].length))) return [];

  return [
    createFailure(`inventory count \`${match[0]}\` — a comment records that a thing exists, not how many`, {
      file,
      line: span.line,
      detail: ["drop the count, or name the items so a reader catches the drift on the line"],
    }),
  ];
}

function ownsItsLine(source: string, span: CommentSpan): boolean {
  const start = source.lastIndexOf("\n", span.start) + 1;
  return source.slice(start, span.start).trim() === "";
}

function lastLineOf(span: CommentSpan): number {
  return span.line + (span.text.match(/\n/g)?.length ?? 0);
}

function onlyBlankBetween(source: string, previous: CommentSpan, span: CommentSpan): boolean {
  return source.slice(previous.end, span.start).trim() === "";
}

function judgeRuns(file: string, source: string, spans: readonly CommentSpan[], licensed: boolean): Finding[] {
  const owned = spans.filter((span) => !span.text.startsWith("/**") && ownsItsLine(source, span));
  const findings: Finding[] = [];
  let run: CommentSpan[] = [];

  const close = (): void => {
    const head = run[0];
    const lines = run.reduce((total, span) => total + lastLineOf(span) - span.line + 1, 0);
    if (run.length >= 2 && lines >= 3 && head !== undefined && !(licensed && head === owned[0])) {
      findings.push(
        createFailure(`${lines} comment lines in one run — the comment budget caps an inline why at two`, {
          rule: "code-rules-comment-budget",
          file,
          line: head.line,
          detail: ["keep the part a reader could not derive and would get wrong, in one or two lines; delete the rest"],
        }),
      );
    }
    run = [];
  };

  for (const span of owned) {
    const previous = run[run.length - 1];
    if (previous !== undefined && !onlyBlankBetween(source, previous, span)) close();
    run.push(span);
  }
  close();
  return findings;
}

function judgeStackedDocs(file: string, source: string, spans: readonly CommentSpan[]): Finding[] {
  const isDoc = (span: CommentSpan | undefined): span is CommentSpan => span?.kind === "block" && span.text.startsWith("/**");
  return spans.flatMap((span, index): Finding[] => {
    const next = spans[index + 1];
    if (!isDoc(span) || !isDoc(next) || !onlyBlankBetween(source, span, next)) return [];
    const isFileHeader = span.line === 1 && next.line > span.line + span.text.split("\n").length;
    if (isFileHeader) return [];
    return [
      createFailure("TSDoc block directly above another — the comment budget permits one line of TSDoc on an export", {
        rule: "code-rules-comment-budget",
        file,
        line: span.line,
        detail: ["keep the one line a caller needs and delete the rest"],
      }),
    ];
  });
}

const TEST_SOURCE = /\.(?:test|browser|workerd|accept)\.tsx?$/;

const CASE_MODIFIERS = String.raw`(?:\.(?:each|only|skip|todo|concurrent|serial|failing|fails|if|skipIf|todoIf|fixme|slow))*\s*(?:\([^()]*\))?\s*\(\s*["'\`]`;

const TEST_CASE = new RegExp(String.raw`(?<![\w$.])(?:it|test)${CASE_MODIFIERS}`, "g");

const OPENS_TEST_CASE = new RegExp(String.raw`^(?:it|test)${CASE_MODIFIERS}`);

const ASSERTION = /^(?:await\s+)?expect\b/;

const SELF_REFERENCE = /\b(?:this|the)\s+(?:test|case|spec|assertion|claim)\b|\bprov(?:es|ed|e)\b|\bpin(?:s|ned)?\b|\basserts?\b/i;

function testIntentFailure(file: string, line: number, what: string): Finding {
  return createFailure(`test-intent comment ${what} — a test's name says what it proves`, {
    rule: "code-rules-comment-budget",
    file,
    line,
    detail: ["fold the reason into the test name, or delete it; only an adversarial fixture keeps a one-line note, on the fixture itself"],
  });
}

function judgeTestIntent(file: string, source: string, spans: readonly CommentSpan[]): Finding[] {
  const notes = spans.filter((span) => span.kind === "line");
  if (notes.length === 0 || !TEST_SOURCE.test(file)) return [];
  const code = blankSourceLiterals(source);
  const cases = [...code.matchAll(TEST_CASE)].map((match): [number, number] => {
    const open = (match.index ?? 0) + match[0].lastIndexOf("(");
    return [open, closingIndex(code, open)];
  });
  const findings: Finding[] = [];
  let head: CommentSpan | undefined;
  for (const [index, span] of notes.entries()) {
    const owned = ownsItsLine(source, span);
    const next = notes[index + 1];
    if (owned) head ??= span;
    if (!owned) {
      const host = source.slice(source.lastIndexOf("\n", span.start) + 1, span.start).trimStart();
      if (ASSERTION.test(host)) findings.push(testIntentFailure(file, span.line, "on an assertion"));
    } else if (next === undefined || next.line !== span.line + 1 || !ownsItsLine(source, next)) {
      if (OPENS_TEST_CASE.test(source.slice(span.end).trimStart()))
        findings.push(testIntentFailure(file, head?.line ?? span.line, "above a test case"));
      head = undefined;
    }
    if (SELF_REFERENCE.test(body(span)) && cases.some(([open, close]) => span.start > open && span.start < close)) {
      findings.push(testIntentFailure(file, span.line, "naming the test's own claim"));
    }
  }
  return findings;
}

/** Every way `file` exceeds the `CODE_RULES.md` §5a comment budget, in source order. @public */
export function validateCommentBudget(file: string, source: string, licensed = false): Finding[] {
  const stylesheet = file.endsWith(".css");
  const comments = stylesheet ? findStylesheetComments(source) : findComments(source);
  const spans = comments.filter((span) => !isToolingDirective(span));
  const transparent = blankDirectives(
    source,
    comments.filter((span) => isToolingDirective(span)),
  );
  const perComment = spans.flatMap((span) => [
    ...(span.kind === "block"
      ? [...judgeBlock(file, span, stylesheet), ...(stylesheet ? [] : judgeGloss(file, source, span))]
      : judgeLine(file, span)),
    ...judgeTally(file, span),
  ]);
  const unactionable = comments
    .filter((span) => UNACTIONABLE.test(span.text))
    .map((span) => createFailure("`TODO`/`FIXME`/`XXX` in a comment — open a ledger task", { file, line: span.line }));
  const ledgerIds = comments.flatMap((span) => judgeLedgerId(file, span));
  const placements = stylesheet
    ? []
    : [
        ...judgePlacements(file, source, spans),
        ...judgeHelperSummaries(file, source, transparent, spans),
        ...judgeDoubledGlosses(file, source, spans),
        ...judgeTestIntent(file, transparent, spans),
        ...judgeStackedDocs(file, transparent, spans),
      ];
  return [...perComment, ...unactionable, ...placements, ...ledgerIds, ...judgeRuns(file, source, spans, licensed)].sort(
    (a, b) => (a.line ?? 0) - (b.line ?? 0),
  );
}
