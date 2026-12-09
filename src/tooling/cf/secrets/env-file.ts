import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "../write-atomic";
import { localFolder } from "./local";

// dotenv's own assignment pattern, as wrangler's bundled copy reads `.dev.vars` and `.env` with it.
const DOTENV_LINE =
  /(?:^|^)\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?(?:$|$)/gm;

/** The key names a dotenv-format file assigns, in file order, matched as dotenv matches them. @internal */
export function envFileKeys(content: string): string[] {
  return [...content.replace(/\r\n?/g, "\n").matchAll(DOTENV_LINE)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

/** Writes `.forge/empty.env` beside a wrangler config, owner-only and emptied on every call, and returns its absolute path for `--env-file`. @internal */
export function emptyEnvFile(configDir: string): string {
  const dir = localFolder(configDir, [".forge"]);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "empty.env");
  writeFileAtomic(path, "", "owner-only");
  return path;
}
