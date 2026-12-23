import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import type { EnvFileEntry } from "./types";

const ENV_FILE = /^\.env(?:\..+)?$/;

// dotenv's own assignment pattern, as wrangler's bundled copy reads `.dev.vars` and `.env` with it.
const DOTENV_LINE_GRAMMAR =
  /^\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/gm;

function readText(file: string): string | undefined {
  try {
    return statSync(file).isFile() ? readFileSync(file, "utf-8") : undefined;
  } catch {
    return undefined;
  }
}

/** Parses env-file text as dotenv does, keeping each assignment's line. @internal */
export function parseEnvFile(text: string): EnvFileEntry[] {
  const source = text.replace(/\r\n?/g, "\n");
  return [...source.matchAll(DOTENV_LINE_GRAMMAR)].flatMap((match) => {
    const key = match[1];
    if (key === undefined) return [];
    const raw = (match[2] ?? "").trim();
    const unquoted = raw.replace(/^(['"`])([\s\S]*)\1$/, "$2");
    const value = raw.startsWith('"') ? unquoted.replace(/\\n/g, "\n").replace(/\\r/g, "\r") : unquoted;
    const keyAt = match.index + match[0].indexOf(key);
    return [{ key, value, line: source.slice(0, keyAt).split("\n").length }];
  });
}

/** Every `.env` or `.env.<anything>` file directly in `root`, sorted, as absolute paths. @internal */
export function listEnvFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => ENV_FILE.test(name))
    .sort()
    .map((file) => resolve(root, file));
}

/** The parsed assignments of one env file, or none when it cannot be read. @internal */
export function readEnvFile(file: string): EnvFileEntry[] {
  const text = readText(file);
  return text === undefined ? [] : parseEnvFile(text);
}

/** The environment wrangler runs under from `root`: `.env`, `.env.local`, then `.env.<env>[.local]` for `--env`, each over the last, the shell over all. @internal */
export function mergeEnvironment(
  root: string,
  env: string | undefined,
  shell: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const files = [".env", ".env.local", ...(env === undefined ? [] : [`.env.${env}`, `.env.${env}.local`])];
  const fromFiles = Object.fromEntries(files.flatMap((file) => readEnvFile(resolve(root, file)).map((entry) => [entry.key, entry.value])));
  const stated = Object.fromEntries(Object.entries(shell).filter(([, value]) => value !== undefined));
  return { ...fromFiles, ...stated };
}
