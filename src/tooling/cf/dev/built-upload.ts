import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import type { DeployHazard } from "../types";
import type { BuiltBundle, UploadSettings } from "./types";

const UPLOAD_RULE = "forge-cf-uploads-the-judged-build";

interface ModuleRule {
  readonly type: string;
  readonly globs: readonly string[];
  readonly fallthrough?: boolean;
}

// Wrangler's own defaults, which it reads after the config's rules.
const DEFAULT_RULES: readonly ModuleRule[] = [
  { type: "Text", globs: ["**/*.txt", "**/*.html", "**/*.sql"] },
  { type: "Data", globs: ["**/*.bin"] },
  { type: "CompiledWasm", globs: ["**/*.wasm", "**/*.wasm?module"] },
];

const RULE_BY_MIME: Readonly<Record<string, string>> = {
  "application/javascript+module": "ESModule",
  "application/javascript": "CommonJS",
  "application/wasm": "CompiledWasm",
  "application/octet-stream": "Data",
  "text/plain": "Text",
};

const SOURCE_MAP_MIME = "application/source-map";
// Workers Sites' asset list, which wrangler adds to an unbundled upload as it does to a bundled one.
const SITES_MANIFEST = "__STATIC_CONTENT_MANIFEST";

const SOURCE_MAP_LINK = "//# sourceMappingURL=";

const uploadHazard = (message: string, detail: readonly string[]): DeployHazard => ({ message, detail, rule: UPLOAD_RULE });

/** The hazard of a `base_dir`, which would point the upload at the source tree. @internal */
export function baseDirHazards(file: string, baseDir: unknown): DeployHazard[] {
  if (baseDir === undefined) return [];
  return [
    {
      file,
      rule: UPLOAD_RULE,
      message: "`base_dir` makes wrangler look for the Worker's modules in the source tree, not in the build forge judged",
      detail: ["remove `base_dir`, which the upload of a judged build cannot honor"],
    },
  ];
}

/** Creates the directory one build is kept in, inside the app so its source maps keep the app's own paths. @internal */
export function createBuiltBundle(projectRoot: string): BuiltBundle {
  const parent = join(projectRoot, ".wrangler", "tmp");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "forge-cf-deploy-"));
  return { dir, outdir: join(dir, "bundle"), metafile: join(dir, "bundle-meta.json"), form: join(dir, "upload.form") };
}

/** Removes a kept build and everything beside it. @internal */
export function removeBuiltBundle(built: BuiltBundle): void {
  rmSync(built.dir, { recursive: true, force: true });
}

function isModuleRule(value: unknown): value is ModuleRule {
  const rule = value as Partial<ModuleRule> | null;
  return typeof rule === "object" && rule !== null && typeof rule.type === "string" && Array.isArray(rule.globs);
}

function effectiveRules(configured: unknown): ModuleRule[] {
  // Wrangler drops a type's later rules once one of them lacks `fallthrough: true`.
  const closed = new Set<string>();
  return [...(Array.isArray(configured) ? configured.filter(isModuleRule) : []), ...DEFAULT_RULES].filter((rule) => {
    if (closed.has(rule.type)) return false;
    if (rule.fallthrough !== true) closed.add(rule.type);
    return true;
  });
}

function globPattern(glob: string): RegExp {
  // Wrangler's glob library reads only `*` and `**`, so `?`, `[` and `{` are literal, unlike in `matchesGlob`.
  const source = glob.replace(/((?<=^|\/)\*{2,}(?:\/|$))|\*+|[\\^$.+?()[\]{}|]/g, (token, globstar: string | undefined) => {
    if (globstar !== undefined) return "(?:[^/]*(?:/|$))*";
    return token.startsWith("*") ? "[^/]*" : `\\${token}`;
  });
  return new RegExp(`^${source}$`);
}

interface BuiltForm {
  readonly main: string | undefined;
  readonly modules: ReadonlyMap<string, string>;
}

const decodeUtf8 = (latin1: string): string => new TextDecoder().decode(Uint8Array.from(latin1, (char) => char.charCodeAt(0)));

function readForm(path: string): BuiltForm | undefined {
  if (!existsSync(path)) return undefined;
  // Bun's `formData()` would replace a part's `application/octet-stream` with a type guessed from its file name.
  const form = readFileSync(path).toString("latin1");
  const [delimiter = ""] = form.split("\r\n", 1);
  if (!delimiter.startsWith("--")) return undefined;
  let main: string | undefined;
  const modules = new Map<string, string>();
  for (const part of form.split(delimiter).slice(1, -1)) {
    const end = part.indexOf("\r\n\r\n");
    const headers = decodeUtf8(part.slice(0, end));
    const name = /\bname="([^"]*)"/.exec(headers)?.[1] ?? "";
    const mime = /^content-type: *([^;\r\n]+)/im.exec(headers)?.[1];
    if (name === "metadata" && mime === undefined) {
      main = (JSON.parse(decodeUtf8(part.slice(end))) as { main_module?: string }).main_module;
    } else if (mime !== undefined && mime !== SOURCE_MAP_MIME && name !== SITES_MANIFEST) {
      modules.set(name.replace(/^\.\//, ""), RULE_BY_MIME[mime] ?? mime);
    }
  }
  if (main !== undefined) modules.delete(main);
  return { main, modules };
}

function suggestGlob(name: string): string {
  // Wrangler matches the glob against the source import as well, so it must hold with and without the hash prefix.
  return `**/*${basename(name).replace(/^[\da-f]{40}-/, "")}`;
}

function linksSourceMap(path: string): boolean {
  const lines = readFileSync(path, "utf-8").split("\n").reverse();
  const last = lines.map((line) => line.trim()).find((line) => line !== "" && (line.startsWith(SOURCE_MAP_LINK) || !/^\/\/[#@]/.test(line)));
  return last?.startsWith(SOURCE_MAP_LINK) ?? false;
}

function moduleHazard(name: string, built: string | undefined, attached: string | undefined, settings: UploadSettings): DeployHazard {
  if (built === undefined) {
    return uploadHazard(`a \`${attached}\` module rule matches \`${name}\`, which is not one of the Worker's modules`, [
      "wrangler attaches every file beside the built entry that a rule matches, so narrow the rule's globs to the modules the Worker imports",
    ]);
  }
  if (name.startsWith("../")) {
    return uploadHazard(`wrangler wrote the module \`${name}\` outside the build, where the upload cannot attach it`, [
      "drop `preserve_file_names`, so wrangler names each module within the build",
    ]);
  }
  if (settings.findAdditionalModules === false) {
    return uploadHazard(`\`find_additional_modules\` is false, so the upload would leave out the module \`${name}\``, [
      "remove `find_additional_modules` from the wrangler config",
    ]);
  }
  const fix = `write the \`${built}\` rule's glob as \`${suggestGlob(name)}\`: wrangler matches rules against the name it gave the built file, not the path the source imports`;
  return attached === undefined
    ? uploadHazard(`no module rule matches the built module \`${name}\`, so the upload would leave it out`, [fix])
    : uploadHazard(`the built module \`${name}\` is \`${built}\`, but the first rule matching it would upload it as \`${attached}\``, [fix]);
}

/** Each way uploading the kept build would send other modules than wrangler's build holds. @internal */
export function uploadHazards(built: BuiltBundle, entry: string, settings: UploadSettings): DeployHazard[] {
  const form = readForm(built.form);
  if (form === undefined)
    return [uploadHazard("wrangler wrote no upload form forge can read, so forge cannot tell which modules the Worker needs", [])];
  if (form.main === undefined) {
    return [
      uploadHazard("the Worker is in the service-worker format, which forge cannot upload as built", [
        "export a default handler from the entry module",
      ]),
    ];
  }
  const rules = effectiveRules(settings.rules).map(({ type, globs }) => ({ type, patterns: globs.map(globPattern) }));
  const emitted = readdirSync(built.outdir, { recursive: true }).filter((path) => path !== entry && statSync(join(built.outdir, path)).isFile());
  const attached = new Map<string, string>();
  for (const path of settings.findAdditionalModules === false ? [] : emitted) {
    const rule = rules.find(({ patterns }) => patterns.some((pattern) => pattern.test(path)));
    if (rule !== undefined) attached.set(path, rule.type);
  }
  const differing = [...new Set([...form.modules.keys(), ...attached.keys()])]
    .filter((name) => form.modules.get(name) !== attached.get(name))
    .sort()
    .map((name) => moduleHazard(name, form.modules.get(name), attached.get(name), settings));
  // Wrangler fails an unbundled upload over any module's unresolved map only when `upload_source_maps` is stated true.
  const linked = settings.uploadSourceMaps === true ? [...attached.keys()].filter((name) => linksSourceMap(join(built.outdir, name))) : [];
  return [
    ...differing,
    ...linked
      .sort()
      .map((name) =>
        uploadHazard(`the module \`${name}\` ends in a \`sourceMappingURL\` comment, and wrangler fails an upload whose map is not beside it`, [
          "strip the comment from the imported file, or remove `upload_source_maps`, which `observability` turns on without that failure",
        ]),
      ),
  ];
}

/** Leaves in the build only what the upload reads: no note of wrangler's own, and a source map without the build directory's path. @internal */
export function prepareUpload(built: BuiltBundle, entry: string): void {
  // Wrangler writes its note first, so a module of the Worker's by that name has replaced it.
  if (!readForm(built.form)?.modules.has("README.md")) rmSync(join(built.outdir, "README.md"), { force: true });
  const path = resolve(built.outdir, `${entry}.map`);
  if (!existsSync(path)) return;
  const map = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  // Wrangler clears esbuild's absolute `sourceRoot` from a map it bundled itself, and uploads this one as written.
  writeFileSync(path, JSON.stringify({ ...map, sourceRoot: "" }));
}
