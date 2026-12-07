import { readFileSync, realpathSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

import { collectFiles } from "../../../src/tooling/gate/checks/source-scan";
import { deriveLibraryPrefix, WARDEN_ROOT } from "../paths";
import type { SourceDoc } from "../types";

/** Who a document is written for. Declared in its own frontmatter, never derived. @public */
export type Audience = "consumer" | "internal";

/** The audience a document declares, or `undefined` when it declares none. @public */
export function readAudience(source: string): Audience | undefined {
  if (!source.startsWith("---\n")) return undefined;
  const end = source.indexOf("\n---", 4);
  if (end === -1) return undefined;
  const value = source
    .slice(4, end)
    .match(/^audience:\s*(.+)$/m)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, "");
  return value === "consumer" || value === "internal" ? value : undefined;
}

/** The installed library's own root, or `undefined` when there is none to serve. @public */
export function resolveLibraryRoot(repoRoot: string): string | undefined {
  const root = resolve(WARDEN_ROOT, "..");
  try {
    // Compared through `realpath`: one side routinely arrives through a symlinked `node_modules` entry.
    return realpathSync(root) === realpathSync(repoRoot) ? undefined : root;
  } catch {
    // One of the two is not on disk, so there is nothing to serve and nothing to compare.
    return undefined;
  }
}

/** Audiences already read, keyed by the file's identity rather than its path alone. */
const AUDIENCES = new Map<string, Audience | undefined>();

function cachedAudience(file: string): Audience | undefined {
  const stat = statSync(file) as { size: number; mtimeMs?: number };
  const key = `${file}:${stat.size}:${stat.mtimeMs ?? 0}`;
  if (AUDIENCES.has(key)) return AUDIENCES.get(key);
  const audience = readAudience(readFileSync(file, "utf-8"));
  AUDIENCES.set(key, audience);
  return audience;
}

/** Where the library's per-namespace READMEs live, relative to its root. */
const SOURCE_DIR = "src";

/** The installed library's consumer-facing documents: its `docs/` and its namespace READMEs. @public */
export function listLibrarySources(root: string, docsDir = "docs"): SourceDoc[] {
  const prefix = deriveLibraryPrefix(root);
  // A bare filename collides with the canon on six names and `docs/` with the consuming
  // repository's own, so an id is spelled `<package>/<DOC>.md`.
  const docs = collectFiles(root, docsDir, (name) => name.endsWith(".md")).map((entry) => ({
    entry,
    path: `${prefix}/${entry.slice(docsDir.length + 1)}`,
  }));
  const readmes = collectFiles(root, SOURCE_DIR, (name) => name === "README.md").map((entry) => ({ entry, path: `${prefix}/${entry}` }));
  return [...docs, ...readmes]
    .map(({ entry, path }) => ({ path, file: resolve(root, entry) }))
    .filter(({ file }) => cachedAudience(file) === "consumer")
    .map(({ path, file }) => ({ corpus: "dependency" as const, path, file }))
    .sort((left, right) => (left.path < right.path ? -1 : 1));
}

/** What a caller asks for by way of the installed library's documents. @public */
export interface DependencyOptions {
  /** Serve the installed library's consumer-facing documents. Defaults to off. */
  dependency?: boolean;
  /** The library root, stated rather than derived. Implies `dependency`. */
  dependencyRoot?: string;
}

/** The library root a caller's options resolve to, or `undefined` when none is asked for. @public */
export function resolveDependencyRoot(options: DependencyOptions, repoRoot: string): string | undefined {
  if (options.dependencyRoot !== undefined) return options.dependencyRoot;
  return options.dependency === true ? resolveLibraryRoot(repoRoot) : undefined;
}

/** The installed library's `docs/` as a citable directory, or `undefined` when there is no library. @public */
export function resolveLibraryDocsDir(repoRoot: string, docsDir = "docs"): { dir: string; as: string } | undefined {
  const library = resolveDependencyRoot({ dependency: true }, repoRoot);
  if (library === undefined) return undefined;
  return { dir: relative(repoRoot, resolve(library, docsDir)), as: deriveLibraryPrefix(library) };
}
