import { workerBuildSettings, workerPreview, workerPreviews, workerScripts } from "../../api/endpoints";
import { classifyCfError } from "../../api/errors";
import { CF_OPERATIONS } from "../../api/operations";
import type { CfClient } from "../../api/types";
import type { BuildScope, BuildSettingsRead, HandlerContext, PreviewSettings, PreviewsRead } from "./types";

/** The Workers Builds settings scopes forge reads. @internal */
export const BUILD_SCOPES: readonly BuildScope[] = [
  { key: "production_settings", label: "production" },
  { key: "previews_base_config", label: "previews" },
] as const;

/** Reads a Worker's Workers Builds settings and the scopes that build. @internal */
export async function readBuildSettings(client: CfClient, ctx: HandlerContext): Promise<BuildSettingsRead> {
  const scripts = await client.get(workerScripts(ctx.auth.accountId), CF_OPERATIONS.listWorkerScripts);
  if (!scripts.ok) return { kind: "scripts-failed", error: scripts.error };

  const tag = scripts.data.find((s) => s.id === ctx.scriptName)?.tag;
  if (tag === undefined) return { kind: "unavailable", detail: `not deployed: ${ctx.scriptName}` };

  const noBuildConfig: BuildSettingsRead = { kind: "unavailable", detail: `no Workers Builds configuration for ${ctx.scriptName}` };
  const path = workerBuildSettings(ctx.auth.accountId, tag);
  const settings = await client.get(path, CF_OPERATIONS.getWorkerBuildSettings);
  if (!settings.ok) {
    if (classifyCfError(settings.error) === "not-found") return noBuildConfig;
    return { kind: "settings-failed", error: settings.error };
  }

  const scopes = BUILD_SCOPES.filter((scope) => {
    if (settings.data[scope.key] == null) return false;
    return scope.key === "production_settings" || settings.data.previews_enabled;
  });
  if (scopes.length === 0) return noBuildConfig;

  return { kind: "read", path, tag, settings: settings.data, scopes };
}

/** Reads each Preview that pushes build, with its own settings, and counts the rest. @internal */
export async function readPreviews(client: CfClient, accountId: string, tag: string): Promise<PreviewsRead> {
  const listed = await client.list(workerPreviews(accountId, tag), CF_OPERATIONS.listWorkerPreviews);
  if (!listed.ok) {
    if (classifyCfError(listed.error) === "not-found") return { kind: "read", previews: [], manualOnly: 0 };
    return { kind: "list-failed", error: listed.error };
  }

  const auto = listed.data.filter((p) => p.auto_build).sort((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0));
  const previews: PreviewSettings[] = [];
  for (const { branch, preview_id } of auto) {
    const got = await client.get(workerPreview(accountId, tag, preview_id), CF_OPERATIONS.getWorkerPreview);
    if (got.ok) previews.push({ kind: "read", branch, deployCommand: got.data.settings?.deploy_command ?? undefined });
    else if (classifyCfError(got.error) !== "not-found") previews.push({ kind: "failed", branch, error: got.error });
  }
  return { kind: "read", previews, manualOnly: listed.data.length - auto.length };
}
