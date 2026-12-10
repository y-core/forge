import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { worktreeChanges, worktreeSourceAt } from "../../cli/worktree";
import { parseChangelog } from "../changelog";
import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { collectExportOwners } from "./barrel-parse";
import type { ChangelogCoverageCheckOptions, ExportsMap, PublicSurface, SurfaceChange } from "./types";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** The public surface `exports` describes, each barrel read through `read`. @public */
export function parsePublicSurface(exports: ExportsMap, read: (target: string) => string | undefined): PublicSurface {
  const surface = new Map<string, Set<string>>(Object.keys(exports).map((key) => [key, new Set<string>()]));
  for (const [name, keys] of collectExportOwners(exports, read)) for (const key of keys) surface.get(key)?.add(name);
  return surface;
}

function pushNameChange(changes: Map<string, SurfaceChange>, change: SurfaceChange["change"], name: string, subpath: string): void {
  const id = `${change}:${name}`;
  const known = changes.get(id);
  changes.set(id, { change, kind: "name", subject: name, subpaths: [...(known?.subpaths ?? []), subpath] });
}

/** Every subpath and name added or removed between two surfaces; a name under a subpath that itself came or went rides on that subpath's change. @public */
export function findSurfaceChanges(before: PublicSurface, after: PublicSurface): SurfaceChange[] {
  const subpaths: SurfaceChange[] = [];
  const names = new Map<string, SurfaceChange>();
  for (const key of after.keys()) if (!before.has(key)) subpaths.push({ change: "added", kind: "subpath", subject: key, subpaths: [key] });
  for (const key of before.keys()) if (!after.has(key)) subpaths.push({ change: "removed", kind: "subpath", subject: key, subpaths: [key] });
  for (const [key, now] of after) {
    const was = before.get(key);
    if (was === undefined) continue;
    for (const name of now) if (!was.has(name)) pushNameChange(names, "added", name, key);
    for (const name of was) if (!now.has(name)) pushNameChange(names, "removed", name, key);
  }
  return [...subpaths, ...names.values()];
}

function isNamed(change: SurfaceChange, body: string, packageName: string): boolean {
  if (change.kind === "name") return new RegExp(String.raw`(?<![\w$])${escapeRegExp(change.subject)}(?![\w$])`).test(body);
  const forms = [change.subject, `${packageName}${change.subject.slice(1)}`].map(escapeRegExp).join("|");
  return new RegExp(String.raw`(?<![\w@./-])(?:${forms})(?![\w/-])`).test(body);
}

/** One finding for each change the `[Unreleased]` body does not name. @public */
export function validateChangelogCoverage(
  changes: readonly SurfaceChange[],
  unreleased: string,
  packageName: string,
  at: { file: string; line: number },
): Finding[] {
  return changes
    .filter((change) => !isNamed(change, unreleased, packageName))
    .map((change) => {
      const where = change.subpaths.map((key) => `\`${packageName}${key.slice(1)}\``).join(", ");
      const what = change.kind === "subpath" ? `subpath ${where}` : `\`${change.subject}\` ${change.change === "added" ? "in" : "from"} ${where}`;
      return createFailure(
        `${what} was ${change.change} since HEAD, and \`[Unreleased]\` does not name it — add the entry a consumer adopts it from`,
        at,
      );
    });
}

function readExports(source: string | null | undefined): ExportsMap {
  if (source === null || source === undefined) return {};
  try {
    const exports = (JSON.parse(source) as { exports?: unknown }).exports;
    return typeof exports === "object" && exports !== null ? (exports as ExportsMap) : {};
  } catch {
    return {};
  }
}

/** Fails each public name or subpath added or removed since `HEAD` that the changelog's `[Unreleased]` body does not name; a tree whose surface matches `HEAD` passes. @public */
export function checkChangelogCoverage(config: ChangelogCoverageCheckOptions): CheckResult {
  const { root, packageName } = config;
  const changelog = config.changelog ?? "CHANGELOG.md";
  const manifest = resolve(root, "package.json");
  if (!existsSync(manifest))
    return createCheckResult([createFailure("no package.json, so there is no public surface to compare", { file: "package.json" })], "");
  const after = readExports(readFileSync(manifest, "utf-8"));
  if (Object.keys(after).length === 0) return createEmptyScanResult("package.json declares no `exports`", "changelog-coverage", "compared");
  const changed = worktreeChanges(root);
  if (changed === undefined) {
    return createCheckResult(
      [createFailure("is not inside a git work tree, so there is no HEAD to compare the public surface against", { file: "." })],
      "",
    );
  }

  const headManifest = changed.includes("package.json") ? worktreeSourceAt(root, "package.json") : readFileSync(manifest, "utf-8");
  if (headManifest === undefined) return createCheckResult([], `no commit yet — nothing to compare ${Object.keys(after).length} subpaths against`);
  const before = readExports(headManifest);
  const readDisk = (target: string): string | undefined => {
    const path = resolve(root, target);
    return existsSync(path) ? readFileSync(path, "utf-8") : undefined;
  };
  // An unchanged file holds at HEAD what it holds on disk, so git is asked only about the paths the tree changes.
  const changedSet = new Set(changed);
  const readHead = (target: string): string | undefined => {
    const path = target.replace(/^\.\//, "");
    return changedSet.has(path) ? (worktreeSourceAt(root, path) ?? undefined) : readDisk(target);
  };
  const changes = findSurfaceChanges(parsePublicSurface(before, readHead), parsePublicSurface(after, readDisk));
  const compared = `${Object.keys(after).length} subpaths`;
  if (changes.length === 0)
    return createCheckResult([], `no public name or subpath changed since HEAD across ${compared} — nothing for \`[Unreleased]\` to cover`);

  const path = resolve(root, changelog);
  if (!existsSync(path))
    return createCheckResult(
      [createFailure(`${changes.length} public changes since HEAD, and there is no changelog to name them`, { file: changelog })],
      "",
    );
  const parsed = parseChangelog(readFileSync(path, "utf-8"));
  if (!parsed.ok)
    return createCheckResult(
      [createFailure("does not parse, so `[Unreleased]` cannot be read — `validate-changelog` names why", { file: changelog })],
      "",
    );
  const { line, body } = parsed.data.unreleased;
  const findings = validateChangelogCoverage(changes, body.join("\n"), packageName, { file: changelog, line: line + 1 });
  return createCheckResult(findings, `${changes.length} public changes since HEAD across ${compared}, each named in \`[Unreleased]\``);
}
