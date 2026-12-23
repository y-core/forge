import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { createCfClient } from "../../api/client";
import { WORKERS_CI_PERMISSION } from "../../api/endpoints";
import { describeCfFailure } from "../../api/errors";
import { CF_OPERATIONS } from "../../api/operations";
import { surfaceDetail } from "../../target";
import type { SyncResult } from "../../types";
import { readBuildSettings } from "./build-settings";
import { createFailureRows } from "./rows";
import type { BuildScope, HandlerContext, ReconcileResult, ResourceHandler } from "./types";

const VARIABLE = "BUN_VERSION";

const CI = { permission: WORKERS_CI_PERMISSION } as const;

const PATCH_EXISTING_PREVIEWS = "?patch_existing_previews=true";

const EXACT_BUN = /^bun@(\d+\.\d+\.\d+)(?:\+.+)?$/;

type BunPin = { kind: "exact"; version: string } | { kind: "refused"; detail: string };

type RemoteVariable = { value?: string | null | undefined; is_secret: boolean };

type Plan = { kind: "row"; result: SyncResult } | { kind: "write"; scope: BuildScope; existed: boolean };

function readBunPin(path: string): BunPin | null {
  if (!existsSync(path)) return null;

  const invalid: BunPin = { kind: "refused", detail: `${path} is not valid JSON` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return invalid;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { kind: "refused", detail: `${path} is not a JSON object` };

  const raw = (parsed as { packageManager?: unknown }).packageManager;
  if (typeof raw !== "string" || !raw.startsWith("bun@")) return null;

  const match = EXACT_BUN.exec(raw);
  if (!match?.[1]) {
    return { kind: "refused", detail: `packageManager "${raw}" is not an exact bun@X.Y.Z — Workers Builds needs one version to install` };
  }
  return { kind: "exact", version: match[1] };
}

function planScope(scope: BuildScope, remote: RemoteVariable | undefined, version: string, dryRun: boolean): Plan {
  const row = { resourceType: "build_vars" as const, binding: VARIABLE, local: true, remote: remote !== undefined };

  if (remote === undefined) {
    if (dryRun) return { kind: "row", result: { ...row, action: "would-create", detail: scope.label } };
    return { kind: "write", scope, existed: false };
  }
  // warden-allow libs-boundaries-fail-closed — the flag says how Cloudflare stores the variable, and feeds no check
  if (remote.is_secret) {
    if (dryRun) return { kind: "row", result: { ...row, action: "drift", detail: `${scope.label} · set as a secret, so its value is unreadable` } };
    return { kind: "write", scope, existed: true };
  }
  if (remote.value === version) return { kind: "row", result: { ...row, action: "in-sync", detail: scope.label } };
  if (dryRun) {
    const detail = `${scope.label} · ${JSON.stringify(remote.value ?? "")} → ${JSON.stringify(version)}`;
    return { kind: "row", result: { ...row, action: "drift", detail } };
  }
  return { kind: "write", scope, existed: true };
}

function writeRow(write: Extract<Plan, { kind: "write" }>, version: string, failure: string | undefined): SyncResult {
  const succeeded = failure === undefined;
  return {
    resourceType: "build_vars",
    binding: VARIABLE,
    action: succeeded ? (write.existed ? "updated" : "created") : "error",
    local: true,
    remote: succeeded || write.existed,
    detail: failure ?? `${write.scope.label} · ${version}`,
  };
}

function unavailableRow(detail: string): SyncResult {
  return { resourceType: "build_vars", binding: VARIABLE, action: "unavailable", local: true, detail: surfaceDetail(detail) };
}

async function reconcileBuildVars(pin: Extract<BunPin, { kind: "exact" }>, ctx: HandlerContext): Promise<SyncResult[]> {
  const client = createCfClient(ctx.auth, ctx.fetch);
  const read = await readBuildSettings(client, ctx);
  if (read.kind === "scripts-failed") return createFailureRows("build_vars", [{ binding: VARIABLE }], read.error, ctx);
  if (read.kind === "unavailable") return [unavailableRow(read.detail)];
  if (read.kind === "settings-failed") {
    const detail = surfaceDetail(describeCfFailure(read.error, ctx.scriptName, CI));
    return [{ resourceType: "build_vars", binding: VARIABLE, action: "error", local: true, detail }];
  }

  const results: SyncResult[] = [];
  for (const scope of read.scopes) {
    const remote = read.settings[scope.key]?.environment_variables?.[VARIABLE];
    const plan = planScope(scope, remote, pin.version, ctx.dryRun);
    if (plan.kind === "row") {
      results.push(plan.result);
      continue;
    }

    const query = scope.key === "previews_base_config" ? PATCH_EXISTING_PREVIEWS : "";
    // PATCH merges `environment_variables` key by key; only a key sent as `null` is deleted, so every other variable survives
    // (https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/, "Update build settings").
    const body = { [scope.key]: { environment_variables: { [VARIABLE]: { value: pin.version, is_secret: false } } } };
    const written = await client.patch(`${read.path}${query}`, body, CF_OPERATIONS.patchWorkerBuildSettings);
    const failure = written.ok ? undefined : surfaceDetail(describeCfFailure(written.error, ctx.scriptName, CI));
    results.push(writeRow(plan, pin.version, failure));
  }
  return results;
}

/** Creates the handler that sets the Workers Builds `BUN_VERSION` from the `packageManager` of the `package.json` beside the given config. @internal */
export function createBuildVarsHandler(configPath: string): ResourceHandler<BunPin> {
  const path = join(dirname(resolve(configPath)), "package.json");

  return {
    type: "build_vars",
    displayName: "Build Variables",

    extract() {
      const pin = readBunPin(path);
      return pin === null ? [] : [pin];
    },

    async reconcile(entries, ctx): Promise<ReconcileResult<BunPin>> {
      const pin = entries[0];
      if (pin === undefined) return { entries, results: [] };
      if (pin.kind === "refused") {
        return { entries, results: [{ resourceType: "build_vars", binding: VARIABLE, action: "refused", local: true, detail: pin.detail }] };
      }
      return { entries, results: await reconcileBuildVars(pin, ctx) };
    },
  };
}
