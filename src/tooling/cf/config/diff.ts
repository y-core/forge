import type { JsonPath, JsonValue, Primitive } from "../../cli/types";
import type { ConfigDiff } from "./types";

export type { JsonPath, Primitive };

function isPrimitive(v: unknown): v is Primitive {
  return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPrimitiveArray(v: unknown): v is Primitive[] {
  return Array.isArray(v) && v.every(isPrimitive);
}

// A container is written whole only when no array in it holds an object: the writer has no way
// to splice one element of such an array, so a whole one would hide which element changed.
function isWritableWhole(v: unknown): v is JsonValue {
  if (isPrimitive(v) || isPrimitiveArray(v)) return true;
  return isPlainObject(v) && Object.values(v).every(isWritableWhole);
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/** A general deep diff between the config as parsed and the config as the handlers left it. */
export function diffConfig(original: unknown, updated: unknown, path: JsonPath = []): ConfigDiff[] {
  if (Object.is(original, updated)) return [];

  if (isPrimitive(original) && isPrimitive(updated)) {
    return original === updated ? [] : [{ kind: "set", path, value: updated }];
  }

  if (Array.isArray(original) && Array.isArray(updated)) {
    if (original.length !== updated.length) {
      if (isPrimitiveArray(original) && isPrimitiveArray(updated)) return [{ kind: "set", path, value: updated }];
      return [{ kind: "unsupported", path, reason: `array length changed (${original.length} → ${updated.length})` }];
    }
    return original.flatMap((item, i) => diffConfig(item, updated[i], [...path, i]));
  }

  if (isPlainObject(original) && isPlainObject(updated)) {
    const diffs: ConfigDiff[] = [];

    for (const key of Object.keys(original)) {
      if (!(key in updated)) {
        diffs.push({ kind: "unsupported", path: [...path, key], reason: "key removed" });
      }
    }

    for (const [key, next] of Object.entries(updated)) {
      const here: JsonPath = [...path, key];
      if (!(key in original)) {
        if (isWritableWhole(next)) diffs.push({ kind: "set", path: here, value: next });
        else diffs.push({ kind: "unsupported", path: here, reason: `added ${typeName(next)} value` });
        continue;
      }
      diffs.push(...diffConfig((original as Record<string, unknown>)[key], next, here));
    }

    return diffs;
  }

  return [{ kind: "unsupported", path, reason: `type changed (${typeName(original)} → ${typeName(updated)})` }];
}
