import { resolve } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import { publishedSubpaths } from "./namespace-graph-parse";
import { readPackageImports, unreadableImports } from "./package-imports";
import { readTsconfigPaths } from "./tsconfig-paths";
import type { ExportsMap, ModuleResolution } from "./types";

/** What a specifier under `root` resolves through, read from its tsconfig `paths`, its `imports` map and `manifest`'s published subpaths; `hides` names what an unread file may let pass. @internal */
export function resolveModuleResolution(
  root: string,
  manifest: { packageName?: string | undefined; exports?: ExportsMap | undefined },
  hides: string,
): Result<ModuleResolution, Finding> {
  const aliases = readTsconfigPaths(root);
  if (!aliases.ok)
    return err(createFailure(aliases.error, { file: "tsconfig.json", detail: [`an alias the gate cannot read may ${hides} unseen`] }));
  const imports = readPackageImports(root);
  if (!imports.ok) return err(unreadableImports(imports.error, hides));
  return ok({
    root: resolve(root),
    imports: imports.data,
    published: publishedSubpaths(manifest.packageName, manifest.exports),
    aliases: aliases.data,
  });
}
