import { base64DecodeOrNull, base64Encode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type {
  StructuredBareItem,
  StructuredDictionary,
  StructuredFieldError,
  StructuredInnerList,
  StructuredItem,
  StructuredParameters,
} from "./types";

const KEY_START = /[a-z*]/;
const KEY_CHAR = /[a-z0-9_\-.*]/;
const DIGIT = /[0-9]/;
const TOKEN_START = /[a-zA-Z*]/;
const TOKEN_CHAR = /[!#$%&'*+\-.^_`|~0-9a-zA-Z:/]/;
const BYTE_SEQUENCE_CHAR = /[A-Za-z0-9+/=]/;
const INTEGER_DIGITS_MAX = 15;

interface FieldCursor {
  readonly header: string;
  readonly input: string;
  readonly end: number;
  offset: number;
  member: string | undefined;
}

type Parsed<T> = Result<T, StructuredFieldError>;

function openCursor(header: string, value: string): FieldCursor {
  let end = value.length;
  while (end > 0 && value[end - 1] === " ") end--;
  const cursor: FieldCursor = { header, input: value, end, offset: 0, member: undefined };
  skipSpaces(cursor);
  return cursor;
}

function failAt(cursor: FieldCursor, problem: string, offset = cursor.offset): Parsed<never> {
  const memberClause = cursor.member === undefined ? "" : `member "${cursor.member}": `;
  return err({ header: cursor.header, member: cursor.member, offset, message: `${cursor.header}: ${memberClause}${problem} at offset ${offset}` });
}

function peek(cursor: FieldCursor): string | undefined {
  return cursor.offset < cursor.end ? cursor.input[cursor.offset] : undefined;
}

function matches(char: string | undefined, pattern: RegExp): char is string {
  return char !== undefined && pattern.test(char);
}

function skipSpaces(cursor: FieldCursor): void {
  while (peek(cursor) === " ") cursor.offset++;
}

function skipOptionalWhitespace(cursor: FieldCursor): void {
  while (peek(cursor) === " " || peek(cursor) === "\t") cursor.offset++;
}

function parseKey(cursor: FieldCursor): Parsed<string> {
  const start = cursor.offset;
  if (!matches(peek(cursor), KEY_START)) return failAt(cursor, "expected a key");
  while (matches(peek(cursor), KEY_CHAR)) cursor.offset++;
  return ok(cursor.input.slice(start, cursor.offset));
}

function parseInteger(cursor: FieldCursor): Parsed<StructuredBareItem> {
  const negative = peek(cursor) === "-";
  if (negative) cursor.offset++;
  if (!matches(peek(cursor), DIGIT)) return failAt(cursor, "expected a digit");
  const start = cursor.offset;
  while (matches(peek(cursor), DIGIT)) {
    if (cursor.offset - start === INTEGER_DIGITS_MAX) return failAt(cursor, `integer has more than ${INTEGER_DIGITS_MAX} digits`);
    cursor.offset++;
  }
  if (peek(cursor) === ".") return failAt(cursor, "decimals are not supported");
  const magnitude = Number(cursor.input.slice(start, cursor.offset));
  return ok({ type: "integer", value: negative ? -magnitude : magnitude });
}

function parseString(cursor: FieldCursor): Parsed<StructuredBareItem> {
  cursor.offset++;
  let decoded = "";
  for (let char = peek(cursor); char !== undefined; char = peek(cursor)) {
    if (char === '"') {
      cursor.offset++;
      return ok({ type: "string", value: decoded });
    }
    if (char === "\\") {
      cursor.offset++;
      const escaped = peek(cursor);
      if (escaped === undefined) break;
      if (escaped !== '"' && escaped !== "\\") return failAt(cursor, "invalid escape in string");
      decoded += escaped;
    } else {
      const code = char.charCodeAt(0);
      if (code < 0x20 || code > 0x7e) return failAt(cursor, "invalid character in string");
      decoded += char;
    }
    cursor.offset++;
  }
  return failAt(cursor, "unterminated string");
}

function parseToken(cursor: FieldCursor): Parsed<StructuredBareItem> {
  const start = cursor.offset;
  cursor.offset++;
  while (matches(peek(cursor), TOKEN_CHAR)) cursor.offset++;
  return ok({ type: "token", value: cursor.input.slice(start, cursor.offset) });
}

function parseByteSequence(cursor: FieldCursor): Parsed<StructuredBareItem> {
  const opening = cursor.offset;
  cursor.offset++;
  const start = cursor.offset;
  for (let char = peek(cursor); char !== ":"; char = peek(cursor)) {
    if (char === undefined) return failAt(cursor, "unterminated byte sequence");
    if (!BYTE_SEQUENCE_CHAR.test(char)) return failAt(cursor, "invalid byte sequence");
    cursor.offset++;
  }
  const bytes = base64DecodeOrNull(cursor.input.slice(start, cursor.offset));
  cursor.offset++;
  if (bytes === null) return failAt(cursor, "invalid byte sequence", opening);
  return ok({ type: "bytes", value: bytes });
}

function parseBoolean(cursor: FieldCursor): Parsed<StructuredBareItem> {
  cursor.offset++;
  const char = peek(cursor);
  if (char !== "0" && char !== "1") return failAt(cursor, "invalid boolean");
  cursor.offset++;
  return ok({ type: "boolean", value: char === "1" });
}

function parseBareItem(cursor: FieldCursor): Parsed<StructuredBareItem> {
  const char = peek(cursor);
  if (char === "-" || matches(char, DIGIT)) return parseInteger(cursor);
  if (char === '"') return parseString(cursor);
  if (matches(char, TOKEN_START)) return parseToken(cursor);
  if (char === ":") return parseByteSequence(cursor);
  if (char === "?") return parseBoolean(cursor);
  if (char === "@" || char === "%") return failAt(cursor, "unsupported item type");
  return failAt(cursor, "expected an item");
}

function parseParameters(cursor: FieldCursor): Parsed<StructuredParameters> {
  const params = new Map<string, StructuredBareItem>();
  while (peek(cursor) === ";") {
    cursor.offset++;
    skipSpaces(cursor);
    const key = parseKey(cursor);
    if (!key.ok) return key;
    let value: StructuredBareItem = { type: "boolean", value: true };
    if (peek(cursor) === "=") {
      cursor.offset++;
      const bare = parseBareItem(cursor);
      if (!bare.ok) return bare;
      value = bare.data;
    }
    params.set(key.data, value);
  }
  return ok(params);
}

function parseItem(cursor: FieldCursor): Parsed<StructuredItem> {
  const value = parseBareItem(cursor);
  if (!value.ok) return value;
  const params = parseParameters(cursor);
  if (!params.ok) return params;
  return ok({ kind: "item", value: value.data, params: params.data });
}

function parseInnerList(cursor: FieldCursor): Parsed<StructuredInnerList> {
  cursor.offset++;
  const items: StructuredItem[] = [];
  for (;;) {
    skipSpaces(cursor);
    if (peek(cursor) === undefined) return failAt(cursor, 'expected ")" or a space in an inner list');
    if (peek(cursor) === ")") {
      cursor.offset++;
      const params = parseParameters(cursor);
      if (!params.ok) return params;
      return ok({ kind: "inner-list", items, params: params.data });
    }
    const item = parseItem(cursor);
    if (!item.ok) return item;
    items.push(item.data);
    const next = peek(cursor);
    if (next !== " " && next !== ")") return failAt(cursor, 'expected ")" or a space in an inner list');
  }
}

function parseMemberValue(cursor: FieldCursor): Parsed<StructuredItem | StructuredInnerList> {
  if (peek(cursor) !== "=") {
    const params = parseParameters(cursor);
    if (!params.ok) return params;
    return ok({ kind: "item", value: { type: "boolean", value: true }, params: params.data });
  }
  cursor.offset++;
  return peek(cursor) === "(" ? parseInnerList(cursor) : parseItem(cursor);
}

/** Parses an RFC 8941 Dictionary field value, naming `header` and the failing member in any error. @internal */
export function parseStructuredDictionary(header: string, value: string): Result<StructuredDictionary, StructuredFieldError> {
  const cursor = openCursor(header, value);
  const dictionary = new Map<string, StructuredItem | StructuredInnerList>();
  while (peek(cursor) !== undefined) {
    cursor.member = undefined;
    const key = parseKey(cursor);
    if (!key.ok) return key;
    cursor.member = key.data;
    const member = parseMemberValue(cursor);
    if (!member.ok) return member;
    dictionary.set(key.data, member.data);
    cursor.member = undefined;
    skipOptionalWhitespace(cursor);
    if (peek(cursor) === undefined) break;
    if (peek(cursor) !== ",") return failAt(cursor, 'expected "," between members');
    cursor.offset++;
    skipOptionalWhitespace(cursor);
    if (peek(cursor) === undefined) return failAt(cursor, "trailing comma");
  }
  return ok(dictionary);
}

/** Parses an RFC 8941 Item field value, naming `header` in any error. @internal */
export function parseStructuredItem(header: string, value: string): Result<StructuredItem, StructuredFieldError> {
  const cursor = openCursor(header, value);
  const item = parseItem(cursor);
  if (!item.ok) return item;
  if (peek(cursor) !== undefined) return failAt(cursor, "trailing characters after the item");
  return item;
}

function serializeBareItem(item: StructuredBareItem): string {
  switch (item.type) {
    case "integer":
      return String(item.value);
    case "string":
      return `"${item.value.replace(/[\\"]/g, "\\$&")}"`;
    case "token":
      return item.value;
    case "bytes":
      return `:${base64Encode(item.value)}:`;
    case "boolean":
      return item.value ? "?1" : "?0";
  }
}

function serializeParameters(params: StructuredParameters): string {
  return [...params].map(([key, value]) => (value.type === "boolean" && value.value ? `;${key}` : `;${key}=${serializeBareItem(value)}`)).join("");
}

/** Serializes an RFC 8941 Item with its parameters (RFC 8941 §4.1.3). @internal */
export function serializeStructuredItem(item: StructuredItem): string {
  return serializeBareItem(item.value) + serializeParameters(item.params);
}

/** Serializes an RFC 8941 Inner List with its parameters (RFC 8941 §4.1.1.1). @internal */
export function serializeStructuredInnerList(list: StructuredInnerList): string {
  return `(${list.items.map(serializeStructuredItem).join(" ")})${serializeParameters(list.params)}`;
}
