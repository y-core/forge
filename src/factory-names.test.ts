import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const BEHAVIOR_TYPE = /^(Middleware|SessionMiddleware|RequestHandler|RefuseHook|LogChannel|ObjectStorageBackend|PageShell|\w*Resolver)\b/;
const FACTORY_VERB = /^(create|define|require|resolve|apply|validate|serve|refuse|with)[A-Z]/;
const CARVE_OUTS = new Set(["authNav", "authEnrolmentPaths", "routePaths", "fragmentResponse"]);

type Manifest = { exports: Record<string, string | { import?: string; types?: string }>; forge: { devOnly: string[] } };
type Factory = { barrel: string; name: string; returns: string };

const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest;

function isDevOnly(subpath: string): boolean {
  return manifest.forge.devOnly.some((entry) => (entry.endsWith("/*") ? subpath.startsWith(entry.slice(0, -1)) : subpath === entry));
}

function runtimeBarrels(): [string, string][] {
  return Object.entries(manifest.exports).flatMap(([subpath, target]) => {
    const file = typeof target === "string" ? target : (target.import ?? target.types);
    if (isDevOnly(subpath) || file === undefined || !/\.tsx?$/.test(file)) return [];
    return [[subpath, join(ROOT, file)]];
  });
}

function resolveModule(from: string, specifier: string): string {
  const base = join(dirname(from), specifier);
  const found = [`${base}.ts`, `${base}.tsx`, base, join(base, "mod.ts")].find((path) => existsSync(path) && statSync(path).isFile());
  if (found === undefined) throw new Error(`${from}: cannot resolve "${specifier}"`);
  return found;
}

/** The text after `):` up to the body or arrow, or `undefined` when the signature declares no return type. */
function annotationAfterParameters(source: string, start: number): string | undefined {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    const closes = ch === ")" || ch === "]" || (ch === ">" && source[i - 1] !== "=");
    if (ch === "(" || ch === "<" || ch === "[") depth++;
    else if (closes) depth--;
    else if (depth === 0 && !/\s/.test(ch)) return undefined;
    if (ch === ")" && depth === 0) return /^\s*:\s*([^{=;]+?)\s*(\{|=>|;)/.exec(source.slice(i + 1))?.[1];
  }
  return undefined;
}

/** The declared return type of `name` in `file`, following relative re-exports; `undefined` for a non-function, an inferred return or a package's export, `null` when undeclared. */
function declaredReturn(file: string, name: string): string | undefined | null {
  const source = readFileSync(file, "utf8");
  const declaration = new RegExp(String.raw`export\s+(?:async\s+)?function\s*\*?\s*${name}\b|export\s+const\s+${name}\s*=\s*(?:async\s*)?`).exec(
    source,
  );
  if (declaration) return annotationAfterParameters(source, declaration.index + declaration[0].length);
  if (new RegExp(String.raw`export\s+(?:const|let|class|enum)\s+${name}\b`).test(source)) return undefined;
  for (const [, names, specifier] of source.matchAll(/export\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    const entry = names!.split(",").map((part) => part.trim().split(/\s+as\s+/));
    const match = entry.find(([original, alias]) => (alias ?? original) === name);
    if (match) return specifier!.startsWith(".") ? declaredReturn(resolveModule(file, specifier!), match[0]!) : undefined;
  }
  if (!new RegExp(String.raw`export\s*\{[^}]*\b${name}\b[^}]*\}\s*;`).test(source)) return null;
  const local = new RegExp(String.raw`\bfunction\s*\*?\s*${name}\b|\bconst\s+${name}\s*=\s*(?:async\s*)?`).exec(source);
  return local ? annotationAfterParameters(source, local.index + local[0].length) : undefined;
}

function valueExports(barrel: string): string[] {
  const source = readFileSync(barrel, "utf8");
  const listed = [...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap(([, names]) =>
    names!
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "" && !part.startsWith("type "))
      .map((part) => part.split(/\s+as\s+/).at(-1)!),
  );
  const declared = [...source.matchAll(/export\s+(?:async\s+)?(?:function\s*\*?|const)\s*(\w+)/g)].map(([, name]) => name!);
  return [...listed, ...declared].filter((name) => /^[a-z]/.test(name));
}

/** Every camelCase value export of a runtime barrel, with the return type its declaration states. */
function collect(): { factories: Factory[]; undeclared: string[] } {
  const factories: Factory[] = [];
  const undeclared: string[] = [];
  for (const [subpath, barrel] of runtimeBarrels()) {
    for (const name of valueExports(barrel)) {
      const returns = declaredReturn(barrel, name);
      if (returns === null) undeclared.push(`${subpath} ${name}`);
      else if (returns !== undefined && BEHAVIOR_TYPE.test(returns)) factories.push({ barrel: subpath, name, returns });
    }
  }
  return { factories, undeclared };
}

function misnamed(factories: readonly Factory[]): string[] {
  return factories.filter(({ name }) => !FACTORY_VERB.test(name) && !CARVE_OUTS.has(name)).map(({ barrel, name }) => `${barrel} ${name}`);
}

const { factories, undeclared } = collect();
const published = new Set(runtimeBarrels().flatMap(([, barrel]) => valueExports(barrel)));

/** Each factory renamed verb-first before 1.0, old name to new — chiefly the ones whose return the type scan above cannot see. */
const RENAMED: readonly [string, string][] = [
  ["cors", "createCors"],
  ["crossOriginProtection", "createCrossOriginProtection"],
  ["originProtection", "createOriginProtection"],
  ["originGuard", "createOriginGuard"],
  ["rateLimit", "createRateLimiter"],
  ["requestId", "createRequestIdMiddleware"],
  ["csrfMintStage", "createCsrfMintStage"],
  ["requestLogger", "createRequestLogger"],
  ["consoleChannel", "createConsoleChannel"],
  ["kvLogChannel", "createKvLogChannel"],
  ["schemaHealthCheck", "createSchemaHealthCheck"],
  ["schemaHealthMonitor", "createSchemaHealthMonitor"],
  ["d1Sessions", "createD1Sessions"],
  ["signedObjectLink", "createSignedObjectGuard"],
  ["r2Backend", "createR2Backend"],
  ["forMethod", "createMethodFilter"],
  ["sessionMiddleware", "createSessionMiddleware"],
  ["healthCheck", "createHealthCheck"],
  ["pageShell", "createPageShell"],
  ["authCsrfRefusal", "createAuthCsrfRecovery"],
  ["authRequestServices", "createAuthRequestServices"],
  ["authPaths", "createAuthPaths"],
  ["authRoutes", "defineAuthRoutes"],
  ["accountRoutes", "defineAccountRoutes"],
  ["adminRoutes", "defineAdminRoutes"],
];

describe("every behavior factory a runtime barrel publishes", () => {
  it("is found, so the naming assertion below is made against something", () => {
    expect(factories.length).toBeGreaterThan(30);
    expect(factories.map(({ name }) => name)).toContain("createCors");
  });

  it("resolves each camelCase export to its declaration", () => {
    expect(undeclared).toEqual([]);
  });

  it("is named verb-first, or is one of the four carve-outs", () => {
    expect(misnamed(factories)).toEqual([]);
  });

  it("would report a middleware factory named for its noun", () => {
    const source = "export function cors<B>(options: CorsOptions<B>): Middleware {";
    const returns = annotationAfterParameters(source, source.indexOf("cors") + 4);
    expect(returns).toBe("Middleware");
    expect(misnamed([{ barrel: "./security", name: "cors", returns: returns! }])).toEqual(["./security cors"]);
  });
});

describe("every factory renamed verb-first", () => {
  for (const [noun, verbFirst] of RENAMED) {
    it(`${noun} is published as ${verbFirst} and no longer as ${noun}`, () => {
      expect({ [verbFirst]: published.has(verbFirst), [noun]: published.has(noun) }).toEqual({ [verbFirst]: true, [noun]: false });
    });
  }
});
