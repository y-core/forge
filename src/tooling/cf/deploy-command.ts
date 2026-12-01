import { existsSync, readFileSync } from "node:fs";

import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { DeployCommandVerdict, DeployScope, ForgeDeployVerb, PackageScripts } from "./types";

/** What splits a shell command into the segments a deploy is judged by. @internal */
export const SHELL_SEPARATOR = /&&|\|\||[;|\n]/;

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
  const tokens = segment.trim().split(/\s+/);
  return tokens.some((token, at) => WRANGLER_BINARY.test(token) && namesUploadVerb(tokens.slice(at + 1)));
}

/** A flag that makes a wrangler upload verb build without uploading. @internal */
export const DRY_RUN = /--dry-run\b/;

/** A forge verb that judges a Worker before wrangler uploads it. @internal */
export const FORGE_DEPLOY = /\bforge\s+cf\s+(deploy|upload|preview)\b/;

const SCOPE_VERBS: Record<DeployScope, readonly ForgeDeployVerb[]> = { production: ["deploy"], preview: ["preview", "upload"] };

const PACKAGE_SCRIPT = /^(?:npm|pnpm|yarn|bun)\s+(?:run|run-script)\s+([^\s"'&|;]+)/;

interface Findings {
  scope: DeployScope;
  forge: boolean;
  wrongVerb?: { verb: ForgeDeployVerb; script?: string };
  wrangler?: { segment: string; script?: string };
  missing?: string;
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
  for (const raw of command.split(SHELL_SEPARATOR)) {
    const segment = raw.trim();
    if (segment === "") continue;

    if (isWranglerUpload(segment) && !DRY_RUN.test(segment)) {
      findings.wrangler ??= via === undefined ? { segment } : { segment, script: via };
      continue;
    }
    const verb = FORGE_DEPLOY.exec(segment)?.[1] as ForgeDeployVerb | undefined;
    if (verb !== undefined) {
      if (SCOPE_VERBS[findings.scope].includes(verb)) findings.forge = true;
      else findings.wrongVerb ??= via === undefined ? { verb } : { verb, script: via };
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
export function judgeDeployCommand(command: string, scripts: PackageScripts, scope: DeployScope): DeployCommandVerdict {
  const findings: Findings = { scope, forge: false };
  walk(command, scripts, undefined, findings, new Set());

  if (findings.wrangler) return { kind: "wrangler", ...findings.wrangler };
  if (findings.missing !== undefined) return { kind: "missing-script", script: findings.missing };
  if (findings.wrongVerb) return { kind: "wrong-verb", ...findings.wrongVerb };
  return findings.forge ? { kind: "forge" } : { kind: "no-forge" };
}
