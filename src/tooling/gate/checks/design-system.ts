import { readFileSync } from "node:fs";
import { dirname } from "node:path";

import { stylesheetPath } from "../../assets/css-declaration";
import type { DesignSystem } from "./types";

// A specifier the compiler cannot read keeps the optional peer out of a consumer's type-check.
const TAILWIND = "tailwindcss";

/** Whether `tailwindcss` can be resolved — a derivation is unrunnable without it, and it is an optional peer. @public */
export function hasTailwind(): boolean {
  try {
    import.meta.resolve(TAILWIND);
    return true;
  } catch {
    return false;
  }
}

/** Turns a `file://` URL into a path, and leaves a path alone. @public */
export const convertFileUrlToPath = (url: string): string => (url.startsWith("file://") ? new URL(url).pathname : url);

// `loadModule` throws rather than returning a stub: forge's stylesheet uses no `@plugin`/`@config`,
// and a silent no-op would hide the day it does.
/** Compiles the stylesheet at `entry` into the design system it declares. @public */
export async function loadDesignSystem(entry: string): Promise<DesignSystem> {
  const { __unstable__loadDesignSystem } = (await import(TAILWIND)) as {
    __unstable__loadDesignSystem: (css: string, options: unknown) => Promise<DesignSystem>;
  };

  const loadStylesheet = async (id: string, base: string): Promise<{ path: string; base: string; content: string }> => {
    const path = stylesheetPath(id, base);
    return { path, base: dirname(path), content: readFileSync(path, "utf-8") };
  };

  return __unstable__loadDesignSystem(readFileSync(entry, "utf-8"), {
    base: dirname(entry),
    loadStylesheet,
    loadModule: (id: string) => {
      throw new Error(`\`${id}\` was loaded as a module: this design system is expected to use no \`@plugin\` or \`@config\`.`);
    },
  });
}

/** The comparable form of a generated module: layout removed, content kept. @public */
export const canonicalizeModuleSource = (source: string): string => source.replace(/\s+/g, "").replace(/,([\]}])/g, "$1");
