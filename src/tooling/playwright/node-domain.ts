import { createRequire } from "node:module";

type LoadModule = (id: string) => unknown;

/** Loads `node:domain` through `load`. @internal */
export function preloadNodeDomain(load: LoadModule = createRequire(import.meta.url)): void {
  load("node:domain");
}
