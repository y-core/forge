import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { stylesheetPath } from "../../assets/css-declaration";
import { endOfString } from "./source-scan";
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

/** Turns a `file://` URL into a decoded path, and leaves a path alone. @internal */
export const convertFileUrlToPath = (url: string): string => (url.startsWith("file://") ? fileURLToPath(url) : url);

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

function endOfLiteral(source: string, start: number): number {
  const end = endOfString(source, start);
  if (end === -1) return -1;
  return source[start] !== "`" && source.slice(start, end).includes("\n") ? -1 : end;
}

function stripLayout(code: string): string {
  return code.replace(/\s+/g, "").replace(/,([\]}])/g, "$1");
}

/** The comparable form of a generated module: whitespace and trailing commas outside a string literal removed, every literal kept byte for byte. @internal */
export function canonicalizeModuleSource(source: string): string {
  const parts: string[] = [];
  let code = "";
  for (let i = 0; i < source.length; i++) {
    const char = source[i] ?? "";
    const end = char === '"' || char === "'" || char === "`" ? endOfLiteral(source, i) : -1;
    if (end === -1) {
      code += char;
      continue;
    }
    parts.push(stripLayout(code), source.slice(i, end));
    code = "";
    i = end - 1;
  }
  parts.push(stripLayout(code));
  return parts.join("");
}
