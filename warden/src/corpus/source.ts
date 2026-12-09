import { existsSync } from "node:fs";
import { posix, relative, resolve, sep } from "node:path";

import { collectFiles } from "../../../src/tooling/gate/checks/source-scan";
import { canonDir } from "../paths";
import type { SourceDoc, Tree } from "../types";
import { listLibrarySources } from "./dependency";

const CANON_TREES: readonly Tree[] = ["shared", "libs", "apps"];

/** The canon documents of the trees a repository of `kind` is subject to — `shared` and its own. @public */
export function listCanonSources(kind: Tree, canonRoot = canonDir): SourceDoc[] {
  const trees = CANON_TREES.filter((tree) => tree === "shared" || tree === kind);
  return trees.flatMap((tree) =>
    collectFiles(canonRoot, tree, (name) => name.endsWith(".md")).map((entry) => {
      const path = entry.slice(tree.length + 1);
      return { corpus: "canon" as const, tree, path, file: resolve(canonRoot, entry) };
    }),
  );
}

/** The repository's own indexable documents: `docs/`, the design corpus, every source README, and warden's own. @public */
export function listLocalSources(root: string, kind: Tree, docsDir = "docs"): SourceDoc[] {
  const paths = [
    ...collectFiles(root, docsDir, (name) => name.endsWith(".md")),
    ...collectFiles(root, "src/ui/design", (name) => name.endsWith(".md")),
    ...collectFiles(root, "src", (name) => name === "README.md"),
    ...(kind === "libs" && existsSync(resolve(root, "README.md")) ? ["README.md"] : []),
    ...(existsSync(resolve(root, "warden/README.md")) ? ["warden/README.md"] : []),
  ];
  return [...new Set(paths)].sort().map((path) => ({ corpus: "project" as const, path, file: resolve(root, path) }));
}

/** Every document one index covers, canon first, each path posix-spelled so an id is host-independent. @public */
export function discoverCorpusSources(
  root: string,
  kind: Tree,
  options: { canonRoot?: string; docsDir?: string; dependencyRoot?: string } = {},
): SourceDoc[] {
  const canon = listCanonSources(kind, options.canonRoot ?? canonDir);
  const local = listLocalSources(root, kind, options.docsDir ?? "docs");
  const library = options.dependencyRoot === undefined ? [] : listLibrarySources(options.dependencyRoot);
  return [...canon, ...local, ...library].map((doc) => ({ ...doc, path: doc.path.split(sep).join(posix.sep) }));
}

/** A repository-relative, posix-spelled path. @public */
export function deriveRepoRelativePath(root: string, file: string): string {
  return relative(root, file).split(sep).join(posix.sep);
}
