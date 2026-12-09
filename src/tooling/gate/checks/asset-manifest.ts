import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { loadConfig } from "../../assets/config";
import { readEmittedManifest } from "../../assets/pipeline";
import { createCheckResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import type { GateTier } from "../types";
import type { AssetManifestCheckOptions } from "./types";

const BUILD_HINT = "run `forge assets build --minify` — the manifest is ahead of the built tree";

/** Checks every path the emitted assets manifest maps to exists under `publicDir`. @public */
export async function checkAssetManifest(config: AssetManifestCheckOptions, tier: GateTier): Promise<CheckResult> {
  const { root } = config;
  const assetsPath = config.assetsPath ?? ".forge/assets.ts";
  const modulePath = resolve(root, assetsPath);

  if (!existsSync(modulePath)) {
    return createCheckResult(
      [createFailure(`\`${assetsPath}\` not found`, { file: assetsPath, detail: [BUILD_HINT] })],
      "asset manifest: no emitted module",
    );
  }

  const read = readEmittedManifest(readFileSync(modulePath, "utf-8"));
  if (!read.ok) {
    return createCheckResult(
      [createFailure(`\`${assetsPath}\` is not a module the build writes: ${read.error}`, { file: assetsPath, detail: [BUILD_HINT] })],
      "asset manifest: unreadable DATA line",
    );
  }
  const { typesOnly, data } = read.data;

  if (data === null) {
    return createCheckResult(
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
    if (tier === "static") return createCheckResult([], "asset manifest: types-only artifact, nothing to verify");
    return createCheckResult(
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
  if (entries.length === 0) return createCheckResult([], "asset manifest: empty, nothing to verify");

  const served = resolve(root, publicDir);
  const findings: Finding[] = [];
  for (const [key, value] of entries) {
    const target = resolve(served, value);
    const inside = relative(served, target);
    const contained = inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
    if (contained && existsSync(target)) continue;
    const detail = contained ? BUILD_HINT : `the value resolves outside \`${publicDir}\`, where no request for it is served`;
    findings.push(createFailure(`\`${key}\` maps to \`${value}\`, which is not under \`${publicDir}\``, { file: assetsPath, detail: [detail] }));
  }

  return createCheckResult(findings, `asset manifest: ${entries.length} entries verified under \`${publicDir}\``);
}
