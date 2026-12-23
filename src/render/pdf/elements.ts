import { openPdfElement } from "./tree";
import type { PdfBox, PdfBreakLimits, PdfCursor, PdfElement, PdfFragment } from "./types";

function splitAt(fragments: readonly PdfFragment[], from: number, to: number, y: number, bottom: number): number {
  let at = y;
  for (let index = from; index < to; index += 1) {
    const fragment = fragments[index];
    if (fragment === undefined || at + fragment.reserve > bottom) return index;
    at += fragment.advance;
  }
  return to;
}

function limitedSplit(
  fragments: readonly PdfFragment[],
  from: number,
  to: number,
  cursor: PdfCursor,
  box: PdfBox,
  orphans: number,
  widows: number,
): number {
  if (orphans === 0 && widows === 0) return to;
  const natural = splitAt(fragments, from, to, cursor.y, cursor.pageTop + box.height);
  if (natural >= to) return to;
  const carried = to - natural < widows ? to - widows : natural;
  return carried - from < orphans ? from : Math.max(carried, from);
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
  if (cursor.y > cursor.pageTop) cursor.reserve(fragment.reserve);
}

function runEnd(fragments: readonly PdfFragment[], from: number): number {
  const next = fragments.findIndex((fragment, index) => index >= from && fragment.opensPage === true);
  if (next === -1) return fragments.length;
  return next === from ? from + 1 : next;
}

function paintRun(cursor: PdfCursor, fragments: readonly PdfFragment[], from: number, to: number, box: PdfBox): number {
  const page = cursor.pages.length;
  for (let index = from; index < to; index += 1) {
    const fragment = fragments[index];
    if (fragment === undefined) return to;
    reserveRoom(cursor, fragment, box);
    if (cursor.pages.length !== page) return index;
    const expected = cursor.y + fragment.advance;
    fragment.paint(cursor);
    // A page opened inside a fragment, or a header repeated above it, leaves less room than the split was computed for.
    if (cursor.pages.length !== page || cursor.y !== expected) return index + 1;
  }
  return to;
}

/** One element painted against the baseline the element before it left, breaking where it must. @internal */
export function place(cursor: PdfCursor, of: PdfElement, box: PdfBox, limits: PdfBreakLimits = {}): void {
  const fragments = openPdfElement(of).fragments(box, cursor.typesetting);
  const { orphans = 0, widows = 0 } = limits;
  let at = 0;
  let end = 0;
  let kept = 0;
  let waived = false;
  while (at < fragments.length) {
    if (at >= end) end = runEnd(fragments, at);
    const page = cursor.pages.length;
    const from = at;
    const split: number = waived ? end : limitedSplit(fragments, at, end, cursor, box, Math.max(orphans - kept, 0), widows);
    // Limits that leave a fresh page empty can never be met, so that page is filled without them.
    waived ||= split === at && cursor.y <= cursor.pageTop;
    at = paintRun(cursor, fragments, at, waived ? end : split, box);
    kept += at - from;
    if (cursor.pages.length === page && !waived && at === split && split < end) cursor.newPage();
    if (cursor.pages.length === page) continue;
    kept = 0;
    waived = false;
  }
}
