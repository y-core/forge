import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { JsonPath, JsoncMember, JsoncNode, JsoncParseError } from "./types";

/** Renders a path the way a user would point at it: `kv_namespaces[0].id`. */
export function formatPath(path: JsonPath): string {
  return path.reduce<string>((acc, seg) => (typeof seg === "number" ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : String(seg)), "");
}

const isWs = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

/** Advances past a run of whitespace and comments. */
export function skipTrivia(src: string, i: number): number {
  const len = src.length;
  while (i < len) {
    if (isWs(src[i])) {
      i++;
      continue;
    }
    const afterComment = scanComment(src, i);
    if (afterComment === undefined) break;
    i = afterComment;
  }
  return i;
}

/** Advances past exactly one comment at `i`, or returns undefined when none starts there. */
export function scanComment(src: string, i: number): number | undefined {
  const len = src.length;
  if (src[i] !== "/") return undefined;

  if (src[i + 1] === "/") {
    let j = i + 2;
    while (j < len && src[j] !== "\n") j++;
    return j;
  }

  if (src[i + 1] === "*") {
    let j = i + 2;
    while (j < len) {
      if (src[j] === "*" && src[j + 1] === "/") return j + 2;
      j++;
    }
    return j;
  }

  return undefined;
}

/** Scans a string literal from its opening quote, returning the offset just past the closing quote. */
export function scanString(src: string, i: number): number {
  const len = src.length;
  i++;
  while (i < len) {
    const c = src[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === '"') return i + 1;
    i++;
  }
  return i;
}

function isTrailingComma(src: string, i: number): boolean {
  const next = src[skipTrivia(src, i + 1)];
  return next === "}" || next === "]";
}

/** Strips comments and trailing commas, yielding text `JSON.parse` accepts. */
export function stripJsonc(src: string): string {
  let out = "";
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];

    if (ch === '"') {
      const end = scanString(src, i);
      out += src.slice(i, end);
      i = end;
      continue;
    }

    if (ch === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      i = skipTrivia(src, i);
      continue;
    }

    if (ch === "," && isTrailingComma(src, i)) {
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/** How many comments the source carries — reported when a write would destroy them. */
export function countComments(src: string): number {
  let count = 0;
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === '"') {
      i = scanString(src, i);
      continue;
    }
    const afterComment = scanComment(src, i);
    if (afterComment !== undefined) {
      count++;
      i = afterComment;
      continue;
    }
    i++;
  }
  return count;
}

class ParseFailure extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(message);
    this.offset = offset;
  }
}

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function closesString(src: string, open: number, end: number): boolean {
  if (end > src.length || end - 1 <= open || src[end - 1] !== '"') return false;
  let backslashes = 0;
  while (src[end - 2 - backslashes] === "\\" && end - 2 - backslashes > open) backslashes++;
  return backslashes % 2 === 0;
}

function parseValue(src: string, i: number): { node: JsoncNode; next: number } {
  i = skipTrivia(src, i);
  const ch = src[i];

  if (ch === undefined) throw new ParseFailure("unexpected end of input", i);
  if (ch === "{") return parseObject(src, i);
  if (ch === "[") return parseArray(src, i);
  if (ch === '"') {
    const end = scanString(src, i);
    if (!closesString(src, i, end)) throw new ParseFailure("unterminated string", i);
    return { node: { kind: "string", start: i, end }, next: end };
  }

  const start = i;
  while (i < src.length) {
    const c = src[i];
    if (isWs(c) || c === "," || c === "}" || c === "]" || (c === "/" && (src[i + 1] === "/" || src[i + 1] === "*"))) break;
    i++;
  }
  if (i === start) throw new ParseFailure(`unexpected character ${JSON.stringify(ch)}`, i);

  const raw = src.slice(start, i);
  if (raw === "true" || raw === "false") return { node: { kind: "boolean", start, end: i }, next: i };
  if (raw === "null") return { node: { kind: "null", start, end: i }, next: i };
  if (!JSON_NUMBER.test(raw)) throw new ParseFailure(`unexpected token ${JSON.stringify(raw)}`, start);
  return { node: { kind: "number", start, end: i }, next: i };
}

function parseObject(src: string, i: number): { node: JsoncNode; next: number } {
  const start = i;
  i++;
  const members: JsoncMember[] = [];

  for (;;) {
    i = skipTrivia(src, i);
    if (src[i] === "}") return { node: { kind: "object", start, end: i + 1, members }, next: i + 1 };
    if (i >= src.length) throw new ParseFailure("unterminated object", i);

    if (src[i] !== '"') throw new ParseFailure("expected a quoted key", i);
    const keyStart = i;
    const keyEnd = scanString(src, i);
    let key: string;
    try {
      key = JSON.parse(src.slice(keyStart, keyEnd)) as string;
    } catch {
      throw new ParseFailure("malformed key", keyStart);
    }

    i = skipTrivia(src, keyEnd);
    if (src[i] !== ":") throw new ParseFailure("expected ':' after key", i);
    i++;

    const { node, next } = parseValue(src, i);
    members.push({ key, keyStart, keyEnd, value: node, end: node.end });
    i = skipTrivia(src, next);

    if (src[i] === ",") {
      i++;
      continue;
    }
    if (src[i] === "}") return { node: { kind: "object", start, end: i + 1, members }, next: i + 1 };
    throw new ParseFailure("expected ',' or '}'", i);
  }
}

function parseArray(src: string, i: number): { node: JsoncNode; next: number } {
  const start = i;
  i++;
  const elements: JsoncNode[] = [];

  for (;;) {
    i = skipTrivia(src, i);
    if (src[i] === "]") return { node: { kind: "array", start, end: i + 1, elements }, next: i + 1 };
    if (i >= src.length) throw new ParseFailure("unterminated array", i);

    const { node, next } = parseValue(src, i);
    elements.push(node);
    i = skipTrivia(src, next);

    if (src[i] === ",") {
      i++;
      continue;
    }
    if (src[i] === "]") return { node: { kind: "array", start, end: i + 1, elements }, next: i + 1 };
    throw new ParseFailure("expected ',' or ']'", i);
  }
}

/** Parses `src` into a span tree. */
export function parseJsoncTree(src: string): Result<JsoncNode, JsoncParseError> {
  try {
    const { node, next } = parseValue(src, 0);
    const rest = skipTrivia(src, next);
    if (rest < src.length) {
      return err({ message: "trailing content after the root value", offset: rest });
    }
    return ok(node);
  } catch (e) {
    if (e instanceof ParseFailure) return err({ message: e.message, offset: e.offset });
    throw e;
  }
}

/** Looks up the member named `key` on an object node. */
export function findMember(node: JsoncNode, key: string): JsoncMember | undefined {
  return node.kind === "object" ? node.members.find((m) => m.key === key) : undefined;
}
