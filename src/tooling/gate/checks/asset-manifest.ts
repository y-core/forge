import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { loadConfig } from "../../assets/config";
import { readEmittedManifest } from "../../assets/pipeline";
import { checkResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { GateTier } from "../types";
import type { AssetManifestCheckConfig } from "./types";

const BUILD_HINT = "run `forge assets build --minify` — the manifest is ahead of the built tree";

/** Checks every path the emitted assets manifest maps to exists under `publicDir`. @public */
export async function checkAssetManifest(config: AssetManifestCheckConfig, tier: GateTier): Promise<CheckResult> {
  const { root } = config;
  const assetsPath = config.assetsPath ?? ".forge/assets.ts";
  const modulePath = resolve(root, assetsPath);

  if (!existsSync(modulePath)) {
    return checkResult(
      [createFailure(`\`${assetsPath}\` not found`, { file: assetsPath, detail: [BUILD_HINT] })],
      "asset manifest: no emitted module",
    );
  }

  const { typesOnly, data } = readEmittedManifest(readFileSync(modulePath, "utf-8"));

  if (data === null) {
    return checkResult(
      [
        createFailure(`\`${assetsPath}\` declares no \`DATA\` block, so it is not an emitted assets module`, {
          file: assetsPath,
          detail: [BUILD_HINT],
        }),
      ],
      "asset manifest: not an emitted module",
    );
  }

  if (typesOnly) {
    if (tier === "static") return checkResult([], "asset manifest: types-only artifact, nothing to verify");
    return checkResult(
      [
        createFailure(`\`${assetsPath}\` is the types-only artifact, whose paths are logical names no build has produced`, {
          file: assetsPath,
          detail: ["run `forge assets build --minify` — only a static run accepts an artifact that was never built"],
        }),
      ],
      "asset manifest: types-only artifact",
    );
  }

  const resolved = await loadConfig({ root, configPath: config.assetConfig });
  const publicDir = relative(root, resolved.paths.publicDir);

  const entries = Object.entries(data).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return checkResult([], "asset manifest: empty, nothing to verify");

  const findings: Finding[] = [];
  for (const [key, value] of entries) {
    if (existsSync(resolve(root, publicDir, value))) continue;
    findings.push(
      createFailure(`\`${key}\` maps to \`${value}\`, which is not under \`${publicDir}\``, { file: assetsPath, detail: [BUILD_HINT] }),
    );
  }

  return checkResult(findings, `asset manifest: ${entries.length} entries verified under \`${publicDir}\``);
}
