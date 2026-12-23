import { findClassLiterals } from "./design-parse";
import { maskComments, maskSourceComments } from "./source-scan";
import type { ClassDeclaration } from "./types";

const BARE = new Set([
  "flex",
  "grid",
  "hidden",
  "absolute",
  "relative",
  "static",
  "sticky",
  "fixed",
  "truncate",
  "underline",
  "sr-only",
  "uppercase",
]);

const FAMILY =
  /^(inline-|px-|py-|pt-|pb-|pl-|pr-|p-|mx-|my-|mt-|mb-|ml-|mr-|m-|w-|h-|size-|min-w-|max-w-|min-h-|max-h-|gap-|text-|font-|bg-|border|rounded|opacity-|shadow-|z-|ring-|outline-|leading-|tracking-|space-|items-|justify-|flex-|grid-cols-|grid-rows-|overflow-|cursor-|pointer-events-|transition-|duration-|whitespace-)/;

// A position word is common prose (`top-level`), so it reads as a utility only with a value.
const POSITIONED = /^-?(?:top|right|bottom|left|inset(?:-[xy])?)-(?:\d|px$|auto$|full$|\[)/;

const FRACTION = /^(?:w|h|size|basis|min-w|max-w|min-h|max-h|inset(?:-[xy])?|top|right|bottom|left|translate-[xy])-\d+\/\d+$/;

const OPACITY = /^(?:bg|text|border|ring|fill|stroke|outline|shadow|divide|decoration|accent|caret|from|via|to)-[a-z]+(?:-\d+)?\/\d+$/;

const DECIMAL = /-\d+\.\d+$/;

const VARIANT = /^(?:[a-z][a-z0-9-]*:)+[a-z0-9[]/;

/** Whether one whitespace-separated token reads as a Tailwind utility. @internal */
export function isClassAnchor(token: string): boolean {
  const base = token.replace(/^(?:[a-z][a-z0-9-]*:)+/, "");
  // A `/` or `.` is a path's mark unless it is a fraction, an opacity or a decimal step.
  if (token.includes("/") && !FRACTION.test(base) && !OPACITY.test(base)) return false;
  if (token.includes(".") && !DECIMAL.test(base)) return false;
  return BARE.has(base) || FAMILY.test(base) || POSITIONED.test(base) || VARIANT.test(token);
}

/** Every string literal in `source` that declares utility classes: one holding two or more tokens that read as utilities, or one such token in a class position. @public */
export function findClassDeclarations(source: string): ClassDeclaration[] {
  const stripped = maskSourceComments(source);
  const out: ClassDeclaration[] = [];
  for (const match of stripped.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
    const literal = match[1] ?? match[2] ?? match[3] ?? "";
    const anchors = literal.split(/\s+/).filter(isClassAnchor);
    if (anchors.length >= 2) out.push({ literal, anchors });
  }
  const found = new Set(out.map(({ literal }) => literal));
  for (const { text: literal } of findClassLiterals(source)) {
    const anchors = literal.split(/\s+/).filter(isClassAnchor);
    if (anchors.length === 0 || found.has(literal)) continue;
    found.add(literal);
    out.push({ literal, anchors });
  }
  return out;
}

/** Whether `source` names any class at all in a class position, or declares utility classes elsewhere. @internal */
export function namesClasses(source: string): boolean {
  return findClassLiterals(source).some(({ text }) => text.trim() !== "") || findClassDeclarations(source).length > 0;
}

/** Every `@source not "…"` path a stylesheet declares, excluding any a comment holds. @internal */
export function findSourceExclusions(css: string): string[] {
  return [...maskComments(css).matchAll(/@source\s+not\s+["']([^"']+)["']/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

/** Every `@source` path a stylesheet declares, excluding `@source not "…"` exclusions and any a comment holds. @public */
export function findSourceDirectives(css: string): string[] {
  const out: string[] = [];
  for (const match of maskComments(css).matchAll(/@source\s+(not\s+)?["']([^"']+)["']/g)) {
    if (match[1]) continue;
    const source = match[2];
    if (source !== undefined) out.push(source);
  }
  return out;
}
