import { existsSync, readFileSync } from "node:fs";

import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { FlagDef } from "../cli/types";
import { DEPLOY_VERB_FLAGS } from "./dev/deploy";
import type { DeployCommandVerdict, DeployScope, ForgeDeployRun, ForgeDeployVerb, PackageScripts } from "./types";

const WRANGLER_BINARY = /\bwrangler(?:@\S+|\.[cm]?js)?$|\bwrangler-dist\/cli\.[cm]?js$/;
const PREVIEW_WITHOUT_UPLOAD = /^(?:delete|secret|base-config)\b/;
const leadingWord = (token: string): string | undefined => /^\w+/.exec(token)?.[0];

const isFlag = (token: string | undefined): boolean => token?.startsWith("-") ?? false;

function readsAsUpload(rest: readonly string[], at: number): boolean {
  const word = leadingWord(rest[at] ?? "");
  if (word === "deploy") return true;
  if (word === "preview") return !PREVIEW_WITHOUT_UPLOAD.test(rest[at + 1] ?? "");
  return word === "versions" && rest.slice(at + 1).some((token) => !isFlag(token) && leadingWord(token) === "upload");
}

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

const FORGE_BINARY = /\bforge$/;

function readsDryRun(words: readonly string[]): boolean {
  // As wrangler's parser reads a boolean: the last setting wins, and `--dry-run` takes a following `true` or `false`.
  let dryRun = false;
  for (const [at, word] of words.entries()) {
    if (word === "--dry-run") dryRun = words[at + 1] !== "false";
    else if (word === "--dry-run=true") dryRun = true;
    else if (word === "--dry-run=false" || word === "--no-dry-run") dryRun = false;
  }
  return dryRun;
}

/** Whether a segment runs a wrangler upload verb, flags anywhere, in a command that does not itself set `--dry-run`, judging a nested shell's commands one by one. @internal */
export function runsWranglerUpload(segment: string): boolean {
  // Fails closed: a flag value that reads as an upload verb counts as one.
  return commandWords(segment).some(
    (words) => !readsDryRun(words) && words.some((word, at) => WRANGLER_BINARY.test(word) && namesUploadVerb(words.slice(at + 1))),
  );
}

const runsWranglerOrForge = (words: readonly string[]): boolean => words.some((word) => WRANGLER_BINARY.test(word) || FORGE_BINARY.test(word));

/** Whether a command runs wrangler or forge with `--dry-run` set, read from the words the shell hands it, so `--dry-run=false` and a value quoting the flag do not. @internal */
export function setsDryRun(command: string): boolean {
  return shellSegments(command).some((segment) => commandWords(segment).some((words) => runsWranglerOrForge(words) && readsDryRun(words)));
}

const isForgeDeployVerb = (word: string | undefined): word is ForgeDeployVerb => word !== undefined && Object.hasOwn(DEPLOY_VERB_FLAGS, word);

function forgeVerbAt(words: readonly string[], verb?: ForgeDeployVerb): number {
  const at = words.findIndex(
    (word, i) =>
      FORGE_BINARY.test(word) && words[i + 1] === "cf" && isForgeDeployVerb(words[i + 2]) && (verb === undefined || words[i + 2] === verb),
  );
  return at === -1 ? -1 : at + 2;
}

function readForgeDeploy(command: readonly string[]): ForgeDeployRun | undefined {
  const at = forgeVerbAt(command);
  const verb = command[at];
  return isForgeDeployVerb(verb) ? { verb, command, arguments: command.slice(at + 1) } : undefined;
}

/** The first forge deploy verb a segment runs, with the words of its command and the arguments the shell hands it. @internal */
export function findForgeDeploy(segment: string): ForgeDeployRun | undefined {
  for (const command of commandWords(segment)) {
    const run = readForgeDeploy(command);
    if (run !== undefined) return run;
  }
  return undefined;
}

const SCOPE_VERBS: Record<DeployScope, readonly ForgeDeployVerb[]> = { production: ["deploy", "apply"], preview: ["preview", "upload"] };

function judgesOnly(run: ForgeDeployRun): boolean {
  // `--check=false` reads as judging only too: the verdict fails closed rather than parse a boolean.
  return run.arguments.some((token) => token === "--check" || token.startsWith("--check="));
}

const deploysAsRun = (run: ForgeDeployRun): boolean => (run.verb === "apply" ? run.arguments.includes("--commit") : !judgesOnly(run));

const PACKAGE_RUNNER = /(?:^|\/)(npm|pnpm|yarn|bun)$/;
const isRunVerb = (word: string | undefined): boolean => word === "run" || word === "run-script";

function operandsFrom(words: readonly string[], at: number): number[] {
  // A word after a flag may be that flag's value, so each such word is an operand too, up to the first that cannot be one.
  const operands: number[] = [];
  for (let i = at; i < words.length; i++) {
    if (isFlag(words[i])) continue;
    operands.push(i);
    const previous = i > at ? words[i - 1] : undefined;
    if (!isFlag(previous) || previous?.includes("=")) break;
  }
  return operands;
}

function scriptNameAt(words: readonly string[], at: number, scripts: PackageScripts): string | undefined {
  const runner = PACKAGE_RUNNER.exec(words[at] ?? "")?.[1];
  if (runner === undefined) return undefined;
  const operands = operandsFrom(words, at + 1);
  const run = operands.find((i) => isRunVerb(words[i]));
  // `npm <name>` runs no script of that name. The other runners run one only where package.json declares it.
  if (run === undefined && runner === "npm") return undefined;
  const names = (run === undefined ? operands : operandsFrom(words, run + 1)).map((i) => words[i] ?? "");
  return names.find((name) => Object.hasOwn(scripts, name)) ?? (run === undefined ? undefined : names.at(-1));
}

function packageScriptName(words: readonly string[], scripts: PackageScripts): string | undefined {
  for (const at of words.keys()) {
    const name = scriptNameAt(words, at, scripts);
    if (name !== undefined) return name;
  }
  return undefined;
}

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

function expressionEnd(text: string, at: number): number {
  const close = text.indexOf(EXPRESSION_CLOSE, at + EXPRESSION_OPEN.length);
  return close === -1 ? text.length : close + EXPRESSION_CLOSE.length;
}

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

const SEPARATOR = /^(?:&&|\|\||[;|\n()`])/;

function isBackground(command: string, at: number): boolean {
  return command[at] === "&" && !/[&>]/.test(command[at + 1] ?? "") && !/[<>]/.test(command[at - 1] ?? "");
}

/** The segments a deploy is judged by: `command` split at `&&`, `||`, `;`, `|`, `&`, parentheses, backticks and newlines outside quotes and expressions, comments dropped. @internal */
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

const DUPLICATION = /^[<>]&(?:\d+|-)(?![^\s<>&;|])/;
const REDIRECTION = /^(?:&>>?|[<>]&|>>|>\||<<<|<<-?|<>|>|<)/;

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

function redirectionEnd(text: string, at: number): number {
  const duplication = DUPLICATION.exec(text.slice(at))?.[0];
  if (duplication !== undefined) return at + duplication.length;
  const operator = REDIRECTION.exec(text.slice(at))?.[0];
  if (operator === undefined) return at;
  let i = at + operator.length;
  while (/[^\S\n]/.test(text[i] ?? "")) i++;
  return readWord(text, i).end;
}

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

const SHELL_BINARY = /\b(?:ba|da|k|z)?sh$/;
const SHORT_OPTIONS_WITH_C = /^-[A-Za-z]*c[A-Za-z]*$/;

function takesCommandString(words: readonly string[], at: number): boolean {
  const option = words[at - 1];
  if (option === "-c") return true;
  return option !== undefined && SHORT_OPTIONS_WITH_C.test(option) && words.slice(0, at - 1).some((word) => SHELL_BINARY.test(word));
}

function commandWords(segment: string): string[][] {
  const words = shellWords(segment);
  const nested = words.flatMap((word, at) => (takesCommandString(words, at) ? shellSegments(word).flatMap(commandWords) : []));
  return [words, ...nested];
}

/** The arguments the shell hands the forge deploy verb in `segment` that it refuses: an unknown flag, a missing value, a positional, `--` on. @internal */
export function refusedForgeArguments(segment: string, verb: ForgeDeployVerb): string[] {
  const command = commandWords(segment).find((words) => forgeVerbAt(words, verb) !== -1);
  return command === undefined ? [] : refusedArguments(command.slice(forgeVerbAt(command, verb) + 1), verb);
}

function refusedArguments(tokens: readonly string[], verb: ForgeDeployVerb): string[] {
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

/** Reads the scripts of a package.json, empty when the file is absent. @internal */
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

function judgeForgeRun(run: ForgeDeployRun, via: string | undefined, findings: Findings): void {
  const { verb } = run;
  const from = via === undefined ? {} : { script: via };
  if (!SCOPE_VERBS[findings.scope].includes(verb)) {
    findings.wrongVerb ??= { verb, ...from };
    return;
  }
  const refused = refusedArguments(run.arguments, verb);
  if (refused.length > 0) findings.wrongArguments ??= { verb, arguments: refused, ...from };
  else if (deploysAsRun(run)) findings.forge = true;
}

function followScript(name: string, scripts: PackageScripts, findings: Findings, visited: Set<string>): void {
  if (visited.has(name)) return;
  visited.add(name);
  if (!Object.hasOwn(scripts, name)) {
    findings.missing ??= name;
    return;
  }
  for (const hook of [`pre${name}`, name, `post${name}`]) {
    const body = scripts[hook];
    if (body === undefined) continue;
    visited.add(hook);
    walk(body, scripts, hook, findings, visited);
  }
}

function walk(command: string, scripts: PackageScripts, via: string | undefined, findings: Findings, visited: Set<string>): void {
  for (const raw of shellSegments(command)) {
    const segment = raw.trim();
    if (segment === "") continue;

    if (runsWranglerUpload(segment)) {
      findings.wrangler ??= via === undefined ? { segment } : { segment, script: via };
      continue;
    }
    for (const words of commandWords(segment)) {
      const run = readForgeDeploy(words);
      if (run !== undefined) {
        judgeForgeRun(run, via, findings);
        continue;
      }
      const name = packageScriptName(words, scripts);
      if (name !== undefined) followScript(name, scripts, findings, visited);
    }
  }
}

/** Judges whether a deploy command runs only its scope's forge verbs and never wrangler's upload verbs. @internal */
export function assessDeployCommand(command: string, scripts: PackageScripts, scope: DeployScope): DeployCommandVerdict {
  const findings: Findings = { scope, forge: false };
  walk(command, scripts, undefined, findings, new Set());

  if (findings.wrangler) return { kind: "wrangler", ...findings.wrangler };
  if (findings.missing !== undefined) return { kind: "missing-script", script: findings.missing };
  if (findings.wrongVerb) return { kind: "wrong-verb", ...findings.wrongVerb };
  if (findings.wrongArguments) return { kind: "wrong-arguments", ...findings.wrongArguments };
  return findings.forge ? { kind: "forge" } : { kind: "no-forge" };
}
