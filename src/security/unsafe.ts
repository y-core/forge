/** CSP opt-out placeholder for `'unsafe-inline'` — makes the per-request nonce decorative. @public */
export const unsafeInline: unique symbol = Symbol("@y-core/forge/csp-unsafe-inline");

/** CSP opt-out placeholder for `'unsafe-eval'` — re-enables `new Function` and `eval`. @public */
export const unsafeEval: unique symbol = Symbol("@y-core/forge/csp-unsafe-eval");

/** CSP opt-out placeholder for `'unsafe-hashes'` — admits hashed inline event handlers. @public */
export const unsafeHashes: unique symbol = Symbol("@y-core/forge/csp-unsafe-hashes");

/** CSP opt-out placeholder for `'wasm-unsafe-eval'` — WebAssembly compilation only. @public */
export const wasmUnsafeEval: unique symbol = Symbol("@y-core/forge/csp-wasm-unsafe-eval");

/** Each placeholder beside the string spelling the validator refuses and the export name its message names. @internal */
export const UNSAFE_CSP_SOURCES = [
  { placeholder: unsafeInline, token: "'unsafe-inline'", exportName: "unsafeInline" },
  { placeholder: unsafeEval, token: "'unsafe-eval'", exportName: "unsafeEval" },
  { placeholder: unsafeHashes, token: "'unsafe-hashes'", exportName: "unsafeHashes" },
  { placeholder: wasmUnsafeEval, token: "'wasm-unsafe-eval'", exportName: "wasmUnsafeEval" },
] as const satisfies readonly { placeholder: symbol; token: string; exportName: string }[];
