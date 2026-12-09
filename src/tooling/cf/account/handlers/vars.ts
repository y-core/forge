import { createCfClient } from "../../api/client";
import { workerSettings } from "../../api/endpoints";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfWorkerBinding } from "../../api/types";
import type { SyncResult } from "../../types";
import { createFailureRows } from "./rows";
import type { HandlerContext, ReconcileResult, ResourceHandler } from "./types";

type VarEntry = { name: string; value: unknown };

const identities = (entries: VarEntry[]) => entries.map((e) => ({ binding: e.name, remoteName: e.name }));

function abbreviate(value: string, max = 40): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`);
  return `{${fields.join(",")}}`;
}

function shown(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(abbreviate(value)) : abbreviate(canonical(value));
}

function compareVars(entries: VarEntry[], remote: Map<string, unknown>): SyncResult[] {
  return entries.map((entry) => {
    const present = remote.has(entry.name);
    const remoteValue = remote.get(entry.name);
    const drifted = present && canonical(remoteValue) !== canonical(entry.value);

    return {
      resourceType: "vars" as const,
      binding: entry.name,
      remoteName: entry.name,
      local: true,
      remote: present,
      action: drifted ? ("drift" as const) : present ? ("in-sync" as const) : ("deploy-pushes" as const),
      detail: drifted ? `${shown(remoteValue)} → ${shown(entry.value)}` : "",
    };
  });
}

function remoteVars(bindings: readonly CfWorkerBinding[]): Map<string, unknown> {
  const vars = bindings.flatMap((b): [string, unknown][] => {
    if (b.type === "plain_text") return [[b.name, b.text ?? ""]];
    if (b.type === "json") return [[b.name, b.json]];
    return [];
  });
  return new Map(vars);
}

function orphanRows(remote: Map<string, unknown>, declared: ReadonlySet<string>): SyncResult[] {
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

function rowsFor(entries: VarEntry[], remote: Map<string, unknown>): SyncResult[] {
  const declared = new Set(entries.map((e) => e.name));
  return [...compareVars(entries, remote), ...orphanRows(remote, declared)];
}

async function readWorkerVars(entries: VarEntry[], ctx: HandlerContext): Promise<ReconcileResult<VarEntry>> {
  const client = createCfClient(ctx.auth, ctx.fetch);
  const getResult = await client.get(workerSettings(ctx.auth.accountId, ctx.scriptName), CF_OPERATIONS.getWorkerSettings);

  if (!getResult.ok) {
    return { entries, results: createFailureRows("vars", identities(entries), getResult.error, ctx) };
  }

  return { entries, results: rowsFor(entries, remoteVars(getResult.data.bindings)) };
}

/** Creates the vars handler, comparing the config's top-level `vars` with the Worker's `plain_text` bindings, and each non-string var with its `json` binding. @internal */
export function createVarsHandler(): ResourceHandler<VarEntry> {
  return {
    type: "vars",
    displayName: "Environment Variables",
    reportsEmpty: true,

    extract(config) {
      return Object.entries(config.vars ?? {}).map(([name, value]) => ({ name, value }));
    },

    async reconcile(entries, ctx): Promise<ReconcileResult<VarEntry>> {
      return readWorkerVars(entries, ctx);
    },
  };
}
