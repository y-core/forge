import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import type { EsbuildModule } from "../../assets/types";
import { checkResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { listModuleImports } from "./packaging";
import { collectFiles } from "./source-scan";
import type { BundleCheckConfig, ExportsMap, NodeBundle, NodeExportsCheckConfig, NodeManifest } from "./types";

/** The verb that regenerates every bundle, named in each one's banner and in its drift finding. @internal */
export const BUNDLE_FIXER = "bun run gen:bundles";

// A specifier the compiler cannot read keeps the optional peer out of a consumer's type-check.
const ESBUILD = "esbuild";
const NODE_BUNDLE_CONDITION = "forge-node-bundle";

/** Whether `esbuild` can be resolved — a bundle cannot be rebuilt without it, and it is an optional peer. @public */
export function hasEsbuild(): boolean {
  try {
    import.meta.resolve(ESBUILD);
    return true;
  } catch {
    return false;
  }
}

/** Imports the optional `esbuild` peer, rejecting when it is not installed. @internal */
export async function importEsbuild(): Promise<EsbuildModule> {
  return (await import(ESBUILD)) as EsbuildModule;
}

/** Bundles an entry into the single self-contained ES module node loads. @public */
export async function bundleSource(config: BundleCheckConfig): Promise<string> {
  const esbuild = await importEsbuild();
  const result = await esbuild.build({
    entryPoints: [resolve(config.root, config.entry)],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    conditions: [NODE_BUNDLE_CONDITION],
    write: false,
    // Node refuses to strip types under `node_modules`, so a consumer can only load a plain `.mjs`.
    // The banner is what tells a reader of that file not to edit it.
    banner: { js: `// Generated from ${config.entry} by \`${config.fixer}\` — do not edit.` },
  });
  return result.outputFiles?.[0]?.text ?? "";
}

/** Rebuilds a bundle and reports any drift from the committed copy. @public */
export async function checkBundle(config: BundleCheckConfig): Promise<CheckResult> {
  const expected = await bundleSource(config);
  const path = resolve(config.root, config.bundle);

  let actual: string;
  try {
    actual = readFileSync(path, "utf-8");
  } catch {
    return checkResult([createFailure("the committed bundle is missing", { file: config.bundle, detail: [`run \`${config.fixer}\``] })], "");
  }

  if (actual === expected) return checkResult([], `${config.bundle} matches a fresh bundle of ${config.entry}`);

  return checkResult(
    [
      createFailure("the committed bundle no longer matches its source", {
        file: config.bundle,
        detail: [
          `\`${config.entry}\` now bundles to something else — a source edit, an \`esbuild\` release, or a hand edit to the generated file`,
          `run \`${config.fixer}\` and review the diff before committing it`,
        ],
      }),
    ],
    "",
  );
}

/** Writes a fresh bundle over the committed one. @public */
export async function writeBundle(config: BundleCheckConfig): Promise<void> {
  writeFileSync(resolve(config.root, config.bundle), await bundleSource(config), "utf-8");
}

/** Regenerates each of `bundles` under `root`, through `write` so a test can record the calls. @internal */
export async function writeBundles(
  root: string,
  bundles: readonly NodeBundle[],
  write: (config: BundleCheckConfig) => Promise<void> = writeBundle,
): Promise<void> {
  for (const { entry, bundle } of bundles) {
    await write({ root, entry, bundle, fixer: BUNDLE_FIXER });
    console.log(`wrote ${bundle}`);
  }
}

function nodeTarget(target: ExportsMap[string]): string | undefined {
  return typeof target === "string" ? target : (target.node ?? target.import);
}

/** The `types` source and node bundle of an export shaped as Node needs it, or `undefined` for any other shape. */
function bundlePair(target: ExportsMap[string] | undefined): { entry: string; bundle: string } | undefined {
  if (target === undefined || typeof target === "string") return undefined;
  const { types } = target;
  const bundle = nodeTarget(target);
  if (types?.endsWith(".ts") !== true || bundle?.endsWith(".mjs") !== true) return undefined;
  return { entry: types.replace(/^\.\//, ""), bundle: bundle.replace(/^\.\//, "") };
}

/** Every file the entry reaches through relative imports, itself included. */
function importClosure(root: string, entry: string, present: ReadonlySet<string>): string[] {
  const seen = new Set([entry]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const next of listModuleImports(root, file, present)) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return [...seen].sort();
}

/** The bundle rows a manifest's `forge.node` declaration implies, each watching the module graph it is built from. @public */
export function listNodeBundles(root: string, manifest: NodeManifest): NodeBundle[] {
  const present = new Map<string, ReadonlySet<string>>();
  const sources = (entry: string): ReadonlySet<string> => {
    const dir = entry.slice(0, entry.indexOf("/"));
    const cached = present.get(dir) ?? new Set(collectFiles(root, dir, (name) => name.endsWith(".ts") || name.endsWith(".tsx")));
    present.set(dir, cached);
    return cached;
  };
  return (manifest.forge?.node ?? []).flatMap((subpath) => {
    const pair = bundlePair(manifest.exports[subpath]);
    if (pair === undefined) return [];
    return [
      {
        label: `validate-${subpath.replace(/^\.\//, "").replaceAll("/", "-")}-bundle`,
        ...pair,
        watches: [...importClosure(root, pair.entry, sources(pair.entry)), pair.bundle],
      },
    ];
  });
}

// Bun matches `node` as well as `bun`, and every resolver takes the first key that matches.
const SOURCE_BEFORE_NODE = ["workerd", "bun"] as const;

/** The finding for a `node` bundle whose export lets a Worker or Bun reach it, or none. */
function sourceConditionFinding(subpath: string, target: Exclude<ExportsMap[string], string>): Finding[] {
  const keys = Object.keys(target);
  const at = (condition: string) => keys.indexOf(condition);
  const misplaced = [
    ...SOURCE_BEFORE_NODE.filter((condition) => target[condition] !== target.types || at(condition) > at("node")),
    ...(target.import !== target.types || at("import") < at("node") ? ["import"] : []),
  ];
  if (misplaced.length === 0) return [];
  return [
    createFailure(`\`${subpath}\` points \`node\` at a bundle but \`${misplaced.join("`, `")}\` does not keep its runtime on the \`.ts\` source`, {
      file: "package.json",
      detail: [
        "wrangler matches `workerd`, Bun matches `bun` and `node`, and each takes the first key that matches",
        `give it \`{ "types", "workerd", "bun", "node", "import" }\` in that order, every one but \`node\` naming the \`types\` file`,
      ],
    }),
  ];
}

/** The finding for one `forge.node` subpath, or none when its export already points Node at a bundle. */
function nodeExportFinding(subpath: string, target: ExportsMap[string] | undefined, fixer: string): Finding[] {
  if (target === undefined)
    return [
      createFailure(`\`${subpath}\` is listed under \`forge.node\` but is not an export`, {
        file: "package.json",
        detail: [`add the export, or drop \`${subpath}\` from \`forge.node\``],
      }),
    ];
  if (bundlePair(target) !== undefined)
    return typeof target === "string" || target.node === undefined ? [] : sourceConditionFinding(subpath, target);
  if (nodeTarget(target)?.endsWith(".mjs") === true)
    return [
      createFailure(`\`${subpath}\` points \`import\` at a \`.mjs\` but has no \`.ts\` \`types\` condition to build it from`, {
        file: "package.json",
        detail: [`add \`"types": "<entry>.ts"\` beside its \`import\`, then run \`${fixer}\``],
      }),
    ];
  return [
    createFailure(`\`${subpath}\` is imported by Node but its export does not point \`import\` at a generated \`.mjs\``, {
      file: "package.json",
      detail: [
        "Node refuses to strip types under `node_modules`, so a consumer cannot load a `.ts` target",
        `give it \`{ "types": "<entry>.ts", "import": "<entry>.node.mjs" }\`, then run \`${fixer}\``,
      ],
    }),
  ];
}

/** Checks every `forge.node` export points `import` at a generated `.mjs`, and every `.mjs` export is listed there. @public */
export function checkNodeExports(config: NodeExportsCheckConfig): CheckResult {
  const listed = config.node.flatMap((subpath) => nodeExportFinding(subpath, config.exports[subpath], config.fixer));
  const unlisted = Object.entries(config.exports)
    .filter(([subpath, target]) => nodeTarget(target)?.endsWith(".mjs") === true && !config.node.includes(subpath))
    .map(([subpath]) =>
      createFailure(`\`${subpath}\` exports a \`.mjs\` bundle but is not listed under \`forge.node\``, {
        file: "package.json",
        detail: [`add \`${subpath}\` to \`forge.node\` so \`${config.fixer}\` regenerates it and the gate checks it`],
      }),
    );
  return checkResult([...listed, ...unlisted], "every `forge.node` export points `import` at a generated `.mjs`");
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../../../..");
  await writeBundles(root, listNodeBundles(root, JSON.parse(readFileSync(resolve(root, "package.json"), "utf-8")) as NodeManifest));
}
