import { createFailure } from "../finding";
import type { Finding } from "../types";
import { LEDGER_ID, ledgerIdMessage } from "./ledger-ids";
import { blankSourceLiterals, findComments, findStylesheetComments } from "./source-scan";
import type { CommentSpan } from "./types";

const PERMITTED_TAGS = new Set(["public", "internal", "jsxImportSource", "jsxRuntime"]);

const PERMITTED_FORMS = `${[...PERMITTED_TAGS].map((tag) => `\`@${tag}\``).join(", ")} and an inline \`{@link}\``;

const TAG = /(?<![\w/])@([A-Za-z]+)/g;

const UNACTIONABLE = /\b(TODO|FIXME|XXX)\b/;

const TOOLING = /^(?:oxlint-|eslint-|biome-ignore|prettier-ignore|@ts-|@jsx[A-Za-z]+\b)/;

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
  // The delimiters get lines of their own, because a marker sharing a line with `/*` or `*/` is one
  // no whole-line reader can parse — exempting it would buy silence for an annotation nothing reads.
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
  return TOOLING.test(text) || declaresGlobals || SUPPRESSION.test(span.text) || TRIPLE_SLASH.test(span.text) || isAnnotationBlock(span);
}

// `{@link X}` is the inline form: a cross-reference an editor resolves, costing the reader no line
// of its own. The bare tag is prose, and is judged as one.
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

const GLOSSED_FIELD = /^[^\S\n]*\n?[^\S\n]*(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:/;

const SECOND_CLAUSE = /[;:,—]|\.\s+\S/;

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

function nameWords(name: string): string[] {
  return contentWords(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2"));
}

// §5f, the half `judgeBlock` cannot reach: a one-line gloss is inside the budget by shape and still
// earns nothing when its words reduce to the field's own name.
function judgeGloss(file: string, source: string, span: CommentSpan): Finding[] {
  if (span.kind !== "block" || !span.text.startsWith("/**")) return [];
  const field = GLOSSED_FIELD.exec(source.slice(span.end))?.[1];
  if (field === undefined) return [];

  const prose = body(span).replace(/@(?:public|internal)\b/g, "");
  if (SECOND_CLAUSE.test(prose)) return [];

  const own = new Set(nameWords(field));
  const said = contentWords(prose);
  const spellsTheNameBack = own.size > 0 && [...own].every((word) => said.includes(word));
  const adds = said.filter((word) => !own.has(word));
  if (!spellsTheNameBack || adds.length > 1) return [];

  return [
    createFailure(`\`${field}\` — the gloss spells the field name back, which the comment budget has no room for`, {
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

// A statement starts in column 0 at bracket depth 0, which the formatter guarantees.
function layOut(code: string, offsets: readonly number[]): Layout {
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

const mentions = (text: string, name: string): boolean => new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(text);

function reachedFromExports(statements: readonly Statement[]): Set<string> {
  const reached = new Set<string>();
  let frontier = statements.filter((statement) => statement.exported).map((statement) => statement.text);
  while (frontier.length > 0) {
    const text = frontier.join("\n");
    const found = statements.filter(
      (statement) => !statement.exported && statement.name !== undefined && !reached.has(statement.name) && mentions(text, statement.name),
    );
    for (const statement of found) reached.add(statement.name ?? "");
    frontier = found.map((statement) => statement.text);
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

// §5a form 1 names an exported symbol, and §5f judges a member as a symbol of what holds it: a member
// is documented where an export reaches its holder, which is where a consumer's editor shows it.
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

function judgeRuns(file: string, source: string, spans: readonly CommentSpan[], licensed: boolean): Finding[] {
  const owned = spans.filter((span) => span.kind === "line" && ownsItsLine(source, span));
  const findings: Finding[] = [];
  let run: CommentSpan[] = [];

  const close = (): void => {
    const head = run[0];
    if (run.length >= 3 && head !== undefined && !(licensed && head === owned[0])) {
      findings.push(
        createFailure(`${run.length} consecutive \`//\` lines — the comment budget caps an inline why at two`, {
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
    if (previous !== undefined && span.line !== previous.line + 1) close();
    run.push(span);
  }
  close();
  return findings;
}

/** Every way `file` exceeds the `CODE_RULES.md` §5a comment budget, in source order. @public */
export function validateCommentBudget(file: string, source: string, licensed = false): Finding[] {
  const stylesheet = file.endsWith(".css");
  const comments = stylesheet ? findStylesheetComments(source) : findComments(source);
  const spans = comments.filter((span) => !isToolingDirective(span));
  const perComment = spans.flatMap((span) => [
    ...(span.kind === "block"
      ? [...judgeBlock(file, span, stylesheet), ...(stylesheet ? [] : judgeGloss(file, source, span))]
      : judgeLine(file, span)),
    ...(UNACTIONABLE.test(span.text) ? [createFailure("`TODO`/`FIXME`/`XXX` in a comment — open a ledger task", { file, line: span.line })] : []),
    ...judgeTally(file, span),
  ]);
  // A tooling directive is exempt from the budget, not from this: its reason is a comment like any other.
  const ledgerIds = comments.flatMap((span) => judgeLedgerId(file, span));
  const placements = stylesheet ? [] : judgePlacements(file, source, spans);
  return [...perComment, ...placements, ...ledgerIds, ...judgeRuns(file, source, spans, licensed)].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}
