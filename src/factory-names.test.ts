import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** The barrels the rule does not hold: the `testing/bun` and `testing/node` stubs, which mirror a runner's own names. */
const UNCHECKED_BARRELS = /^\.\/testing\/(bun|node)$/;

/** The closed list an exported function's name starts with, grouped by the kind of work each verb names. */
const FUNCTION_VERBS: Record<string, string> = {
  collection: `
    add aggregate append chunk clear collapse concat count deduplicate exclude expand filter group include index insert intersect
    iterate join merge partition prepend prune reduce remove reverse slice sort split subset union walk
  `,
  communication: `
    acknowledge announce broadcast connect dequeue disconnect emit enqueue forward listen notify publish receive redirect reject
    respond send serve subscribe unsubscribe
  `,
  construction: "allocate build clone compose configure copy create deallocate decorate define derive generate initialize prepare seed",
  diagnostics: `
    benchmark capture debug describe diagnose diff explain instrument lint log monitor profile record report rescan scan summarize
    trace track
  `,
  execution: `
    bundle calculate compile compute continue defer dispatch execute handle inline invoke measure optimize plan poll process retry run
    schedule wait
  `,
  lifecycle: `
    abort acquire activate cancel close deactivate destroy disable dispose enable establish install mount open pause promote register
    release resume scope shutdown start stop unmount unregister
  `,
  mutation: "apply assign attach bind decrement detach increment link mark patch repair replace reset revise set toggle unbind unlink update",
  persistence: `
    backup cache commit compact delete evict export flush hydrate import memoize migrate persist purge restore rollback save snapshot
    store sync upsert write
  `,
  predicate: "allows can contains equals exceeds exists has includes is matches needs requires satisfies should supports",
  presentation: "display focus hide observe position print resize style unobserve",
  representation: `
    annotate canonicalize coerce compress convert decode decompress deserialize encode escape flatten format interpolate map mask
    normalize pad parse redact render sanitize serialize strip tokenize transform truncate unescape unmask unwrap wrap
  `,
  retrieval: "collect discover extract fetch find get list load query read require resolve retrieve select",
  security: `
    authenticate authorize challenge decrypt deny encrypt enforce expire grant hash invalidate issue lock refresh refuse restrict
    revoke rotate seal sign unlock unseal
  `,
  validation: "assert assess audit check classify compare confirm detect ensure evaluate infer inspect match test validate verify",
};
/** Prefixes for a function that wraps another function or value, rather than a verb. */
const WRAPPERS = ["with", "when"];
const VERBS: readonly string[] = Object.values(FUNCTION_VERBS).flatMap((list) => list.trim().split(/\s+/));
const VERB_FIRST = new RegExp(`^(?:${[...VERBS, ...WRAPPERS].join("|")})(?:[A-Z]|$)`);
const MADE_THING = /(?:Step|Steps|Schema|Attrs|Codec|Response|Ref|Id|Slug)$/;
const MAKES_IT = /^(?:create|derive)[A-Z]/;
/** A predicate answers about the thing its suffix names rather than making it, so `isCheckStep` keeps its name. */
const ASKS_ABOUT_IT = new RegExp(`^(?:${FUNCTION_VERBS.predicate!.trim().split(/\s+/).join("|")})[A-Z]`);
/** `resolveSideStep` returns a scale step's index, a number, `describeStaleId` a note about an id and `parseCorpusId` an id's parts, not the thing each suffix names. */
const MADE_THING_EXEMPT = new Set(["resolveSideStep", "describeStaleId", "parseCorpusId"]);
/** The count of functions checked, less a margin for a removal. */
const FLOOR = 1070;

/** Names a reader already knows from the library they mirror — tagged templates, class helpers, Result and the JSX runtime — each exempt only where it mirrors that library. */
const CONTRACT_CLASS: ReadonlyMap<string, readonly string[]> = new Map([
  ["html", ["./html"]],
  ["sql", ["./storage/db"]],
  ["cn", ["./ui/core"]],
  ["cva", ["./ui/core"]],
  ["ok", ["./result"]],
  ["err", ["./result"]],
  ["jsx", ["./render/jsx/jsx-runtime", "./render/pdf/jsx-runtime"]],
  ["jsxs", ["./render/jsx/jsx-runtime", "./render/pdf/jsx-runtime"]],
  ["jsxDEV", ["./render/jsx/jsx-dev-runtime"]],
]);

function isContract(barrel: string, name: string): boolean {
  return CONTRACT_CLASS.get(name)?.includes(barrel) === true;
}

type Manifest = { exports: Record<string, string | { import?: string; types?: string }> };
type Checked = { barrel: string; name: string };

const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest;

/** The TypeScript source a barrel is written in: its `types` target, since its `import` target may be a generated `.node.mjs` mirror. */
function sourceOf(target: Manifest["exports"][string]): string | undefined {
  const files = typeof target === "string" ? [target] : [target.types, target.import];
  return files.find((file) => file !== undefined && /\.tsx?$/.test(file));
}

/** Every code barrel — one with a script target — the check cannot read, because it has no TypeScript source or only a `.d.ts` stub. */
function unsourcedBarrels(exports: Manifest["exports"]): string[] {
  return Object.entries(exports).flatMap(([subpath, target]) => {
    const files = typeof target === "string" ? [target] : Object.values(target);
    if (UNCHECKED_BARRELS.test(subpath) || !files.some((file) => /\.(?:m?js|cjs|tsx?)$/.test(file ?? ""))) return [];
    const source = sourceOf(target);
    return source === undefined || source.endsWith(".d.ts") ? [subpath] : [];
  });
}

function checkedBarrels(): [string, string][] {
  return Object.entries(manifest.exports).flatMap(([subpath, target]) => {
    const file = sourceOf(target);
    if (UNCHECKED_BARRELS.test(subpath) || file === undefined) return [];
    return [[subpath, join(ROOT, file)]];
  });
}

function resolveModule(from: string, specifier: string): string {
  const base = join(dirname(from), specifier);
  const found = [`${base}.ts`, `${base}.tsx`, base, join(base, "mod.ts")].find((path) => existsSync(path) && statSync(path).isFile());
  if (found === undefined) throw new Error(`${from}: cannot resolve "${specifier}"`);
  return found;
}

function bindingOf(list: string, name: string): string | undefined {
  const entries = list.split(",").map((part) =>
    part
      .trim()
      .replace(/^type\s+/, "")
      .split(/\s+as\s+/),
  );
  return entries.find(([original, alias]) => original !== "" && (alias ?? original) === name)?.[0];
}

/** Whether `name`, as `file` exports it, is another package's export passed through — found by its non-relative `from`. */
function isPackageExport(file: string, name: string): boolean {
  const source = readFileSync(file, "utf8");
  const follow = (specifier: string, original: string): boolean =>
    specifier.startsWith(".") ? isPackageExport(resolveModule(file, specifier), original) : true;
  for (const [, list, specifier] of source.matchAll(/export\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    const original = bindingOf(list!, name);
    if (original !== undefined) return follow(specifier!, original);
  }
  if (new RegExp(String.raw`export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|class)\s*\*?\s*${name}\b`).test(source)) return false;
  for (const [, list] of source.matchAll(/export\s*\{([^}]*)\}\s*;/g)) {
    const local = bindingOf(list!, name);
    if (local === undefined) continue;
    for (const [, clause, specifier] of source.matchAll(/import\s+([^;]*?)\s+from\s*"([^"]+)"/g)) {
      const named = /\{([^}]*)\}/.exec(clause!)?.[1];
      const imported = named === undefined ? undefined : bindingOf(named, local);
      if (imported !== undefined) return follow(specifier!, imported);
      const whole = clause!
        .replace(/\{[^}]*\}/, "")
        .replace(/\*\s+as\s+/, "")
        .split(",")[0]!
        .trim();
      if (whole === local) return !specifier!.startsWith(".");
    }
    return false;
  }
  for (const [, specifier] of source.matchAll(/export\s*\*\s*from\s*"([^"]+)"/g)) if (follow(specifier!, name)) return true;
  return false;
}

function isClass(value: unknown): boolean {
  return typeof value === "function" && Function.prototype.toString.call(value).startsWith("class");
}

/** Every camelCase function a checked barrel publishes as its own, found by loading the barrel rather than by reading its declarations. */
async function collect(): Promise<{ checked: Checked[]; notLoaded: string[]; unloadable: string[] }> {
  const checked: Checked[] = [];
  const notLoaded: string[] = [];
  const unloadable: string[] = [];
  for (const [subpath, barrel] of checkedBarrels()) {
    const loaded = (await import(barrel).catch(() => undefined)) as Record<string, unknown> | undefined;
    const source = readFileSync(barrel, "utf8");
    if (loaded === undefined) {
      notLoaded.push(subpath);
      const names = [...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap(([, list]) => list!.split(",").map((part) => part.trim()));
      const own = names.filter((name) => name !== "" && !name.startsWith("type ") && !isPackageExport(barrel, name));
      if (own.length > 0) unloadable.push(`${subpath} ${own.join(", ")}`);
      continue;
    }
    for (const [name, value] of Object.entries(loaded)) {
      if (typeof value !== "function" || isClass(value) || !/^[a-z]/.test(name)) continue;
      if (isContract(subpath, name) || isPackageExport(barrel, name)) continue;
      checked.push({ barrel: subpath, name });
    }
  }
  return { checked, notLoaded, unloadable };
}

function makesOrAsks(name: string): boolean {
  return MAKES_IT.test(name) || ASKS_ABOUT_IT.test(name) || MADE_THING_EXEMPT.has(name);
}

function misnamed(functions: readonly Checked[]): string[] {
  return functions
    .filter(({ name }) => !VERB_FIRST.test(name) || (MADE_THING.test(name) && !makesOrAsks(name)))
    .map(({ barrel, name }) => `${barrel} ${name}`);
}

const { checked, notLoaded, unloadable } = await collect();

describe("every function a checked barrel publishes", () => {
  it("is found, so the naming assertion below is made against something", () => {
    expect(checked.length).toBeGreaterThan(FLOOR);
    expect(checked.map(({ name }) => name)).toContain("createCors");
  });

  it("holds FLOOR within 50 of the count, so a floor lowered far below it cannot let a dropped barrel pass unnoticed", () => {
    expect(checked.length - FLOOR).toBeLessThanOrEqual(50);
  });

  it("includes a barrel whose import target is a generated .node.mjs mirror, checked through its TypeScript source", () => {
    expect(checkedBarrels()).toContainEqual(["./testing/markup", join(ROOT, "src/testing/markup.ts")]);
    expect(checked.some(({ barrel }) => barrel === "./testing/markup")).toBe(true);
  });

  it("includes the warden barrels, and leaves out only the testing/bun and testing/node stubs", () => {
    for (const barrel of ["./warden", "./warden/steps", "./warden/checks"]) expect(checked.some((fn) => fn.barrel === barrel)).toBe(true);
    expect(checked).toContainEqual({ barrel: "./warden/steps", name: "createWardenAppSteps" });
    expect(Object.keys(manifest.exports).filter((subpath) => UNCHECKED_BARRELS.test(subpath))).toEqual(["./testing/bun", "./testing/node"]);
  });

  it("has a TypeScript source for every code barrel, so none is skipped unread", () => {
    expect(unsourcedBarrels(manifest.exports)).toEqual([]);
  });

  it("reports a code barrel whose only target is a .node.mjs mirror or a .d.ts stub, and not a stylesheet or a checked barrel", () => {
    const exports: Manifest["exports"] = {
      "./mirror-only": { import: "./src/x/mod.node.mjs" },
      "./mirror-string": "./src/y.node.mjs",
      "./stub-only": { types: "./src/z.d.ts" },
      "./styles.css": "./src/styles.css",
      "./sourced": { types: "./src/w.ts", import: "./src/w.node.mjs" },
      "./testing/node": { types: "./src/testing/node.d.ts" },
    };
    expect(unsourcedBarrels(exports)).toEqual(["./mirror-only", "./mirror-string", "./stub-only"]);
  });

  it("is loaded, or every export of the barrel that cannot load is another package's", () => {
    expect(unloadable).toEqual([]);
  });

  it("is loaded from every barrel but ./ui/client/htmx, whose htmx.org import Bun cannot evaluate, so no other barrel escapes the check", () => {
    expect(notLoaded).toEqual(["./ui/client/htmx"]);
  });

  it("includes a function-valued const reached through a relative re-export", () => {
    expect(checked).toContainEqual({ barrel: "./ui/contracts", name: "deriveTitleId" });
  });

  it("starts with an allowed verb, a with/when wrapper or an is/has predicate, and makes what its suffix names", () => {
    expect(misnamed(checked)).toEqual([]);
  });
});

describe("the name check", () => {
  const cases: { name: string; reported: boolean }[] = [
    { name: "cors", reported: true },
    { name: "createCors", reported: false },
    { name: "set", reported: false },
    { name: "settle", reported: true },
    { name: "mapping", reported: true },
    { name: "hashed", reported: true },
    { name: "isolate", reported: true },
    { name: "isBoosted", reported: false },
    { name: "hasDescendant", reported: false },
    { name: "within", reported: true },
    { name: "withTimeout", reported: false },
    { name: "whenever", reported: true },
    { name: "whenReady", reported: false },
    { name: "createdAttrs", reported: true },
    { name: "getFieldId", reported: true },
    { name: "checkStep", reported: true },
    { name: "isCheckStep", reported: false },
    { name: "parseSteps", reported: true },
    { name: "readResponse", reported: true },
    { name: "findSlug", reported: true },
    { name: "loadCodec", reported: true },
    { name: "readRef", reported: true },
    { name: "isValidId", reported: false },
    { name: "deriveFieldId", reported: false },
    { name: "createHtmlResponse", reported: false },
    { name: "createAuthSigninSchema", reported: false },
    { name: "readHref", reported: false },
    { name: "resolveSideStep", reported: false },
    { name: "resolveOtherStep", reported: true },
    { name: "summarizeX", reported: false },
    { name: "summariseX", reported: true },
    { name: "mintCsrf", reported: true },
    { name: "issueCsrfToken", reported: false },
    { name: "issueSessionId", reported: true },
    { name: "hashId", reported: true },
    { name: "hasId", reported: false },
    { name: "cancelStep", reported: true },
    { name: "canStep", reported: false },
    { name: "includeSteps", reported: true },
    { name: "includesStep", reported: false },
    { name: "requireRef", reported: true },
    { name: "requiresRef", reported: false },
    { name: "matchSchema", reported: true },
    { name: "matchesSchema", reported: false },
    { name: "canvasId", reported: true },
    { name: "isolateStep", reported: true },
    { name: "shouldersStep", reported: true },
    { name: "describeStaleId", reported: false },
    { name: "describeOtherId", reported: true },
    { name: "parseCorpusId", reported: false },
    { name: "parseOtherId", reported: true },
    { name: "confirmPrinter", reported: false },
    { name: "installHooks", reported: false },
    { name: "subsetFont", reported: false },
    { name: "promoteUnreleased", reported: false },
  ];
  for (const { name, reported } of cases) {
    it(`${reported ? "reports" : "passes"} ${name}`, () => {
      expect(misnamed([{ barrel: "./x", name }])).toEqual(reported ? [`./x ${name}`] : []);
    });
  }
});

describe("the exemptions", () => {
  const barrelOf = (subpath: string) => checkedBarrels().find(([candidate]) => candidate === subpath)![1];
  const packageCases: { barrel: string; name: string; exempt: boolean }[] = [
    { barrel: "./router", name: "get", exempt: true },
    { barrel: "./router", name: "route", exempt: true },
    { barrel: "./context", name: "createContextKey", exempt: true },
    { barrel: "./session", name: "createSessionId", exempt: true },
    { barrel: "./router", name: "createMethodFilter", exempt: false },
    { barrel: "./context", name: "getAppContext", exempt: false },
    { barrel: "./ui/contracts", name: "deriveTitleId", exempt: false },
  ];
  for (const { barrel, name, exempt } of packageCases) {
    it(`${exempt ? "treats" : "does not treat"} ${barrel} ${name} as another package's export`, () => {
      expect(isPackageExport(barrelOf(barrel), name)).toBe(exempt);
    });
  }

  const contractCases: { barrel: string; name: string; exempt: boolean }[] = [
    { barrel: "./result", name: "ok", exempt: true },
    { barrel: "./storage/db", name: "sql", exempt: true },
    { barrel: "./render/pdf/jsx-runtime", name: "jsx", exempt: true },
    { barrel: "./http", name: "ok", exempt: false },
    { barrel: "./ui/core", name: "html", exempt: false },
    { barrel: "./render/jsx", name: "jsx", exempt: false },
  ];
  for (const { barrel, name, exempt } of contractCases) {
    it(`${exempt ? "exempts" : "does not exempt"} ${name} as a contract name in ${barrel}`, () => {
      expect(isContract(barrel, name)).toBe(exempt);
    });
  }
});
