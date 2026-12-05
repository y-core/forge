import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// dotenv's own assignment pattern, as wrangler's bundled copy reads `.dev.vars` and `.env` with it.
const DOTENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

/** The key names a dotenv-format file assigns, in file order, matched as dotenv matches them and read without keeping a value. @internal */
export function envFileKeys(content: string): string[] {
  return [...content.replace(/\r\n?/g, "\n").matchAll(DOTENV_LINE)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

/** Writes `.forge/empty.env` beside a wrangler config, owner-only and emptied on every call, and returns its absolute path for `--env-file`. @internal */
export function emptyEnvFile(configDir: string): string {
  const dir = join(resolve(configDir), ".forge");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "empty.env");
  writeFileSync(path, "", { encoding: "utf-8", mode: 0o600 });
  return path;
}
