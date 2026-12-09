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
