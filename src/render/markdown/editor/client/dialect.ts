import { Facet } from "@codemirror/state";

import { createCalloutMarker } from "../../callout";
import type { ViewportDialect } from "./types";

const NO_DIALECT: ViewportDialect = { spans: () => [], calloutKinds: [] };
const CALLOUT_MARKERS = new WeakMap<ViewportDialect, RegExp | null>();
const TAB_STOP = 4;
const CODE_INDENT = 4;

/** The dialect a viewport state decorates, the first one provided, or none. @internal */
export const viewportDialect = Facet.define<ViewportDialect, ViewportDialect>({ combine: (values) => values[0] ?? NO_DIALECT });

/** The engine's callout marker for the dialect's kinds, made once per dialect, or null when it names no kinds. @internal */
export function createCalloutPattern(dialect: ViewportDialect): RegExp | null {
  const cached = CALLOUT_MARKERS.get(dialect);
  if (cached !== undefined) return cached;
  const pattern = createCalloutMarker(dialect.calloutKinds);
  CALLOUT_MARKERS.set(dialect, pattern);
  return pattern;
}

function columnAfter(char: string, column: number): number {
  return char === "\t" ? column + TAB_STOP - (column % TAB_STOP) : column + 1;
}

/** Answers where a blockquote line's paragraph text starts after the `>` at `marker`, or null where CommonMark reads that text as indented code. @internal */
export function readQuoteTextStart(line: string, marker: number): number | null {
  let column = 0;
  for (let at = 0; at <= marker; at++) column = columnAfter(line.charAt(at), column);
  const afterMarker = column;
  let at = marker + 1;
  while (at < line.length && (line[at] === " " || line[at] === "\t")) column = columnAfter(line.charAt(at++), column);
  const indent = Math.max(0, column - afterMarker - 1);
  return indent >= CODE_INDENT ? null : at;
}
