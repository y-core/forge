import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "libs-error-handling-result-literal",
    statement: "Code shall build a Result with `ok()` or `err()`, not as an object literal.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`^(?!\s*(?:/?\*|//)).*\{\s*ok:\s*(?:true|false)(?:\s+as\s+const)?,\s*(?:data|error)\b(?!.*\bmeta\b)`,
        pcre: true,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*", "*.accept.ts", "src/result/**"],
        level: "warn",
        triage:
          "A type annotation spelling the shape, or an expected value a spec compares against, is fine. A shape of its own that discriminates on `ok`, such as an `{ ok, response }` union, is not a Result, and a Result carrying a field the helpers cannot build, such as a `meta`, is legitimate. A bare `{ ok, data }` or `{ ok, error }` built by hand in source is the defect.",
      },
    ],
  },
  {
    id: "libs-error-handling-alias-reuses-result",
    statement: "A domain alias of `Result` shall be declared as an instantiation of `Result<T, E>`, not as a hand-written `{ ok }` union.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\btype\s+\w*Result\b[^=\n]*=\s*\|?\s*\{\s*(?:readonly\s+)?ok\s*:`,
        paths: ["."],
        include: ["*.ts", "*.tsx"],
        exclude: ["*.test.*", "*.browser.*", "*.workerd.*", "src/result/**"],
        level: "warn",
        triage:
          "The primitive's own declaration, in the one namespace that publishes it, is the legitimate hit. Any other type named for a result that spells its `{ ok }` arms by hand is the defect, whatever its failure field is called.",
        examples: {
          hits: [
            ["src/form/types.ts", "export type FieldResult = { ok: true; data: string } | { ok: false; errors: string[] };"],
            ["src/fetch/types.ts", "type FetchResult<T> = | { readonly ok: true; data: T } | { readonly ok: false; reason: string };"],
          ],
          passes: [
            ["src/form/types.ts", "export type FieldResult = Result<string, readonly string[]>;"],
            ["src/auth/guard.ts", 'export type OriginResult = GuardResult<"origin-mismatch">;'],
          ],
        },
      },
    ],
  },
]);
