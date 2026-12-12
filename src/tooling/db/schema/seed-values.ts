import { SqlReal } from "../literal";
import type { SqlAffinity } from "../types";
import { sqlIdentifierEquals, sqlIdentifierKey } from "./normalize";
import {
  isSqlPunct,
  isSqlWord,
  spokenSqlTokens,
  splitSqlAtDepthZero,
  sqlCheckBodies,
  sqlCheckNullRefusals,
  sqlNamedColumn,
  sqlTokensAtDepthZero,
  unwrapSqlParens,
} from "./nullability";
import type { SchemaTable, SeedChecks, SeedComparison, SeedLiteral, SeedRange, SeedRequirement, SqlToken } from "./types";

const SEED_VALUE: Readonly<Record<SqlAffinity, unknown>> = {
  INTEGER: 1,
  REAL: new SqlReal(1),
  TEXT: "forge-seed",
  BLOB: new Uint8Array([0]),
  NUMERIC: 1,
};

const UNBOUNDED: SeedRange = { min: null, max: null, minOpen: false, maxOpen: false };
const COMPARATORS = new Set(["=", "==", "<", "<=", ">", ">=", "<>", "!="]);
const MIRRORED: Readonly<Record<string, string>> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
const NUMBER = /^\d+(\.\d+)?$/;
const SEED_LENGTH_CAP = 4096;
const AND: SqlToken = { kind: "word", text: "AND", start: 0, end: 0 };

interface Reading {
  readonly columns: Map<string, SeedRequirement>;
  readonly comparisons: SeedComparison[];
  readonly unread: Set<string>;
}

type Operand =
  | { readonly kind: "length"; readonly column: string }
  | { readonly kind: "column"; readonly column: string }
  | { readonly kind: "number"; readonly value: number; readonly real: boolean }
  | { readonly kind: "string"; readonly value: string };

function emptyReading(): Reading {
  return { columns: new Map(), comparisons: [], unread: new Set() };
}

function isEmptyReading(reading: Reading): boolean {
  return reading.columns.size === 0 && reading.comparisons.length === 0 && reading.unread.size === 0;
}

function requirementOf(part: Partial<SeedRequirement>): SeedRequirement {
  return { length: part.length ?? UNBOUNDED, value: part.value ?? UNBOUNDED, choices: part.choices ?? [] };
}

function addReading(into: Reading, from: Reading): void {
  for (const [column, requirement] of from.columns) {
    const held = into.columns.get(column);
    into.columns.set(column, held === undefined ? requirement : mergeSeedRequirements(held, requirement));
  }
  into.comparisons.push(...from.comparisons);
  for (const column of from.unread) into.unread.add(column);
}

function singleReading(column: string, part: Partial<SeedRequirement>): Reading {
  return { columns: new Map([[column, requirementOf(part)]]), comparisons: [], unread: new Set() };
}

function tableColumn(table: SchemaTable, tokens: readonly SqlToken[], from: number, to: number): string | null {
  const name = sqlNamedColumn(tokens, from, to);
  const column = name === null ? undefined : table.columns.find((candidate) => sqlIdentifierEquals(candidate.name, name));
  return column === undefined ? null : sqlIdentifierKey(column.name);
}

function numberAt(tokens: readonly SqlToken[], from: number, to: number): { value: number; real: boolean } | null {
  const signed = to - from === 2 && (isSqlPunct(tokens[from], "-") || isSqlPunct(tokens[from], "+"));
  const digits = tokens[to - 1];
  if (!(signed || to - from === 1) || digits?.kind !== "word" || !NUMBER.test(digits.text)) return null;
  const magnitude = Number(digits.text);
  if (!Number.isFinite(magnitude)) return null;
  return { value: isSqlPunct(tokens[from], "-") ? -magnitude : magnitude, real: digits.text.includes(".") };
}

function operandAt(table: SchemaTable, tokens: readonly SqlToken[], from: number, to: number): Operand | null {
  const only = tokens[from];
  if (to - from === 1 && only?.kind === "string") return { kind: "string", value: only.text.slice(1, -1).replaceAll("''", "'") };
  const number = numberAt(tokens, from, to);
  if (number !== null) return { kind: "number", ...number };
  if (isSqlWord(tokens[from], "LENGTH") && isSqlPunct(tokens[from + 1], "(") && isSqlPunct(tokens[to - 1], ")")) {
    const column = tableColumn(table, tokens, from + 2, to - 1);
    return column === null ? null : { kind: "length", column };
  }
  const column = tableColumn(table, tokens, from, to);
  return column === null ? null : { kind: "column", column };
}

function depthZeroIndex(tokens: readonly SqlToken[], matches: (token: SqlToken) => boolean, from = 0): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i += 1) {
    const token = tokens[i] as SqlToken;
    if (isSqlPunct(token, "(")) depth += 1;
    else if (isSqlPunct(token, ")")) depth -= 1;
    else if (depth === 0 && matches(token)) return i;
  }
  return -1;
}

function literalOf(operand: Operand): SeedLiteral | null {
  if (operand.kind === "string") return operand.value;
  if (operand.kind === "number") return operand.real ? new SqlReal(operand.value) : operand.value;
  return null;
}

function boundedBy(op: string, bound: number): SeedRange | null {
  if (op === "=" || op === "==") return { ...UNBOUNDED, min: bound, max: bound };
  if (op === "<=" || op === "<") return { ...UNBOUNDED, max: bound, maxOpen: op === "<" };
  if (op === ">=" || op === ">") return { ...UNBOUNDED, min: bound, minOpen: op === ">" };
  return null;
}

function readComparison(table: SchemaTable, tokens: readonly SqlToken[], at: number): Reading {
  const written = (tokens[at] as SqlToken).text;
  const before = operandAt(table, tokens, 0, at);
  const after = operandAt(table, tokens, at + 1, tokens.length);
  if (before === null || after === null) return emptyReading();
  const mirrored = literalOf(before) !== null && literalOf(after) === null;
  const [left, right, op] = mirrored ? [after, before, MIRRORED[written] ?? written] : [before, after, written];
  if (left.kind === "column" && right.kind === "column") {
    if (op === "=" || op === "==") return emptyReading();
    if (op === "<>" || op === "!=") return { ...emptyReading(), comparisons: [{ kind: "distinct", left: left.column, right: right.column }] };
    const strict = op === ">" || op === "<";
    const [greater, lesser] = op === "<" || op === "<=" ? [right.column, left.column] : [left.column, right.column];
    return { ...emptyReading(), comparisons: [{ kind: "order", greater, lesser, strict }] };
  }
  if (left.kind === "column" && (op === "=" || op === "==")) {
    const literal = literalOf(right);
    return literal === null ? emptyReading() : singleReading(left.column, { choices: [[literal]] });
  }
  if (right.kind !== "number" || (left.kind !== "length" && left.kind !== "column")) return emptyReading();
  const range = boundedBy(op, right.value);
  if (range === null) return emptyReading();
  return singleReading(left.column, left.kind === "length" ? { length: range } : { value: range });
}

function readBetween(table: SchemaTable, tokens: readonly SqlToken[], at: number): Reading {
  const and = depthZeroIndex(tokens, (token) => isSqlWord(token, "AND"), at + 1);
  const subject = operandAt(table, tokens, 0, at);
  const low = and === -1 ? null : numberAt(tokens, at + 1, and);
  const high = and === -1 ? null : numberAt(tokens, and + 1, tokens.length);
  if (subject === null || low === null || high === null || (subject.kind !== "length" && subject.kind !== "column")) return emptyReading();
  const range = { ...UNBOUNDED, min: low.value, max: high.value };
  return singleReading(subject.column, subject.kind === "length" ? { length: range } : { value: range });
}

function readIn(table: SchemaTable, tokens: readonly SqlToken[], at: number): Reading {
  const column = tableColumn(table, tokens, 0, at);
  const list = tokens.slice(at + 1);
  if (column === null || !isSqlPunct(list[0], "(") || unwrapSqlParens(list).length !== list.length - 2) return emptyReading();
  const items = splitSqlAtDepthZero(unwrapSqlParens(list), ",");
  const literals = items.map((item) => {
    const operand = operandAt(table, item, 0, item.length);
    return operand === null ? null : literalOf(operand);
  });
  if (literals.length === 0 || literals.some((literal) => literal === null)) return emptyReading();
  return singleReading(column, { choices: [literals as SeedLiteral[]] });
}

function readConjunct(table: SchemaTable, tokens: readonly SqlToken[]): Reading {
  const between = depthZeroIndex(tokens, (token) => isSqlWord(token, "BETWEEN"));
  if (between !== -1) return readBetween(table, tokens, between);
  const membership = depthZeroIndex(tokens, (token) => isSqlWord(token, "IN"));
  if (membership !== -1) return readIn(table, tokens, membership);
  const comparator = depthZeroIndex(tokens, (token) => token.kind === "punct" && COMPARATORS.has(token.text));
  return comparator === -1 ? emptyReading() : readComparison(table, tokens, comparator);
}

function conjuncts(tokens: readonly SqlToken[]): SqlToken[][] {
  const parts = splitSqlAtDepthZero(tokens, "AND");
  const joined: SqlToken[][] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? [];
    const next = parts[i + 1];
    const opensRange = sqlTokensAtDepthZero(part).some((token) => isSqlWord(token, "BETWEEN"));
    if (opensRange && next !== undefined) {
      joined.push([...part, AND, ...next]);
      i += 1;
    } else joined.push(part);
  }
  return joined;
}

function isNullTest(table: SchemaTable, tokens: readonly SqlToken[]): string | null {
  const n = tokens.length;
  if (!isSqlWord(tokens[n - 2], "IS") || !isSqlWord(tokens[n - 1], "NULL")) return null;
  return tableColumn(table, tokens, 0, n - 2);
}

function readNullable(table: SchemaTable, expression: readonly SqlToken[]): Reading {
  const sides = splitSqlAtDepthZero(expression, "OR");
  if (sides.length !== 2) return emptyReading();
  for (const [test, rest] of [sides, [...sides].reverse()]) {
    const column = isNullTest(table, unwrapSqlParens(test ?? []));
    if (column === null) continue;
    const reading = readExpression(table, rest ?? []);
    const ownColumn = reading.columns.size === 1 && reading.columns.has(column) && [...reading.unread].every((named) => named === column);
    if (reading.comparisons.length === 0 && ownColumn) return reading;
  }
  return emptyReading();
}

function namedColumns(table: SchemaTable, tokens: readonly SqlToken[]): Set<string> {
  return new Set(tokens.flatMap((_, i) => tableColumn(table, tokens, i, i + 1) ?? []));
}

function readOrUnread(table: SchemaTable, tokens: readonly SqlToken[], read: () => Reading): Reading {
  const reading = read();
  return isEmptyReading(reading) ? { ...emptyReading(), unread: namedColumns(table, tokens) } : reading;
}

function readExpression(table: SchemaTable, tokens: readonly SqlToken[]): Reading {
  const expression = unwrapSqlParens(tokens);
  if (sqlTokensAtDepthZero(expression).some((token) => isSqlWord(token, "OR"))) {
    return readOrUnread(table, expression, () => readNullable(table, expression));
  }
  const reading = emptyReading();
  for (const part of conjuncts(expression)) {
    const wrapped = unwrapSqlParens(part).length < part.length;
    addReading(reading, wrapped ? readExpression(table, part) : readOrUnread(table, part, () => readConjunct(table, part)));
  }
  return reading;
}

/** The CHECK predicates of `table` the seed can satisfy, and the columns each conjunct it cannot read names, less those a CHECK holds NOT NULL. @internal */
export function readSeedChecks(table: SchemaTable): SeedChecks {
  const tokens = spokenSqlTokens(table.sql);
  const reading = emptyReading();
  for (const body of sqlCheckBodies(tokens)) addReading(reading, readExpression(table, body));
  const refused = new Set(sqlCheckNullRefusals(tokens).map(sqlIdentifierKey));
  return { ...reading, unread: new Set([...reading.unread].filter((column) => !refused.has(column))) };
}

function tighterBound(a: number | null, aOpen: boolean, b: number | null, bOpen: boolean, sign: 1 | -1): [number | null, boolean] {
  if (a === null || b === null) return a === null ? [b, bOpen] : [a, aOpen];
  if (a === b) return [a, aOpen || bOpen];
  return (a - b) * sign > 0 ? [a, aOpen] : [b, bOpen];
}

function intersectRanges(a: SeedRange, b: SeedRange): SeedRange {
  const [min, minOpen] = tighterBound(a.min, a.minOpen, b.min, b.minOpen, 1);
  const [max, maxOpen] = tighterBound(a.max, a.maxOpen, b.max, b.maxOpen, -1);
  return { min, max, minOpen, maxOpen };
}

/** The requirement both `a` and `b` place on one value. @internal */
export function mergeSeedRequirements(a: SeedRequirement, b: SeedRequirement): SeedRequirement {
  return { length: intersectRanges(a.length, b.length), value: intersectRanges(a.value, b.value), choices: [...a.choices, ...b.choices] };
}

function sameLiteral(a: SeedLiteral, b: SeedLiteral): boolean {
  if (a instanceof SqlReal || b instanceof SqlReal) return a instanceof SqlReal && b instanceof SqlReal && a.value === b.value;
  return typeof a === typeof b && a === b;
}

function within(range: SeedRange, n: number): boolean {
  const aboveMin = range.min === null || (range.minOpen ? n > range.min : n >= range.min);
  return aboveMin && (range.max === null || (range.maxOpen ? n < range.max : n <= range.max));
}

function meetsRanges(candidate: SeedLiteral, requirement: SeedRequirement): boolean {
  if (typeof candidate === "string") return within(requirement.length, [...candidate].length);
  const n = candidate instanceof SqlReal ? candidate.value : candidate;
  return within(requirement.length, String(n).length) && within(requirement.value, n);
}

function isWritableNumber(n: number, wrapped: boolean): boolean {
  return Number.isFinite(n) && (wrapped || !Number.isInteger(n) || Number.isSafeInteger(n));
}

function isWritableChoice(candidate: SeedLiteral, affinity: SqlAffinity): boolean {
  if (typeof candidate === "string" || affinity === "TEXT") return true;
  const wrapped = candidate instanceof SqlReal;
  return isWritableNumber(wrapped ? candidate.value : candidate, affinity === "REAL" || (wrapped && affinity === "BLOB"));
}

function isBounded(range: SeedRange): boolean {
  return range.min !== null || range.max !== null;
}

function wholePick(range: SeedRange, base: number): number {
  const lowest = range.min === null ? Number.NEGATIVE_INFINITY : range.minOpen ? Math.floor(range.min) + 1 : Math.ceil(range.min);
  const highest = range.max === null ? Number.POSITIVE_INFINITY : range.maxOpen ? Math.ceil(range.max) - 1 : Math.floor(range.max);
  return Math.max(lowest, Math.min(base, highest));
}

function realPick(range: SeedRange): number {
  const clamped = Math.max(range.min ?? Number.NEGATIVE_INFINITY, Math.min(1, range.max ?? Number.POSITIVE_INFINITY));
  if (within(range, clamped)) return clamped;
  if (range.min !== null && range.max !== null) return range.min < range.max ? (range.min + range.max) / 2 : range.min;
  if (range.min !== null) return range.min + 1;
  return (range.max ?? 1) - 1;
}

/** The seed value of a column of `affinity` that meets `requirement`, or the affinity's constant where it reads nothing or derives a value the seed cannot write. @internal */
export function deriveSeedValue(requirement: SeedRequirement | undefined, affinity: SqlAffinity): unknown {
  if (requirement === undefined) return SEED_VALUE[affinity];
  const [first, ...others] = requirement.choices;
  if (first !== undefined) {
    const candidates = first.filter(
      (literal) => isWritableChoice(literal, affinity) && others.every((list) => list.some((other) => sameLiteral(literal, other))),
    );
    return candidates.find((candidate) => meetsRanges(candidate, requirement)) ?? candidates[0] ?? SEED_VALUE[affinity];
  }
  if ((affinity === "TEXT" || affinity === "BLOB") && isBounded(requirement.length)) {
    const length = Math.max(0, wholePick(requirement.length, affinity === "TEXT" ? 10 : 1));
    if (length > SEED_LENGTH_CAP) return SEED_VALUE[affinity];
    return affinity === "TEXT" ? "forge-seed".repeat(Math.ceil(length / 10)).slice(0, length) : new Uint8Array(length);
  }
  if (affinity === "REAL" && isBounded(requirement.value)) {
    const value = realPick(requirement.value);
    return Number.isFinite(value) ? new SqlReal(value) : SEED_VALUE[affinity];
  }
  if (affinity !== "TEXT" && affinity !== "BLOB" && isBounded(requirement.value)) {
    const value = wholePick(requirement.value, 1);
    return Number.isSafeInteger(value) ? value : SEED_VALUE[affinity];
  }
  return SEED_VALUE[affinity];
}

function numericValue(value: unknown): number | null {
  if (value instanceof SqlReal) return value.value;
  return typeof value === "number" ? value : null;
}

function rewrapped(was: unknown, value: number): unknown {
  return was instanceof SqlReal ? new SqlReal(value) : value;
}

function nudged(out: Map<string, unknown>, column: string, value: number): boolean {
  const was = out.get(column);
  if (!isWritableNumber(value, was instanceof SqlReal)) return false;
  out.set(column, rewrapped(was, value));
  return true;
}

function sameStored(a: unknown, b: unknown): boolean {
  const [x, y] = [numericValue(a), numericValue(b)];
  if (x !== null || y !== null) return x === y;
  if (a instanceof Uint8Array && b instanceof Uint8Array) return a.length === b.length && a.every((byte, i) => byte === b[i]);
  return a === b;
}

function altered(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    const bytes = value.length === 0 ? new Uint8Array(1) : new Uint8Array(value);
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
    return bytes;
  }
  if (typeof value !== "string") return undefined;
  const points = [...value];
  return points.length === 0 ? "x" : `${points.slice(0, -1).join("")}${points.at(-1) === "x" ? "y" : "x"}`;
}

function satisfyOrder(
  out: Map<string, unknown>,
  greater: string,
  lesser: string,
  strict: boolean,
  adjustable: (column: string) => boolean,
): boolean {
  const g = numericValue(out.get(greater));
  const l = numericValue(out.get(lesser));
  if (g === null || l === null || (strict ? g > l : g >= l)) return false;
  const step = strict ? 1 : 0;
  return (adjustable(greater) && nudged(out, greater, l + step)) || (adjustable(lesser) && nudged(out, lesser, g - step));
}

function satisfyDistinct(out: Map<string, unknown>, left: string, right: string, adjustable: (column: string) => boolean): boolean {
  if (!out.has(left) || !out.has(right) || out.get(left) === null || !sameStored(out.get(left), out.get(right))) return false;
  const moved = [right, left].find(adjustable);
  if (moved === undefined) return false;
  const n = numericValue(out.get(moved));
  if (n !== null) return nudged(out, moved, n + 1);
  const changed = altered(out.get(moved));
  if (changed === undefined) return false;
  out.set(moved, changed);
  return true;
}

/** `row` with each column `adjustable` admits moved until every comparison holds or a bounded number of passes runs out, a distinct pair keeping each value's length. @internal */
export function satisfySeedComparisons(
  row: ReadonlyMap<string, unknown>,
  comparisons: readonly SeedComparison[],
  adjustable: (column: string) => boolean,
): Map<string, unknown> {
  const out = new Map(row);
  for (let pass = 0, changed = true; changed && pass <= comparisons.length; pass += 1) {
    changed = false;
    for (const comparison of comparisons) {
      const moved =
        comparison.kind === "order"
          ? satisfyOrder(out, comparison.greater, comparison.lesser, comparison.strict, adjustable)
          : satisfyDistinct(out, comparison.left, comparison.right, adjustable);
      changed ||= moved;
    }
  }
  return out;
}
