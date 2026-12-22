import { parseSubpathPatterns } from "../../../src/tooling/gate/checks/exports";
import type { ExportsMap } from "../../../src/tooling/gate/checks/types";

/** A `@y-core/forge/…` reference found in a document. @public */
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

interface Deferral {
  /** The repository-relative path as written, quotes stripped. */
  path: string;
  /** 1-indexed line the entry sits on. */
  line: number;
}

const DEFERS_KEY = /^defers:[ \t]*(.*)$/;
const LIST_ENTRY = /^[ \t]+-[ \t]+(.+?)[ \t]*$/;
const unquote = (value: string): string => value.trim().replace(/^["']|["']$/g, "");

/** The frontmatter `defers:` list, as a block or a flow sequence; `undefined` where the key is absent, a `problem` where it is not a list. @internal */
export function parseDeferrals(source: string): { entries: Deferral[]; problem?: string; line: number } | undefined {
  if (!source.startsWith("---\n")) return undefined;
  const lines = source.split("\n");
  const close = lines.indexOf("---", 1);
  const end = close === -1 ? lines.length : close;
  const start = lines.findIndex((text, index) => index > 0 && index < end && DEFERS_KEY.test(text));
  if (start === -1) return undefined;

  const inline = (DEFERS_KEY.exec(lines[start] ?? "")?.[1] ?? "").trim();
  if (inline.startsWith("[") && inline.endsWith("]")) {
    const items = inline
      .slice(1, -1)
      .split(",")
      .map(unquote)
      .filter((item) => item !== "");
    return { entries: items.map((path) => ({ path, line: start + 1 })), line: start + 1 };
  }
  if (inline !== "") return { entries: [], problem: "`defers:` is a scalar — write it as a list, one `- path` per line", line: start + 1 };

  const entries: Deferral[] = [];
  for (let i = start + 1; i < end; i++) {
    const item = LIST_ENTRY.exec(lines[i] ?? "")?.[1];
    if (item === undefined) break;
    entries.push({ path: unquote(item), line: i + 1 });
  }
  return { entries, line: start + 1 };
}

const IMPORT_POSITION = /\b(?:from|import)\s*\(?\s*["']/;

/** Finds every `packageName/…` reference in `source`, scanning prose as well when `strict`. @public */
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

/** Builds the lookup of the file an exports-map subpath names: its exact key, else the one-`*` pattern with the longest prefix that matches it, as Node resolves. @internal */
export function createSubpathResolver(exports: ExportsMap): (subpath: string) => string | undefined {
  const patterns = parseSubpathPatterns(exports).patterns.toSorted((a, b) => b.keyPrefix.length - a.keyPrefix.length);
  return (subpath) => {
    const entry = exports[subpath];
    if (entry !== undefined) return typeof entry === "string" ? entry : (entry.import ?? entry.types);
    const match = patterns.find(
      ({ keyPrefix, keySuffix }) =>
        subpath.startsWith(keyPrefix) && subpath.endsWith(keySuffix) && subpath.length > keyPrefix.length + keySuffix.length,
    );
    if (match === undefined) return undefined;
    return `${match.targetPrefix}${subpath.slice(match.keyPrefix.length, subpath.length - match.keySuffix.length)}${match.targetSuffix}`;
  };
}
