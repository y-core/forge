import { openPdfElement } from "./tree";
import type { PdfBox, PdfBreakLimits, PdfCursor, PdfElement, PdfFragment } from "./types";

function splitAt(fragments: readonly PdfFragment[], y: number, bottom: number): number {
  let at = y;
  for (const [index, fragment] of fragments.entries()) {
    if (at + fragment.reserve > bottom) return index;
    at += fragment.advance;
  }
  return fragments.length;
}

function limitedSplit(fragments: readonly PdfFragment[], cursor: PdfCursor, box: PdfBox, orphans: number, widows: number): number | undefined {
  if (orphans === 0 && widows === 0) return undefined;
  const natural = splitAt(fragments, cursor.y, cursor.pageTop + box.height);
  if (natural >= fragments.length) return undefined;
  const carried = fragments.length - natural < widows ? fragments.length - widows : natural;
  return carried < orphans ? 0 : carried;
}

/** What `place` raises for a fragment no page could hold; `paginateWithin` is the only thing that catches it. @internal */
export class PdfOverflow extends Error {
  readonly height: number;
  readonly room: number;

  constructor(height: number, room: number) {
    super("a fragment is taller than a page");
    this.height = height;
    this.room = room;
  }
}

function reserveRoom(cursor: PdfCursor, fragment: PdfFragment, box: PdfBox): void {
  if (fragment.reserve > box.height) throw new PdfOverflow(fragment.reserve, box.height);
  cursor.reserve(fragment.reserve);
}

/** One element painted against the baseline the element before it left, breaking where it must. @internal */
export function place(cursor: PdfCursor, of: PdfElement, box: PdfBox, limits: PdfBreakLimits = {}): void {
  const fragments = openPdfElement(of).fragments(box, cursor.typesetting);
  const orphans = limits.orphans ?? 0;
  const widows = limits.widows ?? 0;

  const split = limitedSplit(fragments, cursor, box, orphans, widows);
  if (split !== undefined) {
    for (const fragment of fragments.slice(0, split)) fragment.paint(cursor);
    if (split > 0 || cursor.y > cursor.pageTop) cursor.newPage();
    for (const fragment of fragments.slice(split)) {
      reserveRoom(cursor, fragment, box);
      fragment.paint(cursor);
    }
    return;
  }

  for (const fragment of fragments) {
    reserveRoom(cursor, fragment, box);
    fragment.paint(cursor);
  }
}
