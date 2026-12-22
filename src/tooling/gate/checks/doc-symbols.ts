import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { worktreeLatestTag, worktreeSourceAt, worktreeSourcesAt } from "../../cli/worktree";
import { parseChangelog } from "../changelog";
import { createCheckResult, createEmptyScanResult, createFailure, createWarning } from "../finding";
import type { CheckResult, Finding } from "../types";
import { collectExportOwners, findBarrelTarget } from "./barrel-parse";
import { isTestSource, maskSourceComments, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { DocSymbolCitation, DocSymbolsCheckOptions, ExportsMap } from "./types";

/** The verbs forge's exported functions open with — `BUILD_TOOLING.md` §2i's check layers, `CODE_RULES.md` §1d's factory verbs, and the predicate and I/O verbs its barrels export — so a cited name that opens with one claims to be callable. */
export const DOC_SYMBOL_VERBS: readonly string[] = [
  "check",
  "create",
  "define",
  "derive",
  "find",
  "format",
  "has",
  "is",
  "parse",
  "read",
  "render",
  "resolve",
  "send",
  "validate",
];

const CANDIDATE = new RegExp(String.raw`^((?:${DOC_SYMBOL_VERBS.join("|")})[A-Z][A-Za-z0-9]*)(?:\(\))?$`);

const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;

const INLINE_SPAN = /(`+)([^`]+?)\1(?!`)/g;

const DECLARATION =
  /\b(?:function\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const|let|var|interface|type|enum)\s+)([A-Za-z_$][\w$]*)|^[ \t]*(?:async[ \t]+)?([A-Za-z_$][\w$]*)[ \t]*\([^)\n]*\)[ \t]*(?::[^{\n]*)?\{/gm;

const DESTRUCTURED = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g;

const MEMBER = /^[ \t]*(?:(?:async|readonly|static|public|private|protected|get|set)[ \t]+)*([A-Za-z_$][\w$]*)\??\s*[(:<=]/gm;

function addDestructured(code: string, names: Set<string>): void {
  for (const match of code.matchAll(DESTRUCTURED)) {
    for (const part of (match[1] ?? "").split(",")) {
      const name = part.split(":").at(-1)?.split("=")[0]?.trim();
      if (name !== undefined && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
}

/** Splits a markdown document into the lines outside its code fences, by 1-based number, and the source of each fence. @public */
export function parseDocCode(source: string): { prose: { line: number; text: string }[]; fences: string[] } {
  const prose: { line: number; text: string }[] = [];
  const fences: string[] = [];
  let open: string | undefined;
  let body: string[] = [];
  source.split("\n").forEach((text, index) => {
    const marker = text.match(FENCE_OPEN)?.[1];
    if (open === undefined) {
      if (marker === undefined) prose.push({ line: index + 1, text });
      else open = marker;
      return;
    }
    if (marker !== undefined && marker[0] === open[0] && marker.length >= open.length && text.trim() === marker) {
      fences.push(body.join("\n"));
      open = undefined;
      body = [];
      return;
    }
    body.push(text);
  });
  if (open !== undefined) fences.push(body.join("\n"));
  return { prose, fences };
}

/** Every inline code span outside a fence that holds a bare, verb-prefixed camelCase identifier, `()` allowed. @public */
export function findDocSymbolCitations(source: string): DocSymbolCitation[] {
  return parseDocCode(source).prose.flatMap(({ line, text }) =>
    [...text.matchAll(INLINE_SPAN)].flatMap((match) => {
      const name = (match[2] ?? "").trim().match(CANDIDATE)?.[1];
      return name === undefined ? [] : [{ name, line }];
    }),
  );
}

/** Every name a fence of the document declares — a function, class, binding, type or method. @public */
export function findFenceDeclarations(source: string): Set<string> {
  const names = new Set<string>();
  for (const fence of parseDocCode(source).fences) {
    for (const match of fence.matchAll(DECLARATION)) {
      const name = match[1] ?? match[2];
      if (name !== undefined) names.add(name);
    }
    addDestructured(fence, names);
  }
  return names;
}

/** Every name a TypeScript source declares — a function, class, binding, destructured binding, or a member of a type, class or object literal. @public */
export function findSourceDeclarations(source: string): Set<string> {
  const code = maskSourceComments(source);
  const names = new Set<string>();
  for (const pattern of [DECLARATION, MEMBER]) {
    for (const match of code.matchAll(pattern)) {
      const name = match[1] ?? match[2];
      if (name !== undefined) names.add(name);
    }
  }
  addDestructured(code, names);
  return names;
}

/** One finding for each cited symbol none of the `known` sets holds — the barrels' exports, the document's fence declarations, the source declarations, the exemptions. @public */
export function validateDocSymbols(
  file: string,
  citations: readonly DocSymbolCitation[],
  known: readonly ReadonlySet<string>[],
  reportOnly = false,
): Finding[] {
  const make = reportOnly ? createWarning : createFailure;
  return citations
    .filter(({ name }) => !known.some((names) => names.has(name)))
    .map(({ name, line }) =>
      make(`\`${name}\` reads as a callable, but nothing exports or declares it — name the real symbol, or exempt it in \`documentedNonExports\``, {
        file,
        line,
      }),
    );
}

function readUnreleased(root: string, changelog: string): { source: string; offset: number } | Finding {
  const path = resolve(root, changelog);
  if (!existsSync(path)) return createFailure("is named as `changelog` but does not exist", { file: changelog });
  const parsed = parseChangelog(readFileSync(path, "utf-8"));
  if (!parsed.ok) return createFailure("does not parse, so `[Unreleased]` cannot be read — `validate-changelog` names why", { file: changelog });
  return { source: parsed.data.unreleased.body.join("\n"), offset: parsed.data.unreleased.line + 1 };
}

function readReleasedExports(root: string, prefix: string): Set<string> | Finding {
  const tag = worktreeLatestTag(root, prefix);
  if (tag === undefined) return new Set();
  const manifest = worktreeSourceAt(root, "package.json", tag);
  if (manifest === undefined || manifest === null)
    return createFailure(`release tag \`${tag}\` holds no package.json to read its exports from`, { file: "package.json" });
  const exports = (JSON.parse(manifest) as { exports?: ExportsMap }).exports ?? {};
  const targets = Object.values(exports).flatMap((entry) => findBarrelTarget(entry)?.replace(/^\.\//, "") ?? []);
  const sources = worktreeSourcesAt(root, targets, tag);
  if (sources === undefined) return createFailure(`release tag \`${tag}\` could not be read`, { file: "package.json" });
  return new Set(collectExportOwners(exports, (target) => sources.get(target.replace(/^\.\//, "")) ?? undefined).keys());
}

/** Fails each verb-prefixed identifier a document cites in an inline code span that resolves to no barrel export, no fence of the same document, no source declaration and no exemption; a changelog citation may also name a released export. @public */
export function checkDocSymbols(config: DocSymbolsCheckOptions): CheckResult {
  const { root } = config;
  const files = resolveSources(root, config.docs, (name) => name.endsWith(".md"));
  if (files.length === 0) return createEmptyScanResult(`\`${config.docs.join("`, `")}\` matched no markdown`, "doc-symbols");
  const unresolved = unresolvedSourceEntries(root, config.docs, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const readDisk = (target: string): string | undefined => {
    const path = resolve(root, target);
    return existsSync(path) ? readFileSync(path, "utf-8") : undefined;
  };
  const exported = new Set(collectExportOwners(config.exports, readDisk).keys());
  const declared = new Set<string>();
  const sourceFiles = resolveSources(root, config.sources ?? [], (name) => /\.tsx?$/.test(name) && !isTestSource(name));
  for (const file of sourceFiles) for (const name of findSourceDeclarations(readFileSync(resolve(root, file), "utf-8"))) declared.add(name);
  const exempt = new Set(config.documentedNonExports?.keys() ?? []);
  const reportOnly = config.reportOnly === true;
  const findings: Finding[] = [...unresolvedSourceEntries(root, config.sources ?? [], "file or directory")];
  const usedExemptions = new Set<string>();
  let cited = 0;

  const judge = (file: string, source: string, extra: readonly ReadonlySet<string>[] = [], offset = 0): void => {
    const citations = findDocSymbolCitations(source).map(({ name, line }) => ({ name, line: line + offset }));
    cited += citations.length;
    const resolving = [exported, findFenceDeclarations(source), declared, ...extra];
    for (const { name } of citations) if (exempt.has(name) && !resolving.some((names) => names.has(name))) usedExemptions.add(name);
    findings.push(...validateDocSymbols(file, citations, [...resolving, exempt], reportOnly));
  };
  for (const file of files) judge(file, readFileSync(resolve(root, file), "utf-8"));
  if (config.changelog !== undefined) {
    const unreleased = readUnreleased(root, config.changelog);
    const released = config.releaseTagPrefix === undefined ? new Set<string>() : readReleasedExports(root, config.releaseTagPrefix);
    if ("level" in unreleased) findings.push(unreleased);
    else if ("level" in released) findings.push(released);
    else judge(config.changelog, unreleased.source, [released], unreleased.offset);
  }

  const make = reportOnly ? createWarning : createFailure;
  for (const name of exempt) {
    if (!usedExemptions.has(name))
      findings.push(make(`\`${name}\` is exempt in \`documentedNonExports\`, but no citation needs the exemption — delete the entry`));
  }

  const read = `${files.length + (config.changelog === undefined ? 0 : 1)} documents`;
  const summary = reportOnly
    ? `${cited} cited symbols across ${read}, ${findings.length} unresolved (report-only)`
    : `${cited} cited symbols across ${read} resolve to an export, a declaration or an exemption`;
  return createCheckResult(findings, summary);
}
