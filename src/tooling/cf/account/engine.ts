import process from "node:process";

import { syncKinds } from "../kinds/kinds";
import { refusePagesConfig } from "../target";
import type { ResolvedPrefix, ResourceType, SyncOptions, SyncOutput, WranglerConfig } from "../types";
import { deriveProjectPrefix, sanitizeName } from "./handlers/naming";
import { createWorkerScriptListing } from "./handlers/scripts";
import type { HandlerContext, OrphanContext } from "./handlers/types";
import type { ResourceHandler } from "./handlers/types";

function resolvePrefix(config: SyncOptions, scriptName: string): ResolvedPrefix {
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

function createOrphanContext(syncOptions: SyncOptions): OrphanContext {
  return {
    prune: syncOptions.pruneResources ?? [],
    pruneData: syncOptions.pruneData ?? false,
    sandboxed: (syncOptions.processEnv ?? process.env).IS_SANDBOX === "1",
  };
}

function configChanged(original: WranglerConfig, updated: WranglerConfig): boolean {
  return JSON.stringify(original) !== JSON.stringify(updated);
}

/** Runs each selected resource handler over a wrangler config, collecting its rows and notes and the config they rewrite. @internal */
export async function syncBindings(
  config: WranglerConfig,
  syncOptions: SyncOptions,
  handlers: readonly ResourceHandler[],
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<SyncOutput> {
  const scriptName = syncOptions.scriptName ?? config.name;
  const prefix = resolvePrefix(syncOptions, scriptName);
  const dryRun = syncOptions.dryRun ?? false;
  refusePagesConfig(config, scriptName);

  const resourceFilter = syncOptions.resources;
  const activeHandlers = resourceFilter ? handlers.filter((h) => resourceFilter.includes(h.type as ResourceType)) : handlers;

  let updatedConfig = { ...config };
  const allResults: SyncOutput["results"] = [];
  const allNotes: SyncOutput["notes"] = [];

  const ctx: HandlerContext = {
    auth: syncOptions.auth,
    scriptName,
    prefix,
    projectPrefix: deriveProjectPrefix(scriptName),
    dryRun,
    fetch: fetchFn,
    adopt: syncOptions.adopt ?? false,
    orphans: createOrphanContext(syncOptions),
    workerScripts: createWorkerScriptListing(syncOptions.auth, fetchFn),
  };

  for (const handler of activeHandlers) {
    const entries = handler.extract(updatedConfig);
    if (entries.length > 0 || handler.reportsEmpty) {
      const { entries: reconciled, results, notes } = await (handler as ResourceHandler<unknown>).reconcile(entries, ctx);
      allResults.push(...results);
      for (const message of notes ?? []) allNotes.push({ resourceType: handler.type as ResourceType, message });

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
  const merge = syncKinds.find((kind) => kind.key === type)?.sync.merge;
  return merge === undefined ? config : merge(config, entries);
}
