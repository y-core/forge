import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import type { PlatformD1 } from "./types";

/** Opens a database over `config` in a temporary folder of its own, removed when it is disposed, fails to open or outlives the process. @internal */
export async function openInHome(config: string, open: (configPath: string, persistPath: string) => Promise<PlatformD1>): Promise<PlatformD1> {
  // A directory per handle: two handles on one persisted file contend for its lock and fail SQLITE_BUSY.
  const home = mkdtempSync(join(tmpdir(), "forge-test-d1-"));
  const removeHome = (): void => {
    process.off("exit", removeHome);
    rmSync(home, { recursive: true, force: true });
  };
  // On an interrupt wrangler ends the process itself, so only an `exit` listener still runs.
  process.on("exit", removeHome);

  const configPath = join(home, "wrangler.jsonc");
  try {
    writeFileSync(configPath, config);
    const { binding, dispose } = await open(configPath, join(home, "state"));
    return { binding, dispose: () => dispose().finally(removeHome) };
  } catch (error) {
    removeHome();
    throw error;
  }
}
