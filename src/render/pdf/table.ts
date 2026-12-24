import { Stack } from "./components";
import { resolveTracks, trackOffsets } from "./tracks";
import { convertToPdfElements, openPdfElement, sealPdfElement } from "./tree";
import type { PdfBox, PdfContent, PdfCursor, PdfElement, PdfFragment, PdfScopeFrame, PdfTrack, PdfTypesetting, TableProps } from "./types";

interface Laid {
  boxes: PdfBox[];
  rowHeight(cells: readonly PdfElement[]): number;
  paintRow(cursor: PdfCursor, cells: readonly PdfElement[], header?: boolean): void;
  splitRow(cells: readonly PdfElement[], headerHeight: number): PdfFragment[];
}

function lay(box: PdfBox, tracks: readonly PdfTrack[], gap: number, set?: PdfTypesetting): Laid {
  const widths = resolveTracks(tracks, box.width, gap);
  const offsets = trackOffsets(widths, gap);
  const boxes = widths.map((width, index) => ({ x: box.x + (offsets[index] ?? 0), width, height: box.height }));
  const rowHeight = (cells: readonly PdfElement[]): number =>
    cells.reduce((most, cell, index) => Math.max(most, openPdfElement(cell).measure(boxes[index]?.width ?? box.width, set).height), 0);
  return {
    boxes,
    rowHeight,
    paintRow(cursor, cells, header = false) {
      const top = cursor.y;
      const height = rowHeight(cells);
      cursor.grouped({ kind: "row" }, () => {
        cells.forEach((cell, index) => {
          const own = boxes[index];
          if (own === undefined) return;
          cursor.y = top;
          cursor.grouped({ kind: "cell", ...(header ? { header } : {}) }, () => {
            cursor.cell(own, () => {
              for (const fragment of openPdfElement(cell).fragments(own, set)) fragment.paint(cursor);
              cursor.y = top + height;
            });
          });
        });
      });
      cursor.y = top + height;
    },
    splitRow(cells, headerHeight) {
      const row: PdfScopeFrame = { kind: "row" };
      let opened = false;
      return cells.flatMap((cell, index) => {
        const own = boxes[index];
        if (own === undefined) return [];
        const frame: PdfScopeFrame = { kind: "cell" };
        // The cell that opens the row shares its page with the header, so a container breaks at the room left under it.
        const fragments = openPdfElement(cell).fragments(opened ? own : { ...own, height: own.height - headerHeight }, set);
        opened ||= fragments.length > 0;
        return fragments.map((fragment) => ({
          ...fragment,
          paint(cursor: PdfCursor) {
            cursor.grouped(row, () => {
              cursor.grouped(frame, () => {
                cursor.cell(own, () => {
                  fragment.paint(cursor);
                });
              });
            });
          },
        }));
      });
    },
  };
}

function lowerTableCell(content: PdfContent): PdfElement {
  const elements = convertToPdfElements(content);
  const [only] = elements;
  return elements.length === 1 && only !== undefined ? only : Stack({ children: elements });
}

/** A grid whose columns agree across every row, whose header repeats, and whose rows split only where no page could hold one under the header. @public */
export function Table(props: TableProps): PdfElement {
  const gap = props.gap ?? 0;
  const header = props.header?.map(lowerTableCell);
  const rows = props.rows.map((row) => row.map(lowerTableCell));
  const columns = rows.reduce((most, row) => Math.max(most, row.length), header?.length ?? 0);
  const tracks = props.tracks ?? Array.from({ length: columns }, () => 1);
  if (columns > tracks.length)
    throw new RangeError(`Table: a row of ${columns} cells and ${tracks.length} tracks — give tracks one entry per column, or leave it unset`);

  return sealPdfElement({
    audit: { table: { header: header !== undefined } },
    children: [...(header ?? []), ...rows.flat()],
    measure(width, set) {
      const laid = lay({ x: 0, width, height: Number.POSITIVE_INFINITY }, tracks, gap, set);
      const headerHeight = header === undefined ? 0 : laid.rowHeight(header);
      return {
        preferred: width,
        minimum: rows.flat().reduce((most, cell) => Math.max(most, openPdfElement(cell).measure(width, set).minimum), 0),
        height: headerHeight + rows.reduce((total, row) => total + laid.rowHeight(row), 0),
      };
    },
    fragments(box, set) {
      const laid = lay(box, tracks, gap, set);
      const headerHeight = header === undefined ? 0 : laid.rowHeight(header);
      const fragments: PdfFragment[] = [];
      let painted = -1;
      const table: PdfScopeFrame = { kind: "table" };

      const repeatHeader = (cursor: PdfCursor): void => {
        if (header === undefined || cursor.pages.length === painted) return;
        painted = cursor.pages.length;
        laid.paintRow(cursor, header, true);
      };
      const body = rows.map((row): PdfFragment[] => {
        const advance = laid.rowHeight(row);
        if (headerHeight + advance > box.height) return laid.splitRow(row, headerHeight);
        return [{ reserve: advance, advance, paint: (cursor) => laid.paintRow(cursor, row) }];
      });

      if (header !== undefined) {
        fragments.push({
          reserve: headerHeight + (body[0]?.[0]?.reserve ?? 0),
          advance: headerHeight,
          paint(cursor) {
            painted = cursor.pages.length;
            cursor.grouped(table, () => {
              laid.paintRow(cursor, header, true);
            });
          },
        });
      }

      for (const row of body) {
        for (const [index, fragment] of row.entries()) {
          const headed = headerHeight + fragment.reserve;
          fragments.push({
            ...fragment,
            // Past the page only for a row's first fragment that cannot break, which `place` then refuses rather than print into the margin.
            reserve: index === 0 && headed > box.height ? headed : fragment.reserve,
            paint(cursor) {
              cursor.grouped(table, () => {
                if (index === 0) repeatHeader(cursor);
                else painted = cursor.pages.length;
                fragment.paint(cursor);
              });
            },
          });
        }
      }
      return fragments;
    },
  });
}
