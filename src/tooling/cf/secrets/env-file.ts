import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { parseEnvFile } from "../dev/env-file";
import { writeFileAtomic } from "../write-atomic";
import { localFolder } from "./local";

/** The key names a dotenv-format file assigns, in file order, as `parseEnvFile` reads them. @internal */
export function envFileKeys(content: string): string[] {
  return parseEnvFile(content).map((entry) => entry.key);
}

/** Writes `.forge/empty.env` beside a wrangler config, owner-only and emptied on every call, and returns its absolute path for `--env-file`. @internal */
export function emptyEnvFile(configDir: string): string {
  const dir = localFolder(configDir, [".forge"]);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "empty.env");
  writeFileAtomic(path, "", "owner-only");
  return path;
}
