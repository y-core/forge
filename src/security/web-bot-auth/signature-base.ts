import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { parseStructuredDictionary, serializeStructuredInnerList, serializeStructuredItem } from "./structured-field";
import type { FieldDictionaryReader, SignatureBaseFailure, StructuredDictionary, StructuredInnerList, StructuredItem } from "./types";

const FIELD_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
const BASE_VALUE = /^[\t\x20-\x7e]*$/;

type ComponentValue = Result<string, SignatureBaseFailure["reason"]>;

function readDerivedComponent(request: Request, name: string): ComponentValue {
  const url = new URL(request.url);
  switch (name) {
    case "@method":
      return ok(request.method);
    case "@target-uri":
      return ok(request.url);
    case "@authority":
      return ok(url.host);
    case "@path":
      return ok(url.pathname === "" ? "/" : url.pathname);
    case "@query":
      return ok(`?${url.search.slice(1)}`);
    default:
      return err("unsupported-component");
  }
}

function readFieldMember(readDictionary: FieldDictionaryReader, name: string, key: string): ComponentValue {
  const member = readDictionary(name)?.get(key);
  if (member === undefined) return err("component-missing");
  return ok(member.kind === "inner-list" ? serializeStructuredInnerList(member) : serializeStructuredItem(member));
}

function readFieldComponent(request: Request, readDictionary: FieldDictionaryReader, name: string, item: StructuredItem): ComponentValue {
  if (!FIELD_NAME.test(name)) return err("malformed-component");
  if (item.params.size === 0) {
    const value = request.headers.get(name);
    return value === null ? err("component-missing") : ok(value);
  }
  const key = item.params.get("key");
  if (item.params.size !== 1 || key?.type !== "string") return err("unsupported-component");
  return readFieldMember(readDictionary, name, key.value);
}

function readComponent(request: Request, readDictionary: FieldDictionaryReader, name: string, item: StructuredItem): ComponentValue {
  if (!name.startsWith("@")) return readFieldComponent(request, readDictionary, name, item);
  if (item.params.size !== 0) return err("unsupported-component");
  return readDerivedComponent(request, name);
}

/** Creates a reader that parses each of `request`'s fields as a Dictionary at most once, answering `undefined` when it is absent or unparseable. @internal */
export function createFieldDictionaryReader(request: Request): FieldDictionaryReader {
  const parsed = new Map<string, StructuredDictionary | undefined>();
  return (name) => {
    if (parsed.has(name)) return parsed.get(name);
    const raw = request.headers.get(name);
    const dictionary = raw === null ? undefined : parseStructuredDictionary(name, raw);
    const answer = dictionary?.ok === true ? dictionary.data : undefined;
    parsed.set(name, answer);
    return answer;
  };
}

/** Composes the RFC 9421 §2.5 signature base for the components `params` covers, ending in its `@signature-params` line; `readDictionary` answers each keyed field. @internal */
export function composeSignatureBase(
  request: Request,
  params: StructuredInnerList,
  readDictionary: FieldDictionaryReader,
): Result<string, SignatureBaseFailure> {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const item of params.items) {
    const component = serializeStructuredItem(item);
    if (item.value.type !== "string") return err({ reason: "malformed-component", component });
    if (seen.has(component)) return err({ reason: "duplicate-component", component });
    seen.add(component);
    const value = readComponent(request, readDictionary, item.value.value, item);
    if (!value.ok) return err({ reason: value.error, component });
    if (!BASE_VALUE.test(value.data)) return err({ reason: "malformed-component", component });
    lines.push(`${component}: ${value.data}`);
  }
  lines.push(`"@signature-params": ${serializeStructuredInnerList(params)}`);
  return ok(lines.join("\n"));
}
