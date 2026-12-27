import { dirname, join, resolve } from "node:path";

import { createCfClient } from "../../api/client";
import { WORKERS_CI_PERMISSION } from "../../api/endpoints";
import { classifyCfError, describeCfFailure } from "../../api/errors";
import { assessDeployCommand, listForgeVerbFlags, readPackageScripts } from "../../deploy-command";
import { surfaceDetail } from "../../target";
import type { PackageScripts, SyncResult } from "../../types";
import { readBuildSettings, readPreviews } from "./build-settings";
import { createFailureRows } from "./rows";
import type { BuildScope, HandlerContext, ReconcileResult, ResourceHandler } from "./types";

const BINDING = "deploy_command";

const BRANCH_BINDING = "production_branch";

const PRODUCTION_BRANCH = "production";

const DEFAULT_COMMAND = { production_settings: "npx wrangler deploy", previews_base_config: "npx wrangler preview" } as const;

const FIX = {
  production_settings: "set it to `forge cf apply --commit`, or the package.json script that runs `forge cf deploy`",
  previews_base_config: "set it to `forge cf preview`",
} as const;

const SCOPE = { production_settings: "production", previews_base_config: "preview" } as const;

const NO_FORGE = {
  production_settings: "runs neither `forge cf apply --commit` nor `forge cf deploy` without `--check`",
  previews_base_config: "runs neither `forge cf preview` nor `forge cf upload` without `--check`",
} as const;

const WRONG_VERB = { production_settings: "which does not deploy production", previews_base_config: "which deploys production" } as const;

const CI = { permission: WORKERS_CI_PERMISSION } as const;

const UNCHECKED_REMEDY = "the deploy commands are unchecked, so --check fails until the token holds that permission";

function uncheckedRow(detail: string): SyncResult {
  return { resourceType: "build_commands", binding: BINDING, action: "unavailable", remote: false, detail };
}

function branchRow(raw: string | null | undefined): SyncResult {
  const row = { resourceType: "build_commands" as const, binding: BRANCH_BINDING };
  const branch = raw?.trim() || undefined;
  if (branch === undefined) {
    const detail = "Workers Builds names no production branch, so what deploys is unchecked and --check fails until it does";
    return { ...row, action: "unavailable", remote: false, detail };
  }
  if (branch === PRODUCTION_BRANCH) return { ...row, action: "in-sync", remote: true, detail: JSON.stringify(branch) };
  return {
    ...row,
    action: "drift",
    remote: true,
    detail: `a push to ${JSON.stringify(branch)} deploys production — set the production branch to "${PRODUCTION_BRANCH}" under Settings > Build > Branch control`,
  };
}

type LocalScripts = { kind: "scripts"; scripts: PackageScripts } | { kind: "refused"; detail: string };

function commandRow(label: string, key: BuildScope["key"], raw: string | null | undefined, scripts: PackageScripts): SyncResult {
  const configured = raw?.trim() || undefined;
  const command = configured ?? DEFAULT_COMMAND[key];
  const shown = configured === undefined ? `unset, so Workers Builds runs ${JSON.stringify(command)}` : JSON.stringify(command);
  const row = { resourceType: "build_commands" as const, binding: BINDING, remote: true };
  const fix = FIX[key];

  const verdict = assessDeployCommand(command, scripts, SCOPE[key]);
  switch (verdict.kind) {
    case "forge":
      return { ...row, action: "in-sync", detail: `${label} · ${shown}` };
    case "wrangler": {
      const through = verdict.script === undefined ? "" : ` through script "${verdict.script}"`;
      const subject = configured === undefined ? "unset, so Workers Builds" : shown;
      return { ...row, action: "drift", detail: `${label} · ${subject} runs ${JSON.stringify(verdict.segment)} directly${through} — ${fix}` };
    }
    case "missing-script":
      return {
        ...row,
        action: "drift",
        detail: `${label} · ${shown} runs script "${verdict.script}", which package.json does not define — ${fix}`,
      };
    case "wrong-verb": {
      const through = verdict.script === undefined ? "" : ` through script "${verdict.script}"`;
      return { ...row, action: "drift", detail: `${label} · ${shown} runs \`forge cf ${verdict.verb}\`${through}, ${WRONG_VERB[key]} — ${fix}` };
    }
    case "wrong-arguments": {
      const through = verdict.script === undefined ? "" : ` through script "${verdict.script}"`;
      return {
        ...row,
        action: "drift",
        detail: `${label} · ${shown} passes ${JSON.stringify(verdict.arguments.join(" "))} to \`forge cf ${verdict.verb}\`${through}, which refuses them before deploying anything — it takes only ${listForgeVerbFlags(verdict.verb).join(", ")}; drop them`,
      };
    }
    case "no-forge":
      return { ...row, action: "drift", detail: `${label} · ${shown} ${NO_FORGE[key]} — ${fix}` };
  }
}

async function reconcileBuildCommands(scripts: PackageScripts, ctx: HandlerContext): Promise<Omit<ReconcileResult<LocalScripts>, "entries">> {
  const read = await readBuildSettings(createCfClient(ctx.auth, ctx.fetch), ctx);
  switch (read.kind) {
    case "scripts-failed":
      return { results: createFailureRows("build_commands", [{ binding: BINDING }], read.error, ctx) };
    case "unavailable":
      return { results: [{ resourceType: "build_commands", binding: BINDING, action: "unavailable", detail: surfaceDetail(read.detail) }] };
    case "settings-failed": {
      const failure = surfaceDetail(describeCfFailure(read.error, ctx.scriptName, CI));
      if (classifyCfError(read.error) === "auth") return { results: [uncheckedRow(`${failure} — ${UNCHECKED_REMEDY}`)] };
      return { results: [{ resourceType: "build_commands", binding: BINDING, action: "error", detail: failure }] };
    }
    case "read": {
      const results = [
        branchRow(read.settings.git_repository?.branch),
        ...read.scopes.map((scope) => commandRow(scope.label, scope.key, read.settings[scope.key]?.deploy_command, scripts)),
      ];
      if (!read.scopes.some((scope) => scope.key === "previews_base_config")) return { results };
      return previewCommands(results, read.tag, scripts, ctx);
    }
  }
}

async function previewCommands(
  base: SyncResult[],
  tag: string,
  scripts: PackageScripts,
  ctx: HandlerContext,
): Promise<Omit<ReconcileResult<LocalScripts>, "entries">> {
  const previews = await readPreviews(createCfClient(ctx.auth, ctx.fetch), ctx.auth.accountId, tag);
  if (previews.kind === "list-failed") {
    const failure = describeCfFailure(previews.error, ctx.scriptName, CI);
    if (classifyCfError(previews.error) === "auth")
      return { results: [...base, uncheckedRow(`${surfaceDetail("previews", failure)} — ${UNCHECKED_REMEDY}`)] };
    return {
      results: [...base, { resourceType: "build_commands", binding: BINDING, action: "error", detail: surfaceDetail("previews", failure) }],
    };
  }

  const results = [...base];
  for (const preview of previews.previews) {
    const label = `preview ${JSON.stringify(preview.branch)}`;
    results.push(
      preview.kind === "read"
        ? commandRow(label, "previews_base_config", preview.deployCommand, scripts)
        : {
            resourceType: "build_commands",
            binding: BINDING,
            action: "error",
            detail: surfaceDetail(label, describeCfFailure(preview.error, ctx.scriptName, CI)),
          },
    );
  }
  if (previews.manualOnly === 0) return { results };
  return {
    results,
    notes: [
      `${previews.manualOnly} Preview(s) that pushes do not build went unchecked; a manual build or Deploy Hook still runs its own deploy command`,
    ],
  };
}

/** Creates the handler that reports a Workers Builds production branch other than `production`, and deploy commands that bypass their scope's forge verb. @internal */
export function createBuildCommandsHandler(configPath: string): ResourceHandler<LocalScripts> {
  const path = join(dirname(resolve(configPath)), "package.json");

  return {
    type: "build_commands",
    displayName: "Build Commands",

    extract() {
      const scripts = readPackageScripts(path);
      return [scripts.ok ? { kind: "scripts", scripts: scripts.data } : { kind: "refused", detail: scripts.error }];
    },

    async reconcile(entries, ctx): Promise<ReconcileResult<LocalScripts>> {
      const local = entries[0];
      if (local === undefined) return { entries, results: [] };
      if (local.kind === "refused") {
        return { entries, results: [{ resourceType: "build_commands", binding: BINDING, action: "refused", local: true, detail: local.detail }] };
      }
      return { entries, ...(await reconcileBuildCommands(local.scripts, ctx)) };
    },
  };
}
