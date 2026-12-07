import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, resolve } from "node:path";

import { findMember, parseJsoncTree, stripJsonc } from "../../cli/jsonc";
import type { JsoncNode } from "../../cli/types";
import { checkResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseImports } from "./namespace-graph-parse";
import { packageOf } from "./packaging";
import { findLineAtIndex, resolveSources, unresolvedSourceEntries } from "./source-scan";
import { extendedConfigs } from "./tsconfig-extends";
import type { DeclaredImportsCheckConfig } from "./types";

const MODULE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const TSCONFIG = /^tsconfig(?:\.[\w-]+)*\.json$/;

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

interface ImportSite {
  file: string;
  line: number;
  kind: "type" | "value";
}

interface Manifest {
  name: string | undefined;
  declared: Set<string>;
  text: string;
}

interface TargetSite {
  pkg: string;
  site: ImportSite;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A key holding one `*` matches by prefix and suffix; a bare `"*"` would claim every package, so it claims none.
function matchesAlias(key: string, specifier: string): boolean {
  const star = key.indexOf("*");
  if (star === -1) return key === specifier;
  const prefix = key.slice(0, star);
  const suffix = key.slice(star + 1);
  if (prefix === "") return false;
  return specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
}

/** The package `specifier` names, or null where it names a file, a built-in, a `#` import or a `paths` alias. @internal */
export function importedPackage(specifier: string, aliases: readonly string[]): string | null {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return null;
  if (specifier.startsWith("#") || specifier.includes("${") || SCHEME.test(specifier)) return null;
  if (isBuiltin(specifier)) return null;
  if (aliases.some((key) => matchesAlias(key, specifier))) return null;
  return packageOf(specifier);
}

function typesPackage(name: string): string {
  return `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
}

function readManifest(root: string): Manifest | string {
  const path = resolve(root, "package.json");
  if (!existsSync(path)) return "is missing, so no import can be judged against what it declares";
  const text = readFileSync(path, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return `does not parse — ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!isRecord(parsed)) return "is not a JSON object";
  const declared = new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(isRecord(parsed[field]) ? parsed[field] : {})));
  return { name: typeof parsed["name"] === "string" ? parsed["name"] : undefined, declared, text };
}

function stringLeaves(node: JsoncNode): JsoncNode[] {
  if (node.kind === "object") return node.members.flatMap((member) => stringLeaves(member.value));
  if (node.kind === "array") return node.elements.flatMap(stringLeaves);
  return node.kind === "string" ? [node] : [];
}

// A bare target in the `imports` map loads a package as surely as an import statement does, at any depth of conditions and fallbacks.
function importsTargetSites(text: string): TargetSite[] | Finding {
  const tree = parseJsoncTree(text);
  const imports = tree.ok ? findMember(tree.data, "imports") : undefined;
  if (imports === undefined) return [];
  if (imports.value.kind !== "object")
    return createFailure("`imports` is not an object, so its targets cannot be judged", { file: "package.json" });
  return stringLeaves(imports.value).flatMap((leaf) => {
    const target: unknown = JSON.parse(text.slice(leaf.start, leaf.end));
    if (typeof target !== "string") return [];
    // A starred subpath (`some-pkg/*`) still loads its package; a star in the package name itself names none.
    const pkg = importedPackage(target, []);
    return pkg === null || pkg.includes("*")
      ? []
      : [{ pkg, site: { file: "package.json", line: findLineAtIndex(text, leaf.start), kind: "value" } }];
  });
}

// The nearest `paths` along the `extends` chain, the later of two parents winning; a package `extends` is not followed.
function nearestPaths(path: string, seen: Set<string>): string[] | undefined {
  if (seen.has(path) || !existsSync(path)) return undefined;
  seen.add(path);
  const config: unknown = JSON.parse(stripJsonc(readFileSync(path, "utf-8")));
  if (!isRecord(config)) return undefined;
  const options = config["compilerOptions"];
  if (isRecord(options) && isRecord(options["paths"])) return Object.keys(options["paths"]);
  for (const parent of extendedConfigs(dirname(path), config["extends"]).toReversed()) {
    const inherited = nearestPaths(parent, seen);
    if (inherited !== undefined) return inherited;
  }
  return undefined;
}

function pathAliases(root: string): string[] | Finding {
  const files = readdirSync(root)
    .filter((name) => TSCONFIG.test(name))
    .sort();
  const aliases = new Set<string>();
  for (const file of files) {
    try {
      for (const key of nearestPaths(resolve(root, file), new Set()) ?? []) aliases.add(key);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return createFailure(`cannot read \`${file}\`'s \`paths\`: ${message}`, { file });
    }
  }
  return [...aliases];
}

function undeclaredFinding(pkg: string, first: ImportSite, rest: readonly ImportSite[]): Finding {
  const typesOnly = [first, ...rest].every((site) => site.kind === "type");
  const declare = "declare it in `dependencies`, or in `devDependencies` where only tests and tooling import it";
  const detail = [typesOnly ? `${declare} — or declare \`${typesPackage(pkg)}\`` : declare];
  if (rest.length > 0) detail.push(`also imported at: ${rest.map((site) => `${site.file}:${site.line}`).join(", ")}`);
  return createFailure(`\`${pkg}\` is imported but \`package.json\` does not declare it, so it resolves only as another package's dependency`, {
    file: first.file,
    line: first.line,
    detail,
  });
}

/** Fails every import, and every bare `imports` target, of a package the root `package.json` does not declare, which resolves only through another package's dependency. @public */
export function checkDeclaredImports(config: DeclaredImportsCheckConfig): CheckResult {
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return checkResult(unresolved, "");
  const manifest = readManifest(config.root);
  if (typeof manifest === "string") return checkResult([createFailure(manifest, { file: "package.json" })], "");
  const targets = importsTargetSites(manifest.text);
  if (!Array.isArray(targets)) return checkResult([targets], "");
  const aliases = pathAliases(config.root);
  if (!Array.isArray(aliases)) return checkResult([aliases], "");
  const files = resolveSources(config.root, config.sources, (name) => MODULE.test(name));
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no module`, "declared-imports");

  const undeclared = new Map<string, ImportSite[]>();
  const record = (pkg: string | null, site: ImportSite): void => {
    if (pkg === null || pkg === manifest.name || manifest.declared.has(pkg)) return;
    if (site.kind === "type" && manifest.declared.has(typesPackage(pkg))) return;
    undeclared.set(pkg, [...(undeclared.get(pkg) ?? []), site]);
  };
  for (const file of files) {
    for (const ref of parseImports(readFileSync(resolve(config.root, file), "utf-8"))) {
      record(importedPackage(ref.specifier, aliases), { file, line: ref.line, kind: file.endsWith(".d.ts") ? "type" : ref.kind });
    }
  }
  for (const { pkg, site } of targets) record(pkg, site);
  const findings = [...undeclared.keys()].sort().flatMap((pkg) => {
    const [first, ...rest] = undeclared.get(pkg) ?? [];
    return first === undefined ? [] : [undeclaredFinding(pkg, first, rest)];
  });
  return checkResult(findings, `every package the ${files.length} modules import is declared`);
}
