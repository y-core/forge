import { bindingRegistry } from "./cf-env-registry";
import type { BindingDef, Entry, GenOptions, RateLimitWindow } from "./types";

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc == null || typeof acc !== "object") return undefined;
    return (acc as Record<string, unknown>)[key];
  }, obj);
}

function bindingSchema(def: BindingDef, item: Record<string, unknown>, opts: GenOptions): string {
  const tsType = typeof def.tsType === "string" ? def.tsType : def.tsType(item);
  return `v.pipe(v.custom<${tsType}>(() => true), createVouchedCheck(${opts.bindingCheck}, ${JSON.stringify(def.message)}))`;
}

function listBindings(cfg: Record<string, unknown>, opts: GenOptions): { name: string; schema: string }[] {
  return bindingRegistry.flatMap((def) => {
    const node = getPath(cfg, def.configKey);
    const items: unknown[] = def.shape === "list" ? (Array.isArray(node) ? node : []) : [node];
    return items.flatMap((item) => {
      const name = (item as Record<string, unknown> | null | undefined)?.[def.nameField];
      return typeof name === "string" && name !== "" ? [{ name, schema: bindingSchema(def, item as Record<string, unknown>, opts) }] : [];
    });
  });
}

/** Collect binding entries from `cfg`, walking `bindingRegistry` in order; a name a named environment gives another type takes the union. @internal */
export function collectBindings(cfg: Record<string, unknown>, opts: GenOptions): Entry[] {
  const envSchemas = collectNamedEnvSchemas(cfg, opts);
  return listBindings(cfg, opts).map(({ name, schema }) => {
    const expr = refineAll(name, [schema, ...(envSchemas.get(name) ?? [])], opts);
    return { name, expr: opts.optional.has(name) ? `v.optional(${expr})` : expr };
  });
}

function namedEnvs(cfg: Record<string, unknown>): Record<string, unknown>[] {
  const envs = cfg.env !== null && typeof cfg.env === "object" ? Object.values(cfg.env) : [];
  return envs.filter((env): env is Record<string, unknown> => env !== null && typeof env === "object");
}

/** The bindings only a named environment declares, each optional on the Env as `wrangler types` makes it, typed as the union of what each environment gives it. @internal */
export function collectNamedEnvBindings(cfg: Record<string, unknown>, declared: ReadonlySet<string>, opts: GenOptions): Entry[] {
  const schemas = collectNamedEnvSchemas(cfg, opts);
  const names = new Set(namedEnvs(cfg).flatMap((env) => listBindings(env, opts).map(({ name }) => name)));
  return [...names]
    .filter((name) => !declared.has(name))
    .map((name) => ({ name, expr: `v.optional(${refineAll(name, schemas.get(name) ?? [], opts)})` }));
}

function varSchema(value: unknown): string {
  // A JSON var reaches the Worker parsed, so an object or an array is never a string.
  if (typeof value === "number") return "v.number()";
  if (typeof value === "boolean") return "v.boolean()";
  if (Array.isArray(value)) return "v.array(v.unknown())";
  if (value !== null && typeof value === "object") return "v.record(v.string(), v.unknown())";
  return "v.string()";
}

function refine(name: string, base: string, opts: GenOptions): string {
  const min = opts.refinements[name]?.minLength;
  if (min != null && base === "v.string()") return `v.pipe(v.string(), v.minLength(${min}))`;
  return base;
}

function refineAll(name: string, bases: readonly string[], opts: GenOptions): string {
  const members = [...new Set(bases)].map((base) => refine(name, base, opts));
  return members.length === 1 ? (members[0] ?? "v.string()") : `v.union([${members.join(", ")}])`;
}

/** Each binding, var and required secret name a named environment declares, with the schema of every value it takes there, in declaration order. @internal */
export function collectNamedEnvSchemas(cfg: Record<string, unknown>, opts: GenOptions): Map<string, string[]> {
  const schemas = new Map<string, string[]>();
  const add = (name: string, schema: string) => schemas.set(name, [...(schemas.get(name) ?? []), schema]);
  for (const env of namedEnvs(cfg)) {
    for (const { name, schema } of listBindings(env, opts)) add(name, schema);
    const vars = env.vars;
    for (const [name, value] of Object.entries(vars !== null && typeof vars === "object" ? vars : {})) add(name, varSchema(value));
    const required = getPath(env, "secrets.required");
    for (const name of Array.isArray(required) ? required : []) {
      if (typeof name === "string" && name !== "") add(name, "v.string()");
    }
  }
  return schemas;
}

/** Secret names for the Env: the top-level `secrets.required`, the names wrangler types as required strings. @internal */
export function collectSecretNames(cfg: Record<string, unknown>): string[] {
  const required = getPath(cfg, "secrets.required");
  if (!Array.isArray(required)) return [];
  return required.filter((name): name is string => typeof name === "string" && name !== "");
}

/** Collects var entries: typed `wrangler.jsonc` vars first, then the secret names, which win on name collisions, each `optionalSecrets` name optional; a name a named environment gives another type takes the union, as `wrangler types` does. @internal */
export function collectVars(
  secretNames: readonly string[],
  wranglerVars: Record<string, unknown>,
  opts: GenOptions,
  envSchemas: ReadonlyMap<string, readonly string[]> = new Map(),
  optionalSecrets: ReadonlySet<string> = new Set(),
): Entry[] {
  const secrets = new Set(secretNames);
  const schemaOf = (name: string, base: string) => refineAll(name, [base, ...(envSchemas.get(name) ?? [])], opts);

  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(wranglerVars)) {
    if (secrets.has(name)) continue;
    entries.push({ name, expr: schemaOf(name, varSchema(value)) });
    seen.add(name);
  }
  for (const name of secretNames) {
    if (seen.has(name)) continue;
    seen.add(name);
    const expr = schemaOf(name, "v.string()");
    entries.push({ name, expr: optionalSecrets.has(name) ? `v.optional(${expr})` : expr });
  }
  return entries;
}

/** The vars and required secrets only a named environment declares, each optional on the Env as `wrangler types` makes it, typed as the union of what each environment gives it; a secret is a string. @internal */
export function collectNamedEnvVars(cfg: Record<string, unknown>, declared: ReadonlySet<string>, opts: GenOptions): Entry[] {
  return [...collectNamedEnvSchemas(cfg, opts)]
    .filter(([name]) => !declared.has(name))
    .map(([name, bases]) => ({ name, expr: `v.optional(${refineAll(name, bases, opts)})` }));
}

/** Throws on an `optional` name that is also a top-level `vars` key: every deploy writes that value over the one set in the dashboard. @internal */
export function refuseOptionalVars(wranglerVars: Record<string, unknown>, opts: GenOptions): void {
  const clashing = [...opts.optional].filter((name) => Object.hasOwn(wranglerVars, name));
  if (clashing.length === 0) return;
  throw new Error(
    `optional ${clashing.map((name) => `"${name}"`).join(", ")} also in wrangler.jsonc's top-level vars — ` +
      `every deploy writes that value over the one set in the dashboard; delete it from vars, or drop it from optional`,
  );
}

/** An optional string var for each `optional` name nothing else declares, such as one set only in the dashboard. @internal */
export function collectPolicyVars(declared: ReadonlySet<string>, opts: GenOptions): Entry[] {
  return [...opts.optional]
    .filter((name) => !declared.has(name))
    .map((name) => ({ name, expr: `v.optional(${refine(name, "v.string()", opts)})` }));
}

function rateLimitEntries(scope: unknown): Record<string, unknown>[] {
  const list = (scope as Record<string, unknown> | null)?.ratelimits;
  return Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : [];
}

function rateLimitWindow(name: string, entry: Record<string, unknown>): RateLimitWindow {
  const limit = getPath(entry, "simple.limit");
  const period = getPath(entry, "simple.period");
  if (period !== 10 && period !== 60) throw new Error(`ratelimits "${name}": simple.period must be 10 or 60, got ${JSON.stringify(period)}`);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
    throw new Error(`ratelimits "${name}": simple.limit must be a positive integer, got ${JSON.stringify(limit)}`);
  }
  return { limit, period };
}

/** Each top-level `ratelimits` binding's window; throws on a bad `simple` or a named env that changes a binding's `period`, which `Retry-After` reports. @internal */
export function collectRateLimits(cfg: Record<string, unknown>): Record<string, RateLimitWindow> {
  const table = new Map<string, RateLimitWindow>();
  for (const entry of rateLimitEntries(cfg)) {
    if (typeof entry.name === "string" && entry.name) table.set(entry.name, rateLimitWindow(entry.name, entry));
  }
  const envs = cfg.env !== null && typeof cfg.env === "object" ? Object.entries(cfg.env) : [];
  for (const [envName, env] of envs) {
    for (const entry of rateLimitEntries(env)) {
      const top = typeof entry.name === "string" ? table.get(entry.name) : undefined;
      if (!top) continue;
      const period = getPath(entry, "simple.period");
      if (period === top.period) continue;
      throw new Error(
        `ratelimits "${entry.name}": env.${envName} declares period ${JSON.stringify(period)}, the top level ${top.period} — ` +
          `a binding has one period across environments`,
      );
    }
  }
  return Object.fromEntries(table);
}

function renderRateLimits(rateLimits: Readonly<Record<string, RateLimitWindow>>, key: (name: string) => string): string {
  const rows = Object.entries(rateLimits).map(([name, w]) => `  ${key(name)}: { limit: ${w.limit}, period: ${w.period} },`);
  if (rows.length === 0) return "";
  return `
/** Each rate-limit binding's top-level window from \`wrangler.jsonc\`'s \`ratelimits\`; an environment may set its own \`limit\`, never its \`period\`. */
export const RATELIMITS = {
${rows.join("\n")}
} as const;
`;
}

/** Renders the env-schema module for the collected entries and top-level rate-limit windows, its header naming `command`, the invocation that regenerates it. @internal */
export function emit(entries: Entry[], command: string, rateLimits: Readonly<Record<string, RateLimitWindow>> = {}): string {
  // A wrangler var or binding name need not be an identifier, so `WEIRD-KEY` must be quoted or the generated module is a syntax error.
  const key = (name: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name));
  const body = entries.map((e) => `  ${key(e.name)}: ${e.expr},`).join("\n");
  const imports = entries.some((e) => e.expr.includes("createVouchedCheck(")) ? "createVouchedCheck, v" : "v";
  return `// GENERATED — do not edit; run \`${command}\`.

import { ${imports} } from "@y-core/forge/validation";

/** The Worker's binding/var surface as a type — inferred from \`EnvSchema\`. */
export type Env = v.InferOutput<typeof EnvSchema>;

/** The Worker's binding/var surface as a runtime valibot schema. */
export const EnvSchema = v.object({
${body}
});
${renderRateLimits(rateLimits, key)}
declare module "@y-core/forge/config" {
  interface DeclaredEnv extends Env {}
}
`;
}
