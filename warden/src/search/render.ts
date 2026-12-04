import { corpusLabel, type Hit } from "./search";

/** What a rendering of a hit may add beyond the hit itself. @public */
export interface HitFormat {
  /** Also print the BM25 score. */
  score?: boolean;
}

/** A gloss without the `Title: ` it opens with, so the line does not name the section twice. */
function withoutTitle(line: string, title: string): string {
  return line.startsWith(`${title}: `) ? line.slice(title.length + 2) : line;
}

/** One hit on one line, as a candidate to choose from: `id — Title — gloss`, then its coverage and corpus. @public */
export function renderHit(hit: Hit, format: HitFormat = {}): string {
  const score = format.score === true ? `, bm25 ${hit.score.toFixed(4)}` : "";
  const line = withoutTitle(hit.excerpt ?? hit.gloss, hit.title);
  const named = [hit.id, hit.title, ...(line === "" ? [] : [line])].join(" — ");
  return `${named}  (${hit.coverage.toFixed(2)}${score}, ${corpusLabel(hit.corpus)})`;
}
