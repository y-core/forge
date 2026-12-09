// Generated from src/result/mod.ts by `bun run gen:bundles` — do not edit.

// src/result/result.ts
var UNCONVERTIBLE_MESSAGE = "a thrown value with no string form";
function convertToError(thrown) {
  if (thrown instanceof Error) return thrown;
  try {
    return new Error(String(thrown));
  } catch {
    return new Error(UNCONVERTIBLE_MESSAGE, { cause: thrown });
  }
}
function ok(data) {
  return { ok: true, data };
}
function err(error) {
  return { ok: false, error };
}
function captureResult(arg) {
  if (typeof arg === "function") {
    let val;
    try {
      val = arg();
    } catch (thrown) {
      return { ok: false, error: convertToError(thrown) };
    }
    if (val instanceof Promise) {
      return val.then(
        (data) => ({ ok: true, data }),
        (thrown) => ({ ok: false, error: convertToError(thrown) })
      );
    }
    return { ok: true, data: val };
  }
  return arg.then(
    (data) => ({ ok: true, data }),
    (thrown) => ({ ok: false, error: convertToError(thrown) })
  );
}
export {
  captureResult,
  convertToError,
  err,
  ok
};
