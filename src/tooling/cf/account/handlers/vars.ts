import { createCfClient } from "../../api/client";
import { workerSettings } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { SyncResult } from "../../types";
import { createFailureRows } from "./rows";
import type { HandlerContext, ReconcileResult, ResourceHandler } from "./types";

type VarEntry = { name: string; value: string };

/** A var's binding and its remote name are the same string. */
const identities = (entries: VarEntry[]) => entries.map((e) => ({ binding: e.name, remoteName: e.name }));

/** Values go in a table cell, so a long one is shortened rather than wrapped. */
function abbreviate(value: string, max = 40): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function compareVars(entries: VarEntry[], remote: Map<string, string>): SyncResult[] {
  return entries.map((entry) => {
    const present = remote.has(entry.name);
    const remoteValue = remote.get(entry.name) ?? "";
    const drifted = present && remoteValue !== entry.value;

    const finding = drifted ? `${JSON.stringify(abbreviate(remoteValue))} → ${JSON.stringify(abbreviate(entry.value))}` : undefined;

    return {
      resourceType: "vars" as const,
      binding: entry.name,
      remoteName: entry.name,
      local: true,
      remote: present,
      action: drifted ? ("drift" as const) : present ? ("in-sync" as const) : ("deploy-pushes" as const),
      detail: finding ?? "",
    };
  });
}

function orphanRows(remote: Map<string, string>, declared: ReadonlySet<string>): SyncResult[] {
  return [...remote.keys()]
    .filter((name) => !declared.has(name))
    .map((name) => ({
      resourceType: "vars" as const,
      binding: name,
      remoteName: name,
      action: "remote-only" as const,
      local: false,
      remote: true,
      detail: "not declared in wrangler.jsonc — the next deploy removes it",
    }));
}

function rowsFor(entries: VarEntry[], remote: Map<string, string>): SyncResult[] {
  const declared = new Set(entries.map((e) => e.name));
  return [...compareVars(entries, remote), ...orphanRows(remote, declared)];
}

async function readWorkerVars(entries: VarEntry[], ctx: HandlerContext): Promise<ReconcileResult<VarEntry>> {
  const client = createCfClient(ctx.auth, ctx.fetch);
  const getResult = await client.get(workerSettings(ctx.auth.accountId, ctx.scriptName), CF_OPERATIONS.getWorkerSettings);

  if (!getResult.ok) {
    return { entries, results: createFailureRows("vars", identities(entries), getResult.error, ctx) };
  }

  const remote = new Map(getResult.data.bindings.filter((b) => b.type === "plain_text").map((b) => [b.name, b.text ?? ""]));
  return { entries, results: rowsFor(entries, remote) };
}

/** Creates the vars handler, comparing the config's top-level `vars` with the Worker's plain-text bindings. */
export function createVarsHandler(): ResourceHandler<VarEntry> {
  return {
    type: "vars",
    displayName: "Environment Variables",
    reportsEmpty: true,

    extract(config) {
      return Object.entries(config.vars ?? {}).map(([name, value]) => ({ name, value: String(value) }));
    },

    async reconcile(entries, ctx): Promise<ReconcileResult<VarEntry>> {
      return readWorkerVars(entries, ctx);
    },
  };
}
