import type { Manifest } from "./types";

/** Creates a manifest over `data`, serving unmapped keys from `prefix` unchanged. @public */
export function createManifest(data: Record<string, string>, prefix: string): Manifest {
  const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return {
    path(key: string): string {
      const lookup = key.startsWith("/") ? key.slice(1) : key;
      const mapped = Object.hasOwn(data, lookup) ? data[lookup] : undefined;
      const resolved = mapped ?? lookup;
      return `${base}/${resolved}`;
    },
  };
}
