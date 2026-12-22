import { isHexKey } from "../crypto/primitives/strength";
import { err, ok } from "../result/result";
import type { Result } from "../result/types";
import { formatEnvIssues } from "../validation/format-issues";
import { parseEnv } from "../validation/parse-env";
import { createVouchedCheck } from "../validation/safe-check";
import { v } from "../validation/validation";
import type {
  DeclaredSecrets,
  KeyDomain,
  ProvidedSecretDefinition,
  RootGuard,
  RootSecretDefinition,
  RootSlots,
  SecretBindingNames,
  SecretDefinition,
  SecretDefinitions,
  SecretRef,
  SecretValue,
  SecretValueState,
} from "./types";

/** The longest a key root may go unrotated, and its default `maxAgeMs`: one year, in milliseconds. @public */
export const SECRET_ROOT_MAX_AGE_MS = 31_536_000_000;

const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const SLOT_SUFFIXES = ["_A", "_B"] as const;
const SELECTOR_SUFFIX = "_ACTIVE";
/** Why a key root's slot value is refused, after the slot's name. @internal */
export const SLOT_REFUSAL = "must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values";

/** A key root's two slot names, `A`'s then `B`'s. @internal */
export function listRootSlots(root: string): readonly [a: string, b: string] {
  const [a, b] = SLOT_SUFFIXES;
  return [`${root}${a}`, `${root}${b}`];
}

/** The name of the var that selects a key root's active slot. @internal */
export function nameRootSelector(root: string): string {
  return `${root}${SELECTOR_SUFFIX}`;
}

function isPositiveFinite(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

const WORKER_SCRIPT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;

const THIRTY_DAY_MONTHS: readonly number[] = [4, 6, 9, 11];

function daysInMonth(year: number, month: number): number {
  if (month !== 2) return THIRTY_DAY_MONTHS.includes(month) ? 30 : 31;
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
}

function isIsoInstant(value: unknown): boolean {
  // `Date.parse` rolls an impossible day over (2027-02-30 reads as 2 March), so each written field is held to its calendar range.
  const fields = typeof value === "string" ? ISO_INSTANT.exec(value) : null;
  if (fields === null) return false;
  const numbers = fields.slice(1).map((field) => Number(field ?? 0));
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, offsetHour = 0, offsetMinute = 0] = numbers;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false;
  return hour <= 23 && offsetHour <= 23 && [minute, second, offsetMinute].every((field) => field <= 59);
}

function guardArticle(kind: RootGuard["kind"]): string {
  return kind === "at-rest" ? "an" : "a";
}

function assertionsProblem(kind: RootGuard["kind"], field: string, assertions: unknown): string | undefined {
  if (assertions === undefined) return undefined;
  if (assertions === null || typeof assertions !== "object" || Array.isArray(assertions)) {
    return `declares ${guardArticle(kind)} \`${kind}\` guard whose \`${field}\` is not an object of Worker name to instant`;
  }
  for (const [name, instant] of Object.entries(assertions)) {
    if (!WORKER_SCRIPT_NAME.test(name))
      return `declares ${guardArticle(kind)} \`${kind}\` guard whose \`${field}\` names "${name}", which is not a Worker script name`;
    if (!isIsoInstant(instant)) {
      return `declares ${guardArticle(kind)} \`${kind}\` guard whose \`${field}\` gives "${name}" something other than an ISO-8601 instant with a zone`;
    }
  }
  return undefined;
}

function guardProblem(guard: RootGuard | undefined): string | undefined {
  if (guard === undefined || guard === null || typeof guard !== "object") return "lists a rotation guard that is not an object";
  switch (guard.kind) {
    case "ttl":
      if (!Array.isArray(guard.ttlMs) || guard.ttlMs.length === 0) return "lists no TTL in its `ttl` guard";
      return guard.ttlMs.every(isPositiveFinite) ? undefined : "lists a TTL that is not a positive finite number of milliseconds";
    case "at-rest":
      return assertionsProblem(guard.kind, "swept", guard.swept);
    case "pseudonym":
      return assertionsProblem(guard.kind, "reindexed", guard.reindexed);
    default:
      return `declares an unknown rotation guard "${String((guard as { kind: unknown }).kind)}"`;
  }
}

function guardsProblem(guards: readonly RootGuard[] | undefined): string | undefined {
  if (!Array.isArray(guards) || guards.length === 0) return "declares no rotation guard";
  const kinds = new Set<unknown>();
  for (const guard of guards) {
    const problem = guardProblem(guard);
    if (problem) return problem;
    if (kinds.has(guard.kind)) return `lists the rotation guard "${guard.kind}" twice`;
    kinds.add(guard.kind);
  }
  return undefined;
}

const KEY_DOMAINS: readonly unknown[] = ["app", "auth"] satisfies KeyDomain[];

function domainProblem(domain: unknown): string | undefined {
  if (domain === undefined) return "declares no `domain`";
  return KEY_DOMAINS.includes(domain) ? undefined : `declares an unknown domain "${String(domain)}", not "app" or "auth"`;
}

const TTL_SHARE_OF_MAX_AGE = 11 / 12;

function ttlWindowProblem(guards: readonly RootGuard[], maxAgeMs: number): string | undefined {
  const ttl = guards.find((guard) => guard.kind === "ttl");
  if (ttl === undefined) return undefined;
  const longest = Math.max(...ttl.ttlMs);
  const ceiling = Math.floor(maxAgeMs * TTL_SHARE_OF_MAX_AGE);
  if (longest <= ceiling) return undefined;
  return `lists a TTL of ${longest} ms, over ${ceiling} ms (eleven twelfths of its maxAgeMs, ${maxAgeMs} ms), which leaves no time to rotate before the root is overdue`;
}

function rootProblem(definition: RootSecretDefinition): string | undefined {
  const domain = domainProblem(definition.domain);
  if (domain) return domain;
  const guards = guardsProblem(definition.guards);
  if (guards) return guards;
  const { maxAgeMs = SECRET_ROOT_MAX_AGE_MS } = definition;
  if (!isPositiveFinite(maxAgeMs) || maxAgeMs > SECRET_ROOT_MAX_AGE_MS) {
    return `sets maxAgeMs to ${maxAgeMs}, outside (0, ${SECRET_ROOT_MAX_AGE_MS}]`;
  }
  return ttlWindowProblem(definition.guards, maxAgeMs);
}

const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function providedProblem(definition: ProvidedSecretDefinition<unknown>): string | undefined {
  if (typeof definition.source !== "string" || !definition.source.trim()) return "declares no `source` saying where its value comes from";
  if (definition.schema === undefined || definition.schema === null) return "declares no `schema`";
  const { host, optional } = definition;
  if (optional !== undefined && optional !== true)
    return `sets \`optional\` to ${JSON.stringify(String(optional))}; only \`true\` or leaving it out is allowed`;
  if (host !== undefined && (typeof host !== "string" || !HOSTNAME_PATTERN.test(host))) {
    return `declares a \`host\` that is not a hostname: ${JSON.stringify(String(host))}`;
  }
  return undefined;
}

function definitionProblem(definition: SecretDefinition): string | undefined {
  if (definition?.kind === "root") return rootProblem(definition);
  if (definition?.kind === "provided") return providedProblem(definition);
  return `has an unknown kind "${String((definition as { kind?: unknown } | undefined)?.kind)}"`;
}

function rootBindingNames(name: string): string[] {
  return [...listRootSlots(name), nameRootSelector(name)];
}

function assertDeclarable(definitions: SecretDefinitions): void {
  const rootNames = new Set<string>();
  for (const [name, definition] of Object.entries(definitions)) {
    if (!SECRET_NAME_PATTERN.test(name)) throw new Error(`defineSecrets: "${name}" is not an UPPER_SNAKE_CASE binding name`);
    const problem = definitionProblem(definition);
    if (problem) throw new Error(`defineSecrets: ${name} ${problem}`);
    if (definition.kind === "root") for (const bound of rootBindingNames(name)) rootNames.add(bound);
  }
  for (const [name, definition] of Object.entries(definitions)) {
    if (definition.kind === "provided" && rootNames.has(name)) {
      throw new Error(`defineSecrets: ${name} is a provided secret named like a key root's slot or selector`);
    }
  }
}

function secretSchema(definition: SecretDefinition): v.GenericSchema<unknown, unknown> {
  if (definition.kind === "root") return v.custom<RootSlots>((input) => Array.isArray(input) && input.length === 2);
  return v.custom<unknown>(() => true);
}

/** Declares an app's secrets, refusing a malformed declaration, and returns `secret` for the config mapping. @public */
export function defineSecrets<const D extends SecretDefinitions>(definitions: D): DeclaredSecrets<D> {
  assertDeclarable(definitions);
  const secret = <K extends keyof D & string>(name: K): SecretRef<K, SecretValue<D[K]>> => {
    if (!Object.hasOwn(definitions, name)) throw new Error(`secret: "${name}" is not a declared secret`);
    const definition = definitions[name] as SecretDefinition;
    return Object.freeze({ __secret: name, definition, schema: secretSchema(definition) }) as SecretRef<K, SecretValue<D[K]>>;
  };
  return Object.freeze({ definitions, secret });
}

/** Lists the binding names a declaration requires, the optional provided names it leaves out of them, and the root selector vars it implies, in declaration order. @public */
export function listSecretBindingNames(definitions: SecretDefinitions): SecretBindingNames {
  const required: string[] = [];
  const optional: string[] = [];
  const selectors: string[] = [];
  for (const [name, definition] of Object.entries(definitions)) {
    if (definition.kind !== "root") {
      (definition.optional === true ? optional : required).push(name);
      continue;
    }
    required.push(...listRootSlots(name));
    selectors.push(nameRootSelector(name));
  }
  return { required, optional, selectors };
}

const slotSchema = v.pipe(v.string(), createVouchedCheck(isHexKey, SLOT_REFUSAL));
const selectorSchema = v.pipe(
  v.string(),
  createVouchedCheck((selector: string) => selector === "A" || selector === "B", 'must be "A" or "B"'),
);

function rootSchema(name: string): v.GenericSchema<unknown, RootSlots> {
  const [slotA, slotB] = listRootSlots(name);
  const selector = nameRootSelector(name);
  const distinct = (input: Record<string, string>): boolean => input[slotA]?.toLowerCase() !== input[slotB]?.toLowerCase();
  return v.pipe(
    v.object({ [slotA]: slotSchema, [slotB]: slotSchema, [selector]: selectorSchema }),
    v.forward(createVouchedCheck(distinct, `must hold a different key from ${slotA}`), [slotB]),
    v.transform((input: Record<string, string>): RootSlots => {
      const [a, b] = [input[slotA] as string, input[slotB] as string];
      return Object.freeze(input[selector] === "A" ? [a, b] : [b, a]) as RootSlots;
    }),
  ) as v.GenericSchema<unknown, RootSlots>;
}

function providedValueSchema(definition: ProvidedSecretDefinition<unknown>): v.GenericSchema<unknown, unknown> {
  if (definition.optional !== true)
    return v.pipe(
      v.string(),
      createVouchedCheck((value: string) => value !== "", "missing"),
      definition.schema,
    );
  return v.pipe(
    v.optional(v.string()),
    v.transform((value: string | undefined) => (value === "" ? undefined : value)),
    v.optional(definition.schema),
  ) as v.GenericSchema<unknown, unknown>;
}

function providedSchema(name: string, definition: ProvidedSecretDefinition<unknown>): v.GenericSchema<unknown, unknown> {
  return v.pipe(
    v.object({ [name]: providedValueSchema(definition) }),
    v.transform((input: Record<string, unknown>) => input[name]),
  ) as v.GenericSchema<unknown, unknown>;
}

function bindingSchema(ref: SecretRef): v.GenericSchema<unknown, unknown> {
  const { __secret: name, definition } = ref;
  return definition.kind === "root" ? rootSchema(name) : providedSchema(name, definition);
}

/** Reads a declared secret's bindings from `source`, throwing `parseEnv`'s refusal, which names each binding and never a value. @internal */
export function resolveSecret(source: Readonly<Record<string, unknown>>, ref: SecretRef): unknown {
  return parseEnv(bindingSchema(ref), source);
}

/** Checks a test fixtures module holds a valid value for every binding a declaration requires, and for each optional one it gives, naming each failure and never a value. @public */
export function checkSecretFixtures(declared: DeclaredSecrets, fixtures: Readonly<Record<string, string>>): Result<void, readonly string[]> {
  const problems = Object.keys(declared.definitions).flatMap((name) => {
    const source = { ...fixtures, [nameRootSelector(name)]: "A" };
    const parsed = v.safeParse(bindingSchema(declared.secret(name)), source);
    return parsed.success ? [] : parsed.issues.map((issue) => formatEnvIssues([issue]));
  });
  return problems.length === 0 ? ok() : err(problems);
}

function slotStates(root: string, values: Readonly<Record<string, string | undefined>>): [string, SecretValueState][] {
  const [slotA, slotB] = listRootSlots(root);
  const [a, b] = [values[slotA], values[slotB]];
  const state = (value: string | undefined): SecretValueState =>
    value === undefined || value === "" ? "missing" : isHexKey(value) ? "ok" : "invalid";
  const stateB = state(b) === "ok" && state(a) === "ok" && a?.toLowerCase() === b?.toLowerCase() ? "invalid" : state(b);
  return [
    [slotA, state(a)],
    [slotB, stateB],
  ];
}

function providedState(definition: ProvidedSecretDefinition<unknown>, value: string | undefined): SecretValueState {
  if (value === undefined || value === "") return "missing";
  return v.safeParse(definition.schema, value).success ? "ok" : "invalid";
}

/** Each binding a declaration names — a root's two slots but not its `_ACTIVE` selector, and every provided secret, optional ones included — in declaration order, assessed against `values`: absent or `""` is missing, a slot not a hex key or equal to its sibling is invalid, as is a provided value its schema refuses. @public */
export function assessSecretValues(
  definitions: SecretDefinitions,
  values: Readonly<Record<string, string | undefined>>,
): ReadonlyMap<string, SecretValueState> {
  return new Map(
    Object.entries(definitions).flatMap(([name, definition]): [string, SecretValueState][] =>
      definition.kind === "root" ? slotStates(name, values) : [[name, providedState(definition, values[name])]],
    ),
  );
}
