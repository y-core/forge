import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { checkResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { resolveNamespaces } from "./namespace-graph";
import { parseStaticImports } from "./namespace-graph-parse";
import { importTargets, readPackageImports } from "./package-imports";
import { collectFiles, isTestSource, unresolvedSourceEntries } from "./source-scan";
import type { PackagingCheckConfig } from "./types";

const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

const RELATIVE_SPECIFIER = /(?:from\s+|import\s*\(\s*)["'](\.[^"']*)["']/g;

/** One `files` entry as a matcher over a repo-relative posix path. */
function toMatcher(pattern: string): (file: string) => boolean {
  const source = pattern
    .split("**/")
    .map((part) => part.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`).replaceAll("*", "[^/]*"))
    .join("(?:.*/)?");
  const expression = new RegExp(`^${source}$`);
  return (file) => expression.test(file);
}

/** Whether `npm pack` would carry `file`: each `files` entry in order, a negation undoing an include. */
function isPacked(file: string, patterns: readonly string[]): boolean {
  let packed = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const body = negated ? pattern.slice(1) : pattern;
    const matches = body.endsWith("/") ? file.startsWith(body) : toMatcher(body)(file);
    if (matches) packed = !negated;
  }
  return packed;
}

function resolveSpecifier(from: string, specifier: string, present: ReadonlySet<string>): string | undefined {
  const stack: string[] = [];
  for (const part of `${from.slice(0, from.lastIndexOf("/"))}/${specifier}`.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  const base = stack.join("/");
  return [base, ...MODULE_EXTENSIONS.map((ext) => `${base}${ext}`), `${base}/mod.ts`].find((candidate) => present.has(candidate));
}

/** Every walked module a relative specifier in `file` names. @public */
export function listModuleImports(root: string, file: string, present: ReadonlySet<string>): string[] {
  const source = readFileSync(resolve(root, file), "utf-8");
  const out: string[] = [];
  for (const match of source.matchAll(RELATIVE_SPECIFIER)) {
    const resolved = resolveSpecifier(file, match[1] ?? "", present);
    if (resolved !== undefined) out.push(resolved);
  }
  return out;
}

/** The entry modules the `exports` and `imports` maps name, repo-relative. */
function entryModules(config: PackagingCheckConfig, present: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const value of Object.values(config.exports)) {
    const targets = typeof value === "string" ? [value] : [value.import, value.types];
    for (const target of targets) {
      const file = target?.replace(/^\.\//, "");
      if (file !== undefined && present.has(file) && !out.includes(file)) out.push(file);
    }
  }
  const imports = readPackageImports(config.root);
  for (const file of Object.keys(imports).flatMap((key) => importTargets(imports, key))) {
    if (present.has(file) && !out.includes(file)) out.push(file);
  }
  for (const entry of config.entries ?? []) {
    const file = entry.replace(/^\.\//, "");
    if (present.has(file)) out.push(file);
  }
  return out;
}

/** The name the convention gives a module only a test reaches. @public */
export function deriveFixtureName(file: string): string {
  const base = file.slice(file.lastIndexOf("/") + 1);
  const ext = base.endsWith(".tsx") ? ".tsx" : ".ts";
  return `${base.slice(0, -ext.length)}.fixture${ext}`;
}

const NEGATION_CLASS = /^!(?:\*\*\/)?\*\.[\w.]+$/;

/** A finding for each `files` negation naming one file rather than a suffix class or a whole tree. */
function singleFileNegations(files: readonly string[]): Finding[] {
  return files
    .filter((pattern) => pattern.startsWith("!") && !pattern.endsWith("/") && !NEGATION_CLASS.test(pattern))
    .map((pattern) =>
      createFailure(`the \`files\` array negates \`${pattern.slice(1)}\`, a single file`, {
        file: "package.json",
        detail: [
          "negate a suffix class such as `!**/*.fixture.ts` or a whole tree such as `!src/tooling/dev/`, and give the file a home one already covers",
        ],
      }),
    );
}

// A release gate or a consumer's install would otherwise depend on a sibling checkout the tarball cannot carry.
/** A finding for each script reaching outside the checkout. */
function outsideScripts(scripts: Readonly<Record<string, string>>): Finding[] {
  return Object.entries(scripts)
    .filter(([, command]) => command.includes("../"))
    .map(([name]) =>
      createFailure(`script \`${name}\` reaches outside the checkout through \`../\``, {
        file: "package.json",
        detail: ["a gate or release run would then depend on a sibling checkout — run the command from inside this repository"],
      }),
    );
}

const BUN_PIN = /^bun@(\d+\.\d+\.\d+)$/;

/** A finding when `engines.bun` is not the floor the `packageManager` pin names. */
function bunFloor(packageManager: string | undefined, engines: Readonly<Record<string, string>> | undefined): Finding[] {
  if (packageManager === undefined) return [];
  const version = BUN_PIN.exec(packageManager)?.[1];
  if (version === undefined)
    return [createFailure(`\`packageManager\` is \`${packageManager}\`, not an exact \`bun@x.y.z\``, { file: "package.json" })];
  const floor = `>=${version}`;
  if (engines?.["bun"] === floor) return [];
  return [
    createFailure(`\`engines.bun\` is \`${engines?.["bun"] ?? "unset"}\`, not \`${floor}\`, the Bun \`packageManager\` pins`, {
      file: "package.json",
      detail: ["the release workflow installs the pinned Bun, so a lower floor claims support nothing has run on"],
    }),
  ];
}

/** A finding for each required file that is missing on disk or that the `files` array leaves out. */
function missingRequired(config: PackagingCheckConfig): Finding[] {
  return (config.required ?? []).flatMap((file) => {
    if (!existsSync(resolve(config.root, file))) return [createFailure("a file the tarball must carry does not exist", { file })];
    if (!isPacked(file, config.files))
      return [createFailure("a file the tarball must carry is left out by the `files` array", { file, detail: [`add \`${file}\` to \`files\``] })];
    return [];
  });
}

/** A finding for each published namespace with no README at or above its directory, or one the `files` array leaves out. */
function missingNamespaceReadmes(config: PackagingCheckConfig): Finding[] {
  return (config.sources ?? ["src"]).flatMap((dir) =>
    resolveNamespaces(config.exports, [], dir).flatMap((ns) => {
      const readme = namespaceReadmeCandidates(dir, ns).find((file) => existsSync(resolve(config.root, file)));
      if (readme === undefined)
        return [
          createFailure(
            `\`./${ns}\` is published with no README — write \`${dir}/${ns}/README.md\`, or one in a directory containing it below \`${dir}\``,
            { file: `${dir}/${ns}/mod.ts` },
          ),
        ];
      if (!isPacked(readme, config.files))
        return [
          createFailure("the README a published namespace resolves to is left out by the `files` array", {
            file: readme,
            detail: [`add \`${readme}\` to \`files\``],
          }),
        ];
      return [];
    }),
  );
}

/** Each README path that may describe `ns`, nearest first, stopping at its top-level directory below `dir`. */
function namespaceReadmeCandidates(dir: string, ns: string): string[] {
  const candidates: string[] = [];
  for (let current = ns; current !== "."; current = dirname(current)) candidates.push(`${dir}/${current}/README.md`);
  return candidates;
}

/** A finding for each test source a published subpath reaches, naming the library modules that import it. */
function reachedTestSources(reachable: ReadonlySet<string>, importers: ReadonlyMap<string, readonly string[]>): Finding[] {
  return [...reachable]
    .filter((file) => isTestSource(file))
    .map((file) =>
      createFailure("a published subpath reaches this test-only module — library code imports it, and the tarball leaves it out", {
        file,
        detail: [
          `imported by: ${(importers.get(file) ?? []).filter((importer) => reachable.has(importer)).join(", ")}`,
          "move what the library needs into a module without a test suffix, and leave the fixture to the tests",
        ],
      }),
    );
}

/** The package a bare specifier names: its scope and name, without the subpath. @internal */
export function packageOf(specifier: string): string {
  const parts = specifier.split("/");
  return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/");
}

function closureOf(entry: string, imports: ReadonlyMap<string, readonly string[]>): Set<string> {
  const reached = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    queue.push(...(imports.get(file) ?? []));
  }
  return reached;
}

/** A finding for each static value import of an optional peer that a subpath outside `peerSubpaths` loads. */
function eagerPeerImports(config: PackagingCheckConfig, present: ReadonlySet<string>, imports: ReadonlyMap<string, readonly string[]>): Finding[] {
  const peers = new Set(config.optionalPeers ?? []);
  if (peers.size === 0) return [];
  const exempt = new Set(config.peerSubpaths ?? []);
  const sites = new Map<string, { peer: string; line: number }[]>();
  const sitesOf = (file: string) => {
    const cached = sites.get(file);
    if (cached !== undefined) return cached;
    const found = parseStaticImports(readFileSync(resolve(config.root, file), "utf-8"))
      .filter((ref) => ref.kind === "value" && peers.has(packageOf(ref.specifier)))
      .map((ref) => ({ peer: packageOf(ref.specifier), line: ref.line }));
    sites.set(file, found);
    return found;
  };

  const reachedBy = new Map<string, { file: string; peer: string; line: number; subpaths: string[] }>();
  for (const [subpath, value] of Object.entries(config.exports)) {
    if (exempt.has(subpath)) continue;
    // Every condition's source target: a prebuilt `node` bundle carries the static imports of the `types` module it is built from.
    const entries = (typeof value === "string" ? [value] : Object.values(value))
      .map((target) => target.replace(/^\.\//, ""))
      .filter((target) => present.has(target));
    const reached = new Set(entries.flatMap((entry) => [...closureOf(entry, imports)]));
    for (const file of reached) {
      if (isTestSource(file)) continue;
      for (const site of sitesOf(file)) {
        const key = `${file}:${site.line}`;
        const known = reachedBy.get(key) ?? { file, ...site, subpaths: [] };
        known.subpaths.push(subpath);
        reachedBy.set(key, known);
      }
    }
  }

  return [...reachedBy.values()].map(({ file, peer, line, subpaths }) =>
    createFailure(`statically imports the optional peer \`${peer}\`, which \`${subpaths.join("`, `")}\` then loads`, {
      file,
      line,
      detail: [
        "an app importing that subpath then needs the peer installed, though `peerDependenciesMeta` marks it optional",
        "load the peer through a dynamic `import()` behind one door, or list the subpath in `peerSubpaths` if it exists only to use the peer",
      ],
    }),
  );
}

/** Reports every test source a published subpath reaches, every module only a test reaches that the published tarball would still carry, every required file or namespace README it would lack, every `files` negation naming a single file, every script reaching outside the checkout, and a Bun floor off the pinned Bun. @public */
export function checkPackaging(config: PackagingCheckConfig): CheckResult {
  const sources = config.sources ?? ["src"];
  const walked = sources.flatMap((dir) => collectFiles(config.root, dir, (name) => MODULE_EXTENSIONS.some((ext) => name.endsWith(ext))));
  if (walked.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no module`, "packaging");
  const unresolved = unresolvedSourceEntries(config.root, sources);
  if (unresolved.length > 0) return checkResult(unresolved, "");

  const present = new Set(walked);
  const imports = new Map(walked.map((file) => [file, listModuleImports(config.root, file, present)]));

  const reachable = new Set<string>();
  const queue = entryModules(config, present);
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (reachable.has(file)) continue;
    reachable.add(file);
    queue.push(...(imports.get(file) ?? []));
  }

  const importers = new Map<string, string[]>();
  for (const [file, imported] of imports) {
    for (const target of imported) importers.set(target, [...(importers.get(target) ?? []), file]);
  }

  const findings: Finding[] = [
    ...reachedTestSources(reachable, importers),
    ...missingRequired(config),
    ...singleFileNegations(config.files),
    ...outsideScripts(config.scripts ?? {}),
    ...bunFloor(config.packageManager, config.engines),
    ...missingNamespaceReadmes(config),
    ...eagerPeerImports(config, present, imports),
    ...walked
      .filter((file) => !isTestSource(file) && !reachable.has(file) && (importers.get(file) ?? []).length > 0)
      .filter((file) => isPacked(file, config.files))
      .map((file) =>
        createFailure("no published subpath reaches this module — only a test does, and the tarball still carries it", {
          file,
          detail: [
            `imported by: ${(importers.get(file) ?? []).join(", ")}`,
            `rename it \`${deriveFixtureName(file)}\` — the \`files\` array excludes every \`*.fixture.ts\` and nothing else`,
          ],
        }),
      ),
  ];

  return checkResult(findings, `${reachable.size} of ${walked.length} modules are reachable from a published subpath`);
}
