import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { ConfigModuleRequest, LoadedConfigModule } from "./types";

/** The export a `define*` helper's config module holds its value as: `defineStepsConfig` → `stepsConfig`. @internal */
export function configExportName(helperName: string): string {
  return `${helperName.charAt(6).toLowerCase()}${helperName.slice(7)}`;
}

/** Imports a config module and returns the value it exports as `exportName`, or `undefined` when a non-explicit path is absent. */
export async function loadConfigModule<T>(request: ConfigModuleRequest): Promise<LoadedConfigModule<T> | undefined> {
  const { root, path, explicit, what, exportName, option = "--config" } = request;
  const resolved = resolve(root, path);

  if (!existsSync(resolved)) {
    if (explicit) throw new Error(`No ${what} at \`${path}\` — ${option} names a module that does not exist.`);
    return undefined;
  }

  // Bun caches an imported module for the life of the process, so without this a config edited after its first load is read stale.
  delete createRequire(import.meta.url).cache[resolved];
  const module = (await import(pathToFileURL(resolved).href)) as Record<string, unknown>;
  const value = module[exportName];
  if (value === undefined) {
    throw new Error(`\`${path}\` has no \`${exportName}\` export — a ${what} module must export the value it holds as \`${exportName}\`.`);
  }
  return { value: value as T };
}
