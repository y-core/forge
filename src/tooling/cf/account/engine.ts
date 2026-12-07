import process from "node:process";

import { SYNC_KINDS } from "../kinds/kinds";
import { refusePagesConfig } from "../target";
import type { ResolvedPrefix, ResourceType, SyncConfig, SyncOutput, WranglerConfig } from "../types";
import { deriveProjectPrefix, sanitizeName } from "./handlers/naming";
import { defaultHandlers } from "./handlers/registry";
import { createWorkerScriptListing } from "./handlers/scripts";
import type { HandlerContext, OrphanContext } from "./handlers/types";
import type { ResourceHandler } from "./handlers/types";

function resolvePrefix(config: SyncConfig, scriptName: string): ResolvedPrefix {
  const strategy = config.prefix ?? { kind: "project-name" };
  switch (strategy.kind) {
    case "none":
      return "";
    case "custom":
      return sanitizeName(strategy.prefix);
    case "project-name":
      return deriveProjectPrefix(scriptName);
  }
}

function createOrphanContext(syncConfig: SyncConfig): OrphanContext {
  return {
    prune: syncConfig.pruneResources ?? [],
    pruneData: syncConfig.pruneData ?? false,
    sandboxed: (syncConfig.processEnv ?? process.env).IS_SANDBOX === "1",
  };
}

// Deep equality check for primitive-valued configs (sufficient for wrangler config arrays)
function configChanged(original: WranglerConfig, updated: WranglerConfig): boolean {
  return JSON.stringify(original) !== JSON.stringify(updated);
}

export async function syncBindings(
  config: WranglerConfig,
  syncConfig: SyncConfig,
  handlers: ResourceHandler[] = defaultHandlers,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<SyncOutput> {
  const scriptName = syncConfig.scriptName ?? config.name;
  const prefix = resolvePrefix(syncConfig, scriptName);
  const dryRun = syncConfig.dryRun ?? false;
  refusePagesConfig(config, scriptName);

  const resourceFilter = syncConfig.resources;
  const activeHandlers = resourceFilter ? handlers.filter((h) => resourceFilter.includes(h.type as ResourceType)) : handlers;

  let updatedConfig = { ...config };
  const allResults: SyncOutput["results"] = [];
  const allNotes: SyncOutput["notes"] = [];

  const ctx: HandlerContext = {
    auth: syncConfig.auth,
    scriptName,
    prefix,
    projectPrefix: deriveProjectPrefix(scriptName),
    dryRun,
    fetch: fetchFn,
    adopt: syncConfig.adopt ?? false,
    orphans: createOrphanContext(syncConfig),
    workerScripts: createWorkerScriptListing(syncConfig.auth, fetchFn),
  };

  for (const handler of activeHandlers) {
    const entries = handler.extract(updatedConfig);
    // A handler that opts into `reportsEmpty` still runs on an empty extract, so it
    // can say "looked, found nothing" rather than vanishing from the output.
    if (entries.length > 0 || handler.reportsEmpty) {
      const { entries: reconciled, results, notes } = await (handler as ResourceHandler<unknown>).reconcile(entries, ctx);
      allResults.push(...results);
      for (const message of notes ?? []) allNotes.push({ resourceType: handler.type as ResourceType, message });

      // Merge reconciled entries back — only update the specific binding array
      updatedConfig = mergeEntries(updatedConfig, handler.type as ResourceType, reconciled);
    }
    if (handler.reconcileConfig !== undefined) {
      const pass = await handler.reconcileConfig(updatedConfig, ctx);
      allResults.push(...pass.results);
      for (const message of pass.notes ?? []) allNotes.push({ resourceType: handler.type as ResourceType, message });
      updatedConfig = pass.config;
    }
  }

  return { results: allResults, notes: allNotes, updatedConfig, configChanged: configChanged(config, updatedConfig), scriptName, prefix };
}

function mergeEntries(config: WranglerConfig, type: ResourceType, entries: unknown[]): WranglerConfig {
  const merge = SYNC_KINDS.find((kind) => kind.key === type)?.sync.merge;
  return merge === undefined ? config : merge(config, entries);
}
