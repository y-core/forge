/** What D1 throws for a query text or a batch that holds no statement. @internal */
export const D1_NO_STATEMENT = "D1_ERROR: No SQL statements detected.";

function isByteArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((byte) => typeof byte === "number" && byte >= 0 && byte < 256);
}

function isD1BindValue(value: unknown): boolean {
  const type = typeof value;
  if (type === "number" || type === "string" || type === "boolean" || value === null) return true;
  return isByteArray(value) || value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

/** Throws D1's own `D1_TYPE_ERROR` for a value a real D1 `bind` refuses. @internal */
export function assertD1BindValues(values: readonly unknown[]): void {
  for (const value of values) {
    if (!isD1BindValue(value)) throw new Error(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${String(value)}'`);
  }
}

/** The value a D1 `bind` hands SQLite: a boolean as a number, a buffer or a byte array as bytes, and a number that is not finite as NULL. @internal */
export function convertD1BindValue(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  // D1 reads a view element by element, so a `Uint16Array` keeps each low byte and a `DataView`, which has none, stores nothing.
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return Uint8Array.from(Array.from(value as unknown as ArrayLike<number>));
  return value;
}
