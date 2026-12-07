/** A `@y-core/forge/…` reference found in a document. */
export interface SubpathCitation {
  /** What the citation does: a table row *lists* a subpath, prose *binds* it. */
  kind: "prose" | "table";
  /** 1-indexed line the citation sits on. */
  line: number;
  /** The path fragment as written, package name stripped — e.g. `/ui/core`. */
  raw: string;
  /** The same fragment as an exports-map key, trailing punctuation trimmed — e.g. `./ui/core`. */
  subpath: string;
}

const IMPORT_POSITION = /\b(?:from|import)\s*\(?\s*["']/;

const QUICK_REFERENCE_HEADING = /^## 0\. /;
const QUICK_REFERENCE_ENTRY = /^\s*[-*]\s*§([0-9][A-Za-z0-9]*)\s+(.*)$/;
// An entry too long for one line wraps onto lines indented under its text.
const QUICK_REFERENCE_CONTINUATION = /^ {2,}(?![-*]\s)(\S.*)$/;

/** The `## 0. Quick Reference` block as a map from section number to the entry describing it, wrapped lines joined. @public */
export function parseQuickReference(lines: readonly string[]): Map<string, string> {
  const entries = new Map<string, string>();
  const start = lines.findIndex((line) => QUICK_REFERENCE_HEADING.test(line));
  if (start === -1) return entries;

  let key: string | null = null;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("## ")) break;
    const match = line.match(QUICK_REFERENCE_ENTRY);
    const continuation = key === null ? null : line.match(QUICK_REFERENCE_CONTINUATION);
    if (match) {
      key = match[1] ?? "";
      entries.set(key, (match[2] ?? "").trim());
    } else if (key !== null && continuation) {
      entries.set(key, `${entries.get(key) ?? ""} ${(continuation[1] ?? "").trim()}`);
    } else {
      key = null;
    }
  }
  return entries;
}

/** Finds every `packageName/…` reference in `source`, scanning prose as well when `strict`. */
export function findSubpathCitations(source: string, packageName: string, opts: { strict: boolean }): SubpathCitation[] {
  const re = new RegExp(`${packageName.replace("/", "\\/")}(\\/[A-Za-z0-9._\\-\\/]*)`, "g");
  const found: SubpathCitation[] = [];
  const lines = source.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!opts.strict && !IMPORT_POSITION.test(line)) continue;
    const kind = line.trimStart().startsWith("|") ? "table" : "prose";

    for (const match of line.matchAll(re)) {
      const raw = match[1];
      if (!raw || raw.endsWith("/")) continue;
      if (raw.includes("...")) continue;

      found.push({ kind, line: i + 1, raw, subpath: `.${raw.replace(/[.\-/]+$/, "")}` });
    }
  }
  return found;
}
