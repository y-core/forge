import { existsSync, readFileSync } from "node:fs";

import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { FlagDef } from "../cli/types";
import { DEPLOY_VERB_FLAGS } from "./dev/deploy";
import type { DeployCommandVerdict, DeployScope, ForgeDeployRun, ForgeDeployVerb, PackageScripts } from "./types";

const WRANGLER_BINARY = /\bwrangler(?:@\S+)?$/;
const PREVIEW_WITHOUT_UPLOAD = /^(?:delete|secret|base-config)\b/;
const leadingWord = (token: string): string | undefined => /^\w+/.exec(token)?.[0];

const isFlag = (token: string | undefined): boolean => token?.startsWith("-") ?? false;

/** Whether the non-flag token at `at` reads as a wrangler upload verb, `preview delete`, `secret` and `base-config` aside. */
function readsAsUpload(rest: readonly string[], at: number): boolean {
  const word = leadingWord(rest[at] ?? "");
  if (word === "deploy") return true;
  if (word === "preview") return !PREVIEW_WITHOUT_UPLOAD.test(rest[at + 1] ?? "");
  return word === "versions" && rest.slice(at + 1).some((token) => !isFlag(token) && leadingWord(token) === "upload");
}

/** Whether wrangler's verb uploads, a token that may be a flag's value counted when it reads as one and skipped when not. */
function namesUploadVerb(rest: readonly string[]): boolean {
  for (const [at, token] of rest.entries()) {
    if (isFlag(token)) continue;
    if (readsAsUpload(rest, at)) return true;
    const previous = rest[at - 1];
    const mayBeFlagValue = isFlag(previous) && !previous?.includes("=");
    if (!mayBeFlagValue) return false;
  }
  return false;
}

/** Whether a segment runs a wrangler upload verb, flags anywhere; fails closed, so a flag value reading as an upload counts. @internal */
export function isWranglerUpload(segment: string): boolean {
  return commandWords(segment).some((words) => words.some((word, at) => WRANGLER_BINARY.test(word) && namesUploadVerb(words.slice(at + 1))));
}

/** A flag that makes a wrangler upload verb build without uploading. @internal */
export const DRY_RUN = /--dry-run\b/;

const FORGE_BINARY = /\bforge$/;

const isForgeDeployVerb = (word: string | undefined): word is ForgeDeployVerb => word !== undefined && Object.hasOwn(DEPLOY_VERB_FLAGS, word);

/** Where a forge deploy verb, `verb` when given, sits in a command's words as `forge cf <verb>`, or -1. */
function forgeVerbAt(words: readonly string[], verb?: ForgeDeployVerb): number {
  const at = words.findIndex(
    (word, i) =>
      FORGE_BINARY.test(word) && words[i + 1] === "cf" && isForgeDeployVerb(words[i + 2]) && (verb === undefined || words[i + 2] === verb),
  );
  return at === -1 ? -1 : at + 2;
}

/** The first forge deploy verb a segment runs, with the words of its command and the arguments the shell hands it. @internal */
export function findForgeDeploy(segment: string): ForgeDeployRun | undefined {
  for (const command of commandWords(segment)) {
    const at = forgeVerbAt(command);
    const verb = command[at];
    if (isForgeDeployVerb(verb)) return { verb, command, arguments: command.slice(at + 1) };
  }
  return undefined;
}

const SCOPE_VERBS: Record<DeployScope, readonly ForgeDeployVerb[]> = { production: ["deploy", "apply"], preview: ["preview", "upload"] };

const deploysAsRun = (run: ForgeDeployRun): boolean => run.verb !== "apply" || run.arguments.includes("--commit");

const PACKAGE_SCRIPT = /^(?:npm|pnpm|yarn|bun)\s+(?:run|run-script)\s+([^\s"'&|;]+)/;

interface Findings {
  scope: DeployScope;
  forge: boolean;
  wrongVerb?: { verb: ForgeDeployVerb; script?: string };
  wrongArguments?: { verb: ForgeDeployVerb; arguments: string[]; script?: string };
  wrangler?: { segment: string; script?: string };
  missing?: string;
}

/** The flags a forge deploy verb takes, as `--name`, in its table's order. @internal */
export function listForgeVerbFlags(verb: ForgeDeployVerb): string[] {
  return Object.keys(DEPLOY_VERB_FLAGS[verb]).map((name) => `--${name}`);
}

const EXPRESSION_OPEN = "${{";
const EXPRESSION_CLOSE = "}}";

/** Where the GitHub expression opening at `at` ends, past its `}}`, or the end of `text` when it never closes. */
function expressionEnd(text: string, at: number): number {
  const close = text.indexOf(EXPRESSION_CLOSE, at + EXPRESSION_OPEN.length);
  return close === -1 ? text.length : close + EXPRESSION_CLOSE.length;
}

/** The quoted value opening at `at`, quotes removed, a GitHub expression inside it kept whole; an unclosed quote runs to the end. */
function readQuoted(text: string, at: number): { value: string; end: number; closed: boolean } {
  const quote = text[at];
  let value = "";
  let i = at + 1;
  while (i < text.length) {
    const char = text[i] ?? "";
    if (char === quote) return { value, end: i + 1, closed: true };
    if (text.startsWith(EXPRESSION_OPEN, i)) {
      const end = expressionEnd(text, i);
      value += text.slice(i, end);
      i = end;
    } else if (quote === '"' && char === "\\" && i + 1 < text.length) {
      value += text[i + 1];
      i += 2;
    } else {
      value += char;
      i++;
    }
  }
  return { value, end: i, closed: false };
}

const SEPARATOR = /^(?:&&|\|\||[;|\n])/;

/** Whether the `&` at `at` runs what precedes it in the background, rather than opening `&&` or `&>` or closing `>&`. */
function isBackground(command: string, at: number): boolean {
  return command[at] === "&" && !/[&>]/.test(command[at + 1] ?? "") && !/[<>]/.test(command[at - 1] ?? "");
}

/** The segments a deploy is judged by: `command` split at `&&`, `||`, `;`, `|`, `&` and newlines outside quotes and expressions, comments dropped. @internal */
export function shellSegments(command: string): string[] {
  const segments: string[] = [];
  let segment = "";
  let i = 0;
  while (i < command.length) {
    const char = command[i] ?? "";
    const separator = SEPARATOR.exec(command.slice(i, i + 2))?.[0] ?? (isBackground(command, i) ? "&" : undefined);
    let end = i + 1;
    if (separator !== undefined) {
      segments.push(segment);
      segment = "";
      i += separator.length;
      continue;
    }
    if (char === "#" && /^$|[\s;&|]$/.test(segment.slice(-1))) {
      const newline = command.indexOf("\n", i);
      i = newline === -1 ? command.length : newline;
      continue;
    }
    if (command.startsWith(EXPRESSION_OPEN, i)) end = expressionEnd(command, i);
    else if (char === '"' || char === "'") end = readQuoted(command, i).end;
    else if (char === "\\") end = Math.min(i + 2, command.length);
    segment += command.slice(i, end);
    i = end;
  }
  segments.push(segment);
  return segments;
}

/** A redirection that duplicates or closes a descriptor, so takes no target word. */
const DUPLICATION = /^[<>]&(?:\d+|-)(?![^\s<>&;|])/;
/** A redirection whose target is the word glued to it or the next one. */
const REDIRECTION = /^(?:&>>?|[<>]&|>>|>\||<<<|<<-?|<>|>|<)/;

/** The word starting at `at`, quotes removed and a `${{ … }}` expression kept whole; it ends at whitespace, a redirection or `&`. */
function readWord(text: string, at: number): { word: string; end: number; quoted: boolean } {
  let word = "";
  let quoted = false;
  let i = at;
  while (i < text.length) {
    const char = text[i] ?? "";
    if (/[\s<>&]/.test(char)) break;
    if (text.startsWith(EXPRESSION_OPEN, i)) {
      const end = expressionEnd(text, i);
      word += text.slice(i, end);
      i = end;
    } else if (char === '"' || char === "'") {
      const read = readQuoted(text, i);
      word += read.value;
      quoted ||= read.closed;
      i = read.end;
    } else if (char === "\\" && i + 1 < text.length) {
      word += text[i + 1];
      i += 2;
    } else {
      word += char;
      i++;
    }
  }
  return { word, end: i, quoted };
}

/** Where the redirection at `at` ends, past its target word; `at` itself when none opens there. */
function redirectionEnd(text: string, at: number): number {
  const duplication = DUPLICATION.exec(text.slice(at))?.[0];
  if (duplication !== undefined) return at + duplication.length;
  const operator = REDIRECTION.exec(text.slice(at))?.[0];
  if (operator === undefined) return at;
  let i = at + operator.length;
  while (/[^\S\n]/.test(text[i] ?? "")) i++;
  return readWord(text, i).end;
}

/** The words the shell hands a command from `text`, each redirection and its target skipped, up to a `&` or a comment. */
function shellWords(text: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text[i] ?? "";
    const pastRedirection = redirectionEnd(text, i);
    if (/\s/.test(char)) i++;
    else if (pastRedirection > i) i = pastRedirection;
    else if (char === "&" || char === "#") break;
    else {
      const read = readWord(text, i);
      i = read.end;
      const descriptor = !read.quoted && /^\d+$/.test(read.word) && redirectionEnd(text, i) > i;
      if (!descriptor && (read.quoted || read.word !== "")) words.push(read.word);
    }
  }
  return words;
}

/** The commands a segment runs, as words: its own, and those of the command string a `-c` hands a shell. */
function commandWords(segment: string): string[][] {
  const words = shellWords(segment);
  const nested = words.flatMap((word, at) => (words[at - 1] === "-c" ? shellSegments(word).flatMap(commandWords) : []));
  return [words, ...nested];
}

/** The arguments the shell hands the forge deploy verb in `segment` that it refuses: an unknown flag, a missing value, a positional, `--` on. @internal */
export function refusedForgeArguments(segment: string, verb: ForgeDeployVerb): string[] {
  const command = commandWords(segment).find((words) => forgeVerbAt(words, verb) !== -1);
  if (command === undefined) return [];
  const tokens = command.slice(forgeVerbAt(command, verb) + 1);
  const flags: Readonly<Record<string, FlagDef | undefined>> = DEPLOY_VERB_FLAGS[verb];
  const refused: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (token === "--") {
      if (i < tokens.length - 1) refused.push(...tokens.slice(i));
      break;
    }
    if (!token.startsWith("--")) {
      refused.push(token);
      continue;
    }
    const def = flags[token.slice(2).split("=")[0] ?? ""];
    if (def === undefined) refused.push(token);
    else if (def.type === "string" && !token.includes("=")) {
      const next = tokens[i + 1];
      if (next === undefined || next.startsWith("-")) refused.push(token);
      else i++;
    }
  }
  return refused;
}

/** Reads the scripts of a package.json, empty when the file is absent. @public */
export function readPackageScripts(path: string): Result<PackageScripts, string> {
  if (!existsSync(path)) return ok({});

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return err(`${path} is not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null) return err(`${path} is not valid JSON`);

  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (scripts === undefined) return ok({});
  const isPlainObject = typeof scripts === "object" && scripts !== null && !Array.isArray(scripts);
  if (!isPlainObject || Object.values(scripts).some((body) => typeof body !== "string")) {
    return err(`${path} "scripts" is not an object of strings`);
  }
  return ok({ ...(scripts as Record<string, string>) });
}

function walk(command: string, scripts: PackageScripts, via: string | undefined, findings: Findings, visited: Set<string>): void {
  for (const raw of shellSegments(command)) {
    const segment = raw.trim();
    if (segment === "") continue;

    if (isWranglerUpload(segment) && !DRY_RUN.test(segment)) {
      findings.wrangler ??= via === undefined ? { segment } : { segment, script: via };
      continue;
    }
    const run = findForgeDeploy(segment);
    if (run !== undefined) {
      const { verb } = run;
      if (SCOPE_VERBS[findings.scope].includes(verb)) {
        const refused = refusedForgeArguments(segment, verb);
        if (refused.length > 0)
          findings.wrongArguments ??= via === undefined ? { verb, arguments: refused } : { verb, arguments: refused, script: via };
        else if (deploysAsRun(run)) findings.forge = true;
      } else findings.wrongVerb ??= via === undefined ? { verb } : { verb, script: via };
      continue;
    }
    const name = PACKAGE_SCRIPT.exec(segment)?.[1];
    if (name === undefined || visited.has(name)) continue;
    visited.add(name);
    if (!Object.hasOwn(scripts, name)) {
      findings.missing ??= name;
      continue;
    }
    for (const hook of [`pre${name}`, name, `post${name}`]) {
      const body = scripts[hook];
      if (body === undefined) continue;
      visited.add(hook);
      walk(body, scripts, hook, findings, visited);
    }
  }
}

/** Judges whether a deploy command runs only its scope's forge verbs and never wrangler's upload verbs. @public */
export function assessDeployCommand(command: string, scripts: PackageScripts, scope: DeployScope): DeployCommandVerdict {
  const findings: Findings = { scope, forge: false };
  walk(command, scripts, undefined, findings, new Set());

  if (findings.wrangler) return { kind: "wrangler", ...findings.wrangler };
  if (findings.missing !== undefined) return { kind: "missing-script", script: findings.missing };
  if (findings.wrongVerb) return { kind: "wrong-verb", ...findings.wrongVerb };
  if (findings.wrongArguments) return { kind: "wrong-arguments", ...findings.wrongArguments };
  return findings.forge ? { kind: "forge" } : { kind: "no-forge" };
}
