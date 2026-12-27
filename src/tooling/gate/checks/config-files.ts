import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, matchesGlob, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { configExportName } from "../../cli/config-module";
import { stripJsonc } from "../../cli/jsonc";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding, GateTier } from "../types";
import { findClosingBracket, maskSourceComments, blankSourceLiterals, endOfString, isTestSource, findLineAtIndex, listFiles } from "./source-scan";
import { extendedConfigs } from "./tsconfig-extends";
import { expandConfigDir } from "./tsconfig-paths";
import type { ConfigFileCheckOptions, ExportedName } from "./types";

const DEFINE_HELPER = /^define[A-Z]\w*$/;

/** The files tools write into `config/` by default: the release's section digests, the ratchet's budgets, and the comment budget's and unused exports' baselines. @public */
export const CONFIG_STATE_FILES: readonly string[] = [
  "config/changelog-sections.json",
  "config/rules-baseline.json",
  "config/comment-budget-baseline.json",
  "config/unused-exports-baseline.json",
];

/** The directories tools write into `config/` by default: `forge db`'s migrations, schema snapshot and row types, `DB_LAYOUT`'s home. @public */
export const CONFIG_STATE_DIRS: readonly string[] = ["config/db"];

const SIBLING_IMPORT = /(?:from|import)\s*\(?\s*["']\.\/([^"'/]+)["']/g;

const basesDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../config");

// This module ships inside the forge an application installed, so forge's own manifest is that installation's.
const forgeManifestDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

// A path, because `bun lint` reads `extends` as one and never consults `exports`.
/** What `.oxlintrc.json` extends. @public */
// warden-allow forge-peer-file-resolved — written into a consumer's config, which its tool resolves from the project root
export const OXLINT_BASE = "./node_modules/@y-core/forge/src/tooling/config/oxlint.base.json";

// A path, because Bun's runtime transpiler ignores a package `extends` and `bun test` would lose the JSX source.
/** What `tsconfig.json` extends. @public */
// warden-allow forge-peer-file-resolved — written into a consumer's config, which its tool resolves from the project root
export const TSCONFIG_BASE = "./node_modules/@y-core/forge/src/tooling/config/tsconfig.app.json";

// A local `ignorePatterns` replaces the base's rather than adding to it, so the generated trees are stated in each repository.
const LINT_IGNORES = [".forge/**", ".types/**"];

// Everything else the oxlint base sets is inherited; restating it locally would replace the base's value.
const OXLINT_LOCAL_KEYS = new Set(["$schema", "extends", "ignorePatterns", "rules", "overrides"]);

const NODE_SHIM = "@y-core/forge/testing/node";

const nodeShimFile = resolve(dirname(fileURLToPath(import.meta.url)), "../../../testing/node.d.ts");

const BUILD_TIME_TYPES = "@y-core/forge/tooling/build-time";

const buildTimeTypesFile = resolve(dirname(fileURLToPath(import.meta.url)), "../../config/build-time.d.ts");

const WORKER_TSCONFIG = "tsconfig.json";

const NODE_TSCONFIG = "tsconfig.node.json";

const NODE_TSCONFIG_PARENT = "./tsconfig.json";

const CONFIG_TSCONFIG = "tsconfig.config.json";

const CONFIG_PROGRAM_KEYS = new Set(["extends", "include", "compilerOptions"]);

const BUILD_TIME_DIRS = ["config", "scripts"];

const BUILD_TIME_FILES = ["playwright.config.ts"];

const PROGRAM_SOURCE = /\.(?:d\.)?[cm]?tsx?$/;

const IMPLICIT_EXCLUDES = new Set(["node_modules", "bower_components", "jspm_packages"]);

const REFERENCE = /^[ \t]*\/\/\/[ \t]*<reference[ \t]+(types|path)[ \t]*=[ \t]*["']([^"']+)["']/gm;

const SPECIFIER = /\b(?:import|from)\s*\(?\s*["']([^"']+)["']/g;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

interface Statement {
  start: number;
  text: string;
}

function topLevelStatements(source: string): Statement[] {
  const starts: number[] = [];
  let depth = 0;
  for (let i = 0; i < source.length; i++) {
    const char = source[i] ?? "";
    if (depth === 0 && (i === 0 || source[i - 1] === "\n") && /\S/.test(char)) starts.push(i);
    if (char === "'" || char === '"' || char === "`") {
      const end = endOfString(source, i);
      if (end === -1) break;
      i = end - 1;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") depth++;
    else if (char === ")" || char === "]" || char === "}") depth = Math.max(0, depth - 1);
  }
  return starts.map((start, index) => ({ start, text: source.slice(start, starts[index + 1] ?? source.length) }));
}

function importedBindings(text: string): string[] {
  const clause = /^import\s+([\s\S]*?)\s+from\s/.exec(text)?.[1];
  if (clause === undefined || /^type\s/.test(clause)) return [];
  const braced = /\{([\s\S]*)\}/.exec(clause)?.[1];
  const named = (braced ?? "")
    .split(",")
    .map((specifier) => specifier.trim())
    .filter((specifier) => specifier !== "" && !/^type\s/.test(specifier))
    .map((specifier) => specifier.split(/\s+as\s+/).at(-1) ?? specifier);
  const outside = clause.replace(/\{[\s\S]*\}/, "").split(",");
  const unbraced = outside
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => part.replace(/^\*\s+as\s+/, ""));
  return [...named, ...unbraced];
}

const NAMED_EXPORT = /^export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*/;

interface NamedExport {
  start: number;
  name: string;
  body: string;
  firstLine: string;
}

function callsDefineHelper(body: string, bindings: ReadonlySet<string>): string | undefined {
  const callee = /^([A-Za-z_$][\w$]*)\s*\(/.exec(body);
  if (callee === null) return undefined;
  const name = callee[1] ?? "";
  if (!DEFINE_HELPER.test(name) || !bindings.has(name)) return undefined;
  const close = findClosingBracket(body, callee[0].length - 1);
  return close !== -1 && /^[\s;]*$/.test(body.slice(close + 1)) ? name : undefined;
}

function findDefineExport(
  candidates: readonly NamedExport[],
  bindings: ReadonlySet<string>,
): { exported: NamedExport; helper: string } | undefined {
  for (const exported of candidates) {
    const helper = callsDefineHelper(exported.body, bindings);
    if (helper !== undefined) return { exported, helper };
  }
  return undefined;
}

/** The `export const <name> = <define*>(…)` of an imported helper whose `<name>` is the one derived from the helper; whether a loader reads it is not checked. @internal */
export function findLoadedConfigExport(source: string): ExportedName | undefined {
  const masked = blankSourceLiterals(source);
  const statements = topLevelStatements(masked);
  const bindings = new Set(statements.filter(({ text }) => /^import\b/.test(text)).flatMap(({ text }) => importedBindings(text)));
  for (const { start, text } of statements) {
    const named = NAMED_EXPORT.exec(text);
    if (named === null) continue;
    const name = named[1] ?? "";
    const helper = callsDefineHelper(text.slice(named[0].length), bindings);
    if (helper !== undefined && name === configExportName(helper)) return { name, line: findLineAtIndex(masked, start) };
  }
  return undefined;
}

function secondExport(firstLine: string): string {
  return `exports \`${firstLine}\` — a config module's only export is the value its loader reads`;
}

function checkNamedExports(
  file: string,
  candidates: readonly NamedExport[],
  bindings: ReadonlySet<string>,
  line: (index: number) => number,
): Finding[] {
  const found = findDefineExport(candidates, bindings);
  const kept = found?.exported ?? candidates[0];
  if (kept === undefined) return [createFailure("has no named export calling a `define*` helper", { file })];
  return candidates
    .map((candidate) => {
      const at = { file, line: line(candidate.start) };
      if (candidate !== kept) return createFailure(secondExport(candidate.firstLine), at);
      if (found === undefined) return createFailure("named export is not a call to an imported `define*` helper", at);
      const expected = configExportName(found.helper);
      return candidate.name === expected
        ? undefined
        : createFailure(`exports the \`${found.helper}\` call as \`${candidate.name}\` — its loader reads \`${expected}\``, at);
    })
    .filter((finding): finding is Finding => finding !== undefined);
}

function checkConfigFile(root: string, name: string): Finding[] {
  const file = `config/${name}`;
  const raw = readFileSync(join(root, "config", name), "utf-8");
  const source = blankSourceLiterals(raw);
  const findings: Finding[] = [];
  const line = (index: number): number => findLineAtIndex(source, index);
  const at = (index: number): { file: string; line: number } => ({ file, line: line(index) });

  const main = source.indexOf("import.meta.main");
  if (main !== -1) findings.push(createFailure("runs code when executed directly (`import.meta.main`) — a config module only declares", at(main)));

  const bindings = new Set<string>();
  const candidates: NamedExport[] = [];
  for (const { start, text } of topLevelStatements(source)) {
    const named = NAMED_EXPORT.exec(text);
    const firstLine =
      raw
        .slice(start, start + text.length)
        .split("\n")[0]
        ?.trim() ?? "";
    if (/^import\b/.test(text)) {
      for (const binding of importedBindings(text)) bindings.add(binding);
    } else if (/^const\b/.test(text)) {
      continue;
    } else if (/^export\s+default\b/.test(text)) {
      findings.push(createFailure("exports a default — a config module exports its value by name, `export const <name> = define…(…)`", at(start)));
    } else if (named !== null) {
      candidates.push({ start, name: named[1] ?? "", body: text.slice(named[0].length), firstLine });
    } else if (/^export\b/.test(text)) {
      findings.push(createFailure(secondExport(firstLine), at(start)));
    } else {
      const token = /^[A-Za-z_$][\w$]*|^\S/.exec(text)?.[0] ?? "";
      findings.push(
        createFailure(
          `top-level \`${token}\` statement — a config module holds only imports, \`const\` declarations and its one named export`,
          at(start),
        ),
      );
    }
  }

  return [...findings, ...checkNamedExports(file, candidates, bindings, line)];
}

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: Json | undefined): string {
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return Array.isArray(value) ? `[${value.map(canonicalJson).join(",")}]` : JSON.stringify(value ?? null);
}

function readJson(path: string): JsonObject | string {
  try {
    const parsed = JSON.parse(stripJsonc(readFileSync(path, "utf-8"))) as Json;
    return isObject(parsed) ? parsed : "is not a JSON object";
  } catch (error) {
    return `does not parse — ${error instanceof Error ? error.message : String(error)}`;
  }
}

function localConfig(root: string, file: string): { config?: JsonObject; findings: Finding[] } {
  const findings: Finding[] = [];
  const jsonc = file.replace(/\.json$/, ".jsonc");
  if (existsSync(join(root, jsonc)))
    findings.push(createFailure(`name it \`${file}\` — the fleet spells every tool config \`.json\``, { file: jsonc }));
  if (!existsSync(join(root, file))) return { findings: findings.length > 0 ? findings : [createFailure("is missing", { file })] };
  const config = readJson(join(root, file));
  if (typeof config === "string") return { findings: [...findings, createFailure(config, { file })] };
  return { config, findings };
}

function stringsOf(value: Json | undefined): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function missingFrom(local: Json | undefined, required: readonly string[]): string[] {
  const held = new Set(stringsOf(local));
  return required.filter((entry) => !held.has(entry));
}

function overridden(local: Json | undefined, base: Json | undefined): string[] {
  return isObject(local) && isObject(base) ? Object.keys(local).filter((key) => key in base) : [];
}

function baseRuleNames(base: JsonObject): Set<string> {
  // A base `overrides` rule counts too: the linter appends a local `overrides` entry after the base's, and the later entry wins.
  const scoped = Array.isArray(base["overrides"]) ? base["overrides"] : [];
  return new Set(
    [base["rules"], ...scoped.map((entry) => (isObject(entry) ? entry["rules"] : undefined))].flatMap((rules) =>
      isObject(rules) ? Object.keys(rules) : [],
    ),
  );
}

function overriddenInOverrides(local: Json | undefined, base: JsonObject): string[] {
  const named = baseRuleNames(base);
  const entries = Array.isArray(local) ? local : [];
  const rules = entries.flatMap((entry) => (isObject(entry) && isObject(entry["rules"]) ? Object.keys(entry["rules"]) : []));
  return [...new Set(rules.filter((rule) => named.has(rule)))];
}

function checkOxlint(root: string, base: JsonObject): Finding[] {
  const file = ".oxlintrc.json";
  const { config, findings } = localConfig(root, file);
  if (config === undefined) return findings;
  const extended = stringsOf(config["extends"]);
  if (!extended.includes(OXLINT_BASE)) findings.push(createFailure(`does not extend \`${OXLINT_BASE}\``, { file }));
  for (const other of extended.filter((entry) => entry !== OXLINT_BASE)) {
    findings.push(
      createFailure(`extends \`${other}\` beside the base, which can turn the base's rules off — state its rules in this file and drop it`, {
        file,
      }),
    );
  }
  for (const key of Object.keys(config).filter((name) => !OXLINT_LOCAL_KEYS.has(name))) {
    findings.push(createFailure(`sets \`${key}\` — the base states it, and a local value replaces the base's`, { file }));
  }
  for (const rule of overridden(config["rules"], base["rules"])) {
    findings.push(
      createFailure(`overrides the base's \`${rule}\` — a local rule is an addition; a change to a base rule is made in the base`, { file }),
    );
  }
  for (const rule of overriddenInOverrides(config["overrides"], base)) {
    findings.push(
      createFailure(
        `an \`overrides\` entry sets the base's \`${rule}\` — a local override is an addition; a change to a base rule is made in the base`,
        { file },
      ),
    );
  }
  const ignores = missingFrom(config["ignorePatterns"], LINT_IGNORES);
  if (ignores.length > 0)
    findings.push(createFailure(`\`ignorePatterns\` leaves out ${ignores.map((entry) => `\`${entry}\``).join(", ")}`, { file }));
  return findings;
}

function checkOxfmt(root: string, base: JsonObject): Finding[] {
  const file = ".oxfmtrc.json";
  const { config, findings } = localConfig(root, file);
  if (config === undefined) return findings;
  // Key by key, because `bun fmt` ignores `extends`.
  for (const [key, value] of Object.entries(base)) {
    if (key === "ignorePatterns") continue;
    if (canonicalJson(config[key]) !== canonicalJson(value))
      findings.push(createFailure(`\`${key}\` differs from the base's \`${canonicalJson(value)}\``, { file }));
  }
  const ignores = missingFrom(config["ignorePatterns"], stringsOf(base["ignorePatterns"]));
  if (ignores.length > 0)
    findings.push(createFailure(`\`ignorePatterns\` leaves out ${ignores.map((entry) => `\`${entry}\``).join(", ")}`, { file }));
  return findings;
}

function checkTsconfig(root: string, base: JsonObject): Finding[] {
  const file = "tsconfig.json";
  const { config, findings } = localConfig(root, file);
  if (config === undefined) return findings;
  if (config["extends"] !== TSCONFIG_BASE) findings.push(createFailure(`does not extend \`${TSCONFIG_BASE}\``, { file }));
  for (const option of overridden(config["compilerOptions"], base["compilerOptions"])) {
    findings.push(
      createFailure(`overrides the base's \`${option}\` — a local compiler option is an addition; a change to a base one is made in the base`, {
        file,
      }),
    );
  }
  if ("exclude" in config) findings.push(createFailure("has an `exclude` key — `include` is the whole answer", { file }));
  return findings;
}

function checkNodeProgram(root: string): Finding[] {
  const file = NODE_TSCONFIG;
  const { config, findings } = localConfig(root, file);
  if (config === undefined) return findings;
  if (config["extends"] !== NODE_TSCONFIG_PARENT)
    findings.push(
      createFailure("does not extend `./tsconfig.json` — the node program takes the Worker program's options and adds only its `include`", {
        file,
      }),
    );
  if (!("include" in config)) findings.push(createFailure("has no `include` — the node program names the tree it compiles, `tests/`", { file }));
  for (const key of Object.keys(config).filter((name) => name !== "extends" && name !== "include")) {
    findings.push(
      key === "exclude"
        ? createFailure("has an `exclude` key — `include` is the whole answer", { file })
        : createFailure(`sets \`${key}\` — the node program differs from the Worker program in its \`include\` alone`, { file }),
    );
  }
  return findings;
}

function buildTimeTree(path: string): string | undefined {
  if (BUILD_TIME_FILES.includes(path)) return path;
  const dir = BUILD_TIME_DIRS.find((name) => path.startsWith(`${name}/`));
  return dir === undefined ? undefined : `${dir}/`;
}

function buildTimeSources(root: string): string[] {
  const nested = BUILD_TIME_DIRS.flatMap((dir) =>
    walkTree(`${root.split(sep).join("/")}/${dir}`)
      .filter((path) => path.endsWith(".ts"))
      .map((path) => relative(root, path).split(sep).join("/"))
      .sort(),
  );
  return [...nested, ...BUILD_TIME_FILES.filter((file) => existsSync(join(root, file)))];
}

function checkConfigProgramShape(config: JsonObject, file: string): Finding[] {
  const findings: Finding[] = [];
  if (config["extends"] !== NODE_TSCONFIG_PARENT)
    findings.push(
      createFailure(
        "does not extend `./tsconfig.json` — the build-time program takes the Worker program's options and adds only its `types` and `include`",
        { file },
      ),
    );
  if (!("include" in config))
    findings.push(
      createFailure("has no `include` — the build-time program names the trees it compiles, `config/`, `scripts/` and `playwright.config.ts`", {
        file,
      }),
    );
  for (const key of Object.keys(config).filter((name) => !CONFIG_PROGRAM_KEYS.has(name))) {
    findings.push(
      key === "exclude"
        ? createFailure("has an `exclude` key — `include` is the whole answer", { file })
        : createFailure(`sets \`${key}\` — the build-time program differs from the Worker program in its \`types\` and \`include\` alone`, {
            file,
          }),
    );
  }
  if (canonicalJson(config["compilerOptions"]) !== canonicalJson({ types: [BUILD_TIME_TYPES] }))
    findings.push(
      createFailure(
        `\`compilerOptions\` is not exactly \`{ "types": ["${BUILD_TIME_TYPES}"] }\` — the build-time program adds the build-time globals and nothing else`,
        { file },
      ),
    );
  return findings;
}

function checkConfigProgramScope(root: string, config: JsonObject, file: string): Finding[] {
  const included = new Set(
    stringsOf(config["include"]).flatMap((pattern) =>
      includedFiles(root, expandConfigDir(root, pattern)).map((path) => relative(root, path).split(sep).join("/")),
    ),
  );
  const left = buildTimeSources(root).filter((path) => !included.has(path));
  const reached = [...new Set([...included].map((path) => path.split("/")[0] ?? "").filter((top) => top === "src" || top === "tests"))].sort();
  return [
    ...left.map((path) =>
      createFailure(`its \`include\` leaves out \`${path}\` — Bun and Playwright load it untyped, so only this program compiles it`, { file }),
    ),
    ...reached.map((tree) =>
      createFailure(
        `its \`include\` reaches \`${tree}/\` — the Worker and node programs compile it; this program reaches it only through imports`,
        { file },
      ),
    ),
  ];
}

function checkConfigProgram(root: string): Finding[] {
  const file = CONFIG_TSCONFIG;
  const { config, findings } = localConfig(root, file);
  if (config === undefined) return findings;
  return [...findings, ...checkConfigProgramShape(config, file), ...checkConfigProgramScope(root, config, file)];
}

function coveredBuildTimeTrees(root: string, paths: readonly string[]): string[] {
  const trees = paths.map((path) => buildTimeTree(relative(root, path).split(sep).join("/"))).filter((tree): tree is string => tree !== undefined);
  return [...new Set(trees)].sort();
}

function programSelection(path: string): { by: string; files: string[] }[] {
  if (!existsSync(path) || typeof readJson(path) === "string") return [];
  const patterns = programPatterns(path);
  if (patterns === undefined) return [{ by: "with no `include`, it", files: includedFiles(dirname(path), "**/*") }];
  return [
    { by: "its `include`", files: patterns.include.flatMap((pattern) => includedFiles(patterns.dir, pattern)) },
    { by: "its `files`", files: patterns.files.map((file) => resolve(patterns.dir, file)).filter(isProgramFile) },
  ];
}

function checkBuildTimeTreesOutside(root: string): Finding[] {
  return [WORKER_TSCONFIG, NODE_TSCONFIG].flatMap((file) =>
    programSelection(resolve(root, file)).flatMap(({ by, files }) =>
      coveredBuildTimeTrees(root, files).map((tree) =>
        createFailure(`${by} covers \`${tree}\` — build-time code is compiled by \`${CONFIG_TSCONFIG}\`, apart from this program's`, { file }),
      ),
    ),
  );
}

const MANIFEST = "package.json";

const GATE_SCRIPTS: readonly { name: string; was?: string; tier: GateTier; runs: string }[] = [
  { name: "verify:edit", was: "verify:static", tier: "static", runs: "it is the check run while writing" },
  { name: "verify:review", was: "verify:unit", tier: "unit", runs: "it is the check run before review" },
  { name: "verify:commit", tier: "runtime", runs: "it is the gate run before a commit is approved" },
  {
    name: "verify:push",
    was: "verify:scheduled",
    tier: "scheduled",
    runs: "the push hook looks for it, and the release and the daily cron run it",
  },
];

const TOOLCHAIN_PINS = ["@playwright/test"];

const BUNFIG = "bunfig.toml";

const MIN_RELEASE_AGE_SECONDS = 259_200;

function readManifest(dir: string): JsonObject | string | undefined {
  const path = join(dir, MANIFEST);
  return existsSync(path) ? readJson(path) : undefined;
}

function entriesOf(value: Json | undefined): JsonObject {
  return isObject(value) ? value : {};
}

function checkGateScripts(manifest: JsonObject): Finding[] {
  const scripts = entriesOf(manifest["scripts"]);
  return GATE_SCRIPTS.flatMap(({ name, was, tier, runs }) => {
    const fail = (message: string): Finding => createFailure(message, { file: MANIFEST });
    const command = scripts[name];
    if (was !== undefined && scripts[was] !== undefined) {
      const fix = command === undefined ? `rename it to \`${name}\`` : `remove it, because \`${name}\` replaces it`;
      return [fail(`\`scripts\` still has \`${was}\` — ${fix}`)];
    }
    if (command === undefined) return [fail(`\`scripts\` has no \`${name}\` — ${runs}`)];
    if (typeof command === "string" && new RegExp(`--tier[\\s=]+${tier}\\b`).test(command)) return [];
    return [fail(`\`${name}\` does not run the gate with \`--tier ${tier}\``)];
  });
}

function devPins(manifest: JsonObject): JsonObject {
  return entriesOf(manifest["devDependencies"]);
}

function checkFleetPins(manifest: JsonObject, forgeDir: string): Finding[] {
  const forge = readManifest(forgeDir);
  if (!isObject(forge)) return [];
  const fleet = devPins(forge);
  const local = devPins(manifest);
  const findings = TOOLCHAIN_PINS.filter((name) => fleet[name] !== undefined && local[name] !== undefined && local[name] !== fleet[name]).map(
    (name) => createFailure(`pins \`${name}\` at \`${String(local[name])}\`, where forge pins \`${String(fleet[name])}\``, { file: MANIFEST }),
  );
  const bun = forge["packageManager"];
  if (typeof bun === "string" && manifest["packageManager"] !== bun)
    findings.push(
      createFailure(`\`packageManager\` is \`${String(manifest["packageManager"])}\`, where forge's is \`${bun}\``, { file: MANIFEST }),
    );
  return findings;
}

function releaseAge(text: string): number | undefined {
  let install = false;
  for (const line of text.split("\n")) {
    const header = /^\s*\[([^\]]+)\]/.exec(line);
    if (header !== null) install = header[1]?.trim() === "install";
    const value = install ? /^\s*minimumReleaseAge\s*=\s*([\d_]+)\s*(?:#.*)?$/.exec(line) : null;
    if (value?.[1] !== undefined) return Number(value[1].replaceAll("_", ""));
  }
  return undefined;
}

function checkReleaseAge(root: string): Finding[] {
  const path = join(root, BUNFIG);
  const age = existsSync(path) ? releaseAge(readFileSync(path, "utf-8")) : undefined;
  if (age === undefined)
    return [
      createFailure(`sets no \`[install] minimumReleaseAge\` — set it to at least \`${MIN_RELEASE_AGE_SECONDS}\` (three days)`, { file: BUNFIG }),
    ];
  if (age >= MIN_RELEASE_AGE_SECONDS) return [];
  return [
    createFailure(`sets \`minimumReleaseAge\` to \`${age}\` — the fleet's floor is \`${MIN_RELEASE_AGE_SECONDS}\` (three days)`, { file: BUNFIG }),
  ];
}

function checkManifest(root: string, baseline: boolean): Finding[] {
  const manifest = readManifest(root);
  if (manifest === undefined) return [];
  if (typeof manifest === "string") return [createFailure(manifest, { file: MANIFEST })];
  return [...checkGateScripts(manifest), ...(baseline ? [...checkFleetPins(manifest, forgeManifestDir), ...checkReleaseAge(root)] : [])];
}

function declaredTypes(path: string, seen: Set<string> = new Set()): Json | undefined {
  if (seen.has(path) || !existsSync(path)) return undefined;
  seen.add(path);
  const config = readJson(path);
  if (typeof config === "string") return undefined;
  const types = entriesOf(config["compilerOptions"])["types"];
  if (types !== undefined) return types;
  for (const parent of extendedConfigs(dirname(path), config["extends"]).toReversed()) {
    const inherited = declaredTypes(parent, seen);
    if (inherited !== undefined) return inherited;
  }
  return undefined;
}

function checkAmbientTypes(root: string): Finding[] {
  const files = readdirSync(root)
    .filter((name) => /^tsconfig(?:\.[\w-]+)*\.json$/.test(name))
    .sort();
  return files.flatMap((file) => {
    const types = declaredTypes(resolve(root, file));
    if (Array.isArray(types) && types.length === 0) return [];
    const what =
      types === undefined
        ? "sets no `compilerOptions.types`, so every installed `@types/*` is included"
        : `sets \`types\` to \`${canonicalJson(types)}\``;
    return [createFailure(`${what} — a library's compiler includes no ambient type package, so set it to \`[]\``, { file })];
  });
}

/** Holds `.oxlintrc.json`, `.oxfmtrc.json` and `tsconfig.json` to forge's bases, `tsconfig.node.json` to extending `tsconfig.json` with an `include` of its own and nothing else, and `tsconfig.config.json` to extending it with the build-time `types` and an `include` covering `config/`, `scripts/` and `playwright.config.ts`, which neither other program covers: each extends its base, and every local entry is an addition. @public */
export function checkConfigBaseline(root: string): CheckResult {
  const base = (name: string): JsonObject => readJson(join(basesDir, name)) as JsonObject;
  const findings = [
    ...checkOxlint(root, base("oxlint.base.json")),
    ...checkOxfmt(root, base("oxfmt.base.json")),
    ...checkTsconfig(root, base("tsconfig.app.json")),
    ...checkNodeProgram(root),
    ...checkConfigProgram(root),
    ...checkBuildTimeTreesOutside(root),
  ];
  return createCheckResult(findings, "5 tool configs held to forge's bases");
}

const MARKDOWN_IGNORE = "**/*.md";

function checkMarkdownIgnored(root: string): Finding[] {
  const file = ".oxfmtrc.json";
  const { config, findings } = localConfig(root, file);
  if (config === undefined) return findings;
  if (stringsOf(config["ignorePatterns"]).includes(MARKDOWN_IGNORE)) return findings;
  return [
    ...findings,
    createFailure(
      `\`ignorePatterns\` leaves out \`${MARKDOWN_IGNORE}\` while the table runs \`validate-markdown\` — the formatter and the check would own the same bytes`,
      { file },
    ),
  ];
}

const PLAYWRIGHT_CONFIG = "playwright.config.ts";

function checkPlaywrightImports(root: string, nodeSubpaths: readonly string[]): Finding[] {
  const path = join(root, PLAYWRIGHT_CONFIG);
  if (!existsSync(path)) return [];
  const source = readFileSync(path, "utf-8");
  const subpaths = nodeSubpaths.map((subpath) => subpath.replace(/^\.\//, ""));
  const reachesNodeSubpath = (specifier: string): boolean =>
    specifier.startsWith("@y-core/forge")
      ? subpaths.some((subpath) => specifier === `@y-core/forge/${subpath}`)
      : !specifier.startsWith("./src/") || subpaths.some((subpath) => specifier.startsWith(`./src/${subpath}/`));
  return [...maskSourceComments(source).matchAll(/(?:from\s+|import\s*\(\s*|\bimport\s+)["']([^"']+)["']/g)]
    .filter((match) => !reachesNodeSubpath(match[1] ?? ""))
    .map((match) =>
      createFailure(
        `imports \`${match[1] ?? ""}\`, which no \`forge.node\` subpath covers — node loads this file and cannot strip a \`.ts\` under \`node_modules\``,
        { file: PLAYWRIGHT_CONFIG, line: findLineAtIndex(source, match.index) },
      ),
    );
}

interface ProgramPatterns {
  dir: string;
  include: string[];
  files: string[];
}

/** The `include` and `files` a tsconfig states, or the last base it extends that states either, resolved against `dir`; a `${configDir}` in one is already the program's own directory. @internal */
export function programPatterns(path: string, programDir: string = dirname(path), seen: Set<string> = new Set()): ProgramPatterns | undefined {
  if (seen.has(path) || !existsSync(path)) return undefined;
  seen.add(path);
  const config = readJson(path);
  if (typeof config === "string") return undefined;
  if ("include" in config || "files" in config) {
    const patternsOf = (key: string): string[] => stringsOf(config[key]).map((pattern) => expandConfigDir(programDir, pattern));
    return { dir: dirname(path), include: patternsOf("include"), files: patternsOf("files") };
  }
  for (const parent of extendedConfigs(dirname(path), config["extends"]).toReversed()) {
    const inherited = programPatterns(parent, programDir, seen);
    if (inherited !== undefined) return inherited;
  }
  return undefined;
}

function isProgramFile(path: string): boolean {
  return PROGRAM_SOURCE.test(path) && existsSync(path) && statSync(path).isFile();
}

function walkTree(dir: string): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || IMPLICIT_EXCLUDES.has(entry.name)) return [];
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return walkTree(path);
    return entry.isFile() ? [path] : [];
  });
}

function includedFiles(dir: string, pattern: string): string[] {
  const absolute = resolve(dir, pattern).split(sep).join("/");
  const glob = /[*?.]/.test(absolute.split("/").at(-1) ?? "") ? absolute : `${absolute}/**/*`;
  const segments = glob.split("/");
  const firstWildcard = segments.findIndex((segment) => /[*?]/.test(segment));
  if (firstWildcard === -1) return isProgramFile(glob) ? [glob] : [];
  return walkTree(segments.slice(0, firstWildcard).join("/")).filter((file) => PROGRAM_SOURCE.test(file) && matchesGlob(file, glob));
}

function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}

function isNodeShimFile(path: string): boolean {
  return realPath(path) === realPath(nodeShimFile);
}

function isBuildTimeTypesFile(path: string): boolean {
  return realPath(path) === realPath(buildTimeTypesFile);
}

function shimFileName(path: string): string | undefined {
  if (isNodeShimFile(path)) return NODE_SHIM;
  return isBuildTimeTypesFile(path) ? BUILD_TIME_TYPES : undefined;
}

const WORKER_BANNED_TYPES = [NODE_SHIM, BUILD_TIME_TYPES];

function resolvedSource(target: string): string | undefined {
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    `${target}.d.ts`,
    target.replace(/\.js$/, ".ts"),
    target.replace(/\.jsx?$/, ".tsx"),
    join(target, "index.ts"),
    join(target, "index.tsx"),
    join(target, "index.d.ts"),
  ];
  return candidates.find(isProgramFile);
}

function linkedFiles(file: string): string[] {
  const source = readFileSync(file, "utf-8");
  const specifiers = [...maskSourceComments(source).matchAll(SPECIFIER)]
    .map((match) => match[1] ?? "")
    .filter((specifier) => specifier.startsWith("./") || specifier.startsWith("../"));
  const paths = [...source.matchAll(REFERENCE)].filter((match) => match[1] === "path").map((match) => match[2] ?? "");
  return [...specifiers, ...paths].flatMap((target) => {
    const resolved = resolvedSource(resolve(dirname(file), target));
    return resolved === undefined || shimFileName(resolved) !== undefined ? [] : [resolved];
  });
}

function followedFiles(root: string, start: readonly string[]): string[] {
  const reached = new Set(start);
  const queue = [...reached];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const target of linkedFiles(file)) {
      const path = relative(root, target);
      if (reached.has(target) || path.startsWith("..") || path.split(sep).includes("node_modules")) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return [...reached];
}

function programFiles(root: string, program: string): string[] {
  const patterns = programPatterns(program) ?? { dir: dirname(program), include: ["**/*"], files: [] };
  const included = [
    ...patterns.include.flatMap((pattern) => includedFiles(patterns.dir, pattern)),
    ...patterns.files.map((file) => resolve(patterns.dir, file)).filter(isProgramFile),
  ];
  return followedFiles(root, included)
    .map((file) => relative(root, file).split(sep).join("/"))
    .sort();
}

function shimReferences(source: string, file: string): { line: number; shim: string }[] {
  const found: { line: number; shim: string }[] = [];
  for (const match of source.matchAll(REFERENCE)) {
    const target = match[2] ?? "";
    const shim = match[1] === "types" ? WORKER_BANNED_TYPES.find((name) => name === target) : shimFileName(resolve(dirname(file), target));
    if (shim !== undefined) found.push({ line: findLineAtIndex(source, match.index), shim });
  }
  const code = maskSourceComments(source);
  for (const match of code.matchAll(SPECIFIER)) {
    const shim = WORKER_BANNED_TYPES.find((name) => name === match[1]);
    if (shim !== undefined) found.push({ line: findLineAtIndex(code, match.index), shim });
  }
  return found.sort((a, b) => a.line - b.line);
}

function bannedTypesFinding(shim: string, program: string): Finding {
  return shim === NODE_SHIM
    ? createFailure(
        `lists \`${NODE_SHIM}\` in \`types\`, so every file it compiles sees the node modules — reference the shim from the node program instead`,
        { file: program },
      )
    : createFailure(
        `lists \`${BUILD_TIME_TYPES}\` in \`types\`, so every file it compiles sees node's globals — only \`${CONFIG_TSCONFIG}\` names it`,
        { file: program },
      );
}

function referenceFinding(shim: string, program: string, at: { file: string; line: number }): Finding {
  return shim === NODE_SHIM
    ? createFailure(
        `references \`${NODE_SHIM}\`, and \`${program}\` compiles it with the Worker files, where \`node:*\` would then typecheck — reference it from a file only the node program compiles`,
        at,
      )
    : createFailure(
        `references \`${BUILD_TIME_TYPES}\`, and \`${program}\` compiles it with the Worker files, where node's globals would then typecheck — only \`${CONFIG_TSCONFIG}\` names it`,
        at,
      );
}

function checkWorkerProgram(root: string, program: string, defaulted: boolean): Finding[] {
  const path = resolve(root, program);
  if (!existsSync(path)) return defaulted ? [] : [createFailure("is missing — `workerPrograms` names it", { file: program })];
  const config = readJson(path);
  if (typeof config === "string") return defaulted ? [] : [createFailure(config, { file: program })];
  const findings: Finding[] = [];
  const types = declaredTypes(path);
  for (const shim of WORKER_BANNED_TYPES) if (Array.isArray(types) && types.includes(shim)) findings.push(bannedTypesFinding(shim, program));
  for (const file of programFiles(root, path)) {
    for (const { line, shim } of shimReferences(readFileSync(join(root, file), "utf-8"), join(root, file))) {
      findings.push(referenceFinding(shim, program, { file, line }));
    }
  }
  return findings;
}

function importedModules(dir: string, entries: readonly string[], present: ReadonlySet<string>): Set<string> {
  const reached = new Set<string>();
  const queue = [...entries];
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (!name.endsWith(".ts")) continue;
    for (const match of readFileSync(join(dir, name), "utf-8").matchAll(SIBLING_IMPORT)) {
      const specifier = match[1] ?? "";
      const target = [specifier, `${specifier}.ts`].find((candidate) => present.has(candidate));
      if (target === undefined || reached.has(target)) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return reached;
}

function checkConfigScope(root: string, stateFiles: readonly string[], stateDirs: readonly string[]): Finding[] {
  const dir = join(root, "config");
  const listed = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = listed.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const present = new Set(files);
  const imported = importedModules(
    dir,
    files.filter((name) => name.endsWith(".config.ts")),
    present,
  );
  const declared = new Set(stateFiles);
  const declaredDirs = new Set(stateDirs.map((path) => path.replace(/\/+$/, "")));
  const findings: Finding[] = listed
    .filter((entry) => entry.isDirectory() && !declaredDirs.has(`config/${entry.name}`))
    .map((entry) =>
      createFailure("is a directory no tool is declared to write — move what it holds to the code it serves, or declare it in `stateDirs`", {
        file: `config/${entry.name}`,
      }),
    );
  for (const name of files) {
    const file = `config/${name}`;
    if (isTestSource(name)) {
      findings.push(createFailure("is a test — a config gets no test; test the code that reads it, beside that code", { file }));
      continue;
    }
    if (!name.endsWith(".ts")) {
      if (!declared.has(file) && !imported.has(name))
        findings.push(
          createFailure("is neither a module a `*.config.ts` imports nor a declared state file — move it, or declare it in `stateFiles`", { file }),
        );
      continue;
    }
    if (name.endsWith(".config.ts")) continue;
    const source = blankSourceLiterals(readFileSync(join(dir, name), "utf-8"));
    const main = source.indexOf("import.meta.main");
    if (main !== -1)
      findings.push(
        createFailure("runs code when executed directly (`import.meta.main`) — a script belongs beside the code it serves", {
          file,
          line: findLineAtIndex(source, main),
        }),
      );
    else if (!imported.has(name))
      findings.push(createFailure("is a module no `*.config.ts` imports — fold it into the code that uses it, or delete it", { file }));
  }
  return findings;
}

/** Holds `config/`, the tool configs, the manifest's scripts and pins and the Worker tsconfigs to the fleet's configuration rules. @public */
export function checkConfigFiles(config: ConfigFileCheckOptions): CheckResult {
  const files = listFiles(join(config.root, "config"), (name) => name.endsWith(".config.ts"));
  if (files.length === 0) return createEmptyScanResult("`config/` holds no `*.config.ts` module", "config-files");
  const findings = [
    ...files.flatMap((name) => checkConfigFile(config.root, name)),
    ...checkConfigScope(config.root, config.stateFiles ?? CONFIG_STATE_FILES, config.stateDirs ?? CONFIG_STATE_DIRS),
    ...(config.markdown === true ? checkMarkdownIgnored(config.root) : []),
    ...(config.nodeSubpaths === undefined ? [] : checkPlaywrightImports(config.root, config.nodeSubpaths)),
    ...checkManifest(config.root, config.baseline === true),
  ];
  const defaulted = config.workerPrograms === undefined;
  const programs = config.workerPrograms ?? (config.baseline === true ? ["tsconfig.json"] : []);
  const programFindings = programs.flatMap((program) => checkWorkerProgram(config.root, program, defaulted));
  if (config.baseline !== true)
    return createCheckResult([...findings, ...checkAmbientTypes(config.root), ...programFindings], `${files.length} config module(s)`);
  return createCheckResult(
    [...findings, ...checkConfigBaseline(config.root).findings, ...programFindings],
    `${files.length} config module(s) and the tool configs`,
  );
}
