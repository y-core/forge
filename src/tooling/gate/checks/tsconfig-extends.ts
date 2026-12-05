import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** The files a tsconfig in `dir` extends through `value`, in the order written; a package specifier, or a path naming no file, resolves to none. @internal */
export function extendedConfigs(dir: string, value: unknown): string[] {
  const specifiers = Array.isArray(value) ? value : [value];
  return specifiers.flatMap((specifier) => {
    if (typeof specifier !== "string" || !(specifier.startsWith(".") || isAbsolute(specifier))) return [];
    const path = resolve(dir, specifier);
    const file = [path, `${path}.json`].find(isFile);
    return file === undefined ? [] : [file];
  });
}
