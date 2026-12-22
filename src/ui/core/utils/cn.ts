import { classGroup, GROUP_OVERRIDES } from "./class-groups";

interface TokenParts {
  readonly prefix: readonly string[];
  readonly utility: string;
  readonly important: boolean;
}

function splitModifiers(token: string): TokenParts {
  const prefix: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === "[" || ch === "(") depth += 1;
    else if (ch === "]" || ch === ")") depth -= 1;
    else if (ch === ":" && depth === 0) {
      prefix.push(token.slice(start, i));
      start = i + 1;
    }
  }

  let utility = token.slice(start);
  let important = false;
  if (utility.startsWith("!")) {
    important = true;
    utility = utility.slice(1);
  }
  if (utility.endsWith("!")) {
    important = true;
    utility = utility.slice(0, -1);
  }

  return { prefix, utility, important };
}

function stripValueSlash(utility: string): string {
  let depth = 0;
  let cut = -1;

  for (let i = 0; i < utility.length; i += 1) {
    const ch = utility[i];
    if (ch === "[" || ch === "(") depth += 1;
    else if (ch === "]" || ch === ")") depth -= 1;
    else if (ch === "/" && depth === 0) cut = i;
  }

  return cut === -1 ? utility : utility.slice(0, cut);
}

/** The utility part of a class token: variants, `!` and any `/value` removed. @internal */
export function utilityOf(token: string): string {
  return stripValueSlash(splitModifiers(token).utility);
}

interface TokenGroup {
  readonly scope: string;
  readonly group: string;
}

const ORDER_SENSITIVE_VARIANTS = new Set([
  "*",
  "**",
  "after",
  "backdrop",
  "before",
  "details-content",
  "file",
  "first-letter",
  "first-line",
  "marker",
  "placeholder",
  "selection",
]);

function isOrderSensitive(variant: string): boolean {
  return variant.startsWith("[") || ORDER_SENSITIVE_VARIANTS.has(variant);
}

function scopeOf(prefix: readonly string[]): string {
  const segments: string[] = [];
  let run: string[] = [];
  for (const variant of prefix) {
    if (!isOrderSensitive(variant)) {
      run.push(variant);
      continue;
    }
    segments.push(...run.sort(), variant);
    run = [];
  }
  segments.push(...run.sort());
  return segments.map((variant) => `${variant}:`).join("");
}

function resolveToken(token: string): TokenGroup | undefined {
  const { prefix, utility, important } = splitModifiers(token);
  const group = classGroup(stripValueSlash(utility));
  if (group === undefined) return undefined;

  // `!important` wins the cascade regardless of source order, so it is part of the scope key.
  return { scope: `${important ? "!" : ""}${scopeOf(prefix)}`, group };
}

const CACHE_LIMIT = 512;
const MAX_CACHED_LENGTH = 2048;
// warden-allow code-rules-module-state — a memo of class strings bounded by CACHE_LIMIT, the same for every request
const cache = new Map<string, string>();

function resolve(joined: string): string {
  const tokens = joined.split(/[\t\n\f\r ]+/).filter(Boolean);

  // eslint-disable-next-line unicorn/no-new-array -- a pre-sized dense buffer; Array.from would allocate a second time on this hot path
  const keep: boolean[] = new Array(tokens.length).fill(true);
  const consumed = new Set<string>();

  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const resolved = resolveToken(tokens[i] as string);
    if (resolved === undefined) continue;

    const key = `${resolved.scope}${resolved.group}`;
    if (consumed.has(key)) {
      keep[i] = false;
      continue;
    }

    consumed.add(key);
    const overrides = GROUP_OVERRIDES.get(resolved.group);
    if (!overrides) continue;
    for (const group of overrides) {
      consumed.add(`${resolved.scope}${group}`);
    }
  }

  return tokens.filter((_, i) => keep[i]).join(" ");
}

/** Joins class-name fragments into one string, dropping falsy entries and resolving Tailwind conflicts in favor of the later argument. @public */
export function cn(...classes: (string | false | null | undefined)[]): string {
  const joined = classes.filter(Boolean).join(" ");
  const hit = cache.get(joined);
  if (hit !== undefined) return hit;

  const resolved = resolve(joined);
  if (joined.length > MAX_CACHED_LENGTH) return resolved;
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(joined, resolved);
  return resolved;
}
