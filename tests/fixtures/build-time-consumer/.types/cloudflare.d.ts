// Stands in for the `wrangler types` output an application generates here: the Worker globals forge's source names, and workerd's
// `instantiate(module)` overload, which shadows lib.dom's bytes overload in any program that also loads these types.
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

declare namespace WebAssembly {
  function instantiate(module: Module, imports?: Imports): Promise<Instance>;
}
