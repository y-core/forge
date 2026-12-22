import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUN_REGISTRY_VAR = "FORGE_PLAYWRIGHT_REGISTRY";

/** A new directory under the system temp directory for a run's dev registry. @internal */
export function createRegistryDir(): string {
  return mkdtempSync(join(tmpdir(), "forge-registry-"));
}

/** The run's dev registry: the directory `env` names under `FORGE_PLAYWRIGHT_REGISTRY`, or one `make` creates, then names there and hands `onExit` the removal of. @internal */
export function claimRunRegistry(env: Record<string, string | undefined>, make: () => string, onExit: (remove: () => void) => void): string {
  const named = env[RUN_REGISTRY_VAR];
  if (named !== undefined && named !== "") return named;
  const dir = make();
  env[RUN_REGISTRY_VAR] = dir;
  onExit(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
