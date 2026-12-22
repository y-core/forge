import { posix } from "node:path";

import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { AppBarrelsCheckOptions } from "./types";

const RULE = "app-architecture-no-internal-barrel";

const BARREL_FILE = /^(?:mod|index)\.[cm]?[jt]sx?$/;

function reportBarrel(file: string): Finding {
  const entry = posix.basename(file).startsWith("index.")
    ? ["a Worker entry named `index` is renamed instead, such as `src/worker.ts`, and the wrangler config's `main` follows it"]
    : [];
  return createFailure(`\`${file}\` is a barrel inside the application`, {
    file,
    rule: RULE,
    detail: ["import the declaring file directly; remove the barrel", ...entry],
  });
}

/** Fails every `mod` or `index` module under an application's `sources`, a declaration file aside; the application's own code imports the declaring file. @public */
export function checkAppBarrels(config: AppBarrelsCheckOptions): CheckResult {
  const files = resolveSources(config.root, config.sources, () => true);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no file`, "app-barrels");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");
  const findings = files.filter((file) => BARREL_FILE.test(posix.basename(file))).map(reportBarrel);
  return createCheckResult(findings, `${files.length} files under \`${config.sources.join("`, `")}\` hold no \`mod\` or \`index\` module`);
}
