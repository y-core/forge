import {
  ANSWER_GUTTER,
  BLANK_DROP,
  BLANK_LEAD,
  BLANK_WEIGHT,
  BOLD_RUN,
  COLUMN_GUTTER,
  GLYPH_WEIGHT,
  HEADED,
  HEADING_LEAD,
  HEADING_LINE,
  HEADING_SIZE,
  HEADING_TRACKING,
  LABEL_GAP,
  LABEL_SIZE,
  LABEL_WIDTH,
  LINE,
  MARK_DROP,
  MARK_INSET,
  MARK_RADIUS,
  MARK_SIZE,
  MARK_WEIGHT,
  MIN_VALUE_WIDTH,
  NOTE_SIZE,
  OPTION_GUTTER,
  PAIR_LEAD,
  ROW_COLUMNS,
  SIGNATURE_GUTTER,
  SIGNATURE_LEAD,
  SIGNATURE_TRAIL,
  SUBHEADING_LEAD,
  TICK_COLUMNS,
  TICK_GAP,
  VALUE_SIZE,
  WIDE_OPTIONS_WIDTH,
} from "./geometry";
import { capitals } from "./text";
import { resolveTracks, spanOf, trackOffsets } from "./tracks";
import { openPdfElement, sealPdfElement } from "./tree";
import type {
  PdfBox,
  PdfCell,
  PdfCursor,
  PdfElement,
  PdfField,
  PdfFragment,
  PdfMark,
  PdfScopeFrame,
  PdfTick,
  PdfTypesetting,
  TextStyle,
} from "./types";
import { BASE14_TYPESETTING } from "./typesetting";

interface Run {
  text: string;
  size: number;
  style?: TextStyle | undefined;
}

interface LaidField {
  x: number;
  valueX: number;
  valueWidth: number;
  above: boolean;
  blank: boolean;
  label: string[];
  value: string[];
}

function element(runs: readonly Run[], fragments: (box: PdfBox, set: PdfTypesetting) => PdfFragment[]): PdfElement {
  return sealPdfElement({
    measure(width, set = BASE14_TYPESETTING) {
      const built = fragments({ x: 0, width, height: Number.POSITIVE_INFINITY }, set);
      return {
        preferred: runs.reduce((most, run) => Math.max(most, set.preferred(run.text, run.size, run.style ?? {})), 0),
        minimum: runs.reduce((most, run) => Math.max(most, set.minimum(run.text, run.size, run.style ?? {})), 0),
        height: built.reduce((total, fragment) => total + fragment.advance, 0),
      };
    },
    fragments: (box, set = BASE14_TYPESETTING) => fragments(box, set),
  });
}

function section(of: PdfElement): PdfElement {
  return sealPdfElement({ ...openPdfElement(of), startsSection: true });
}

interface Rows {
  before: number;
  count: number;
  height: number;
  after: number;
  reserve?: number;
  overhang?: number;
  paint(cursor: PdfCursor, origin: number, from: number, to: number): void;
  close?(cursor: PdfCursor, y: number): void;
}

/** A block of rows as one fragment while a page could hold it, and as one fragment per row once none could. @internal */
export function rowFragments(rows: Rows, box: PdfBox): PdfFragment[] {
  const { before, count, height, after } = rows;
  const advance = before + count * height + after;
  const whole: PdfFragment = {
    reserve: rows.reserve ?? advance,
    advance,
    paint(cursor) {
      const top = cursor.y;
      rows.paint(cursor, top + before, 0, count);
      rows.close?.(cursor, top + before + count * height);
      cursor.y = top + advance;
    },
  };
  if (whole.reserve <= box.height) return [whole];
  const step = (by: number, reserve: number, draw?: (cursor: PdfCursor, top: number) => void): PdfFragment => ({
    reserve,
    advance: by,
    paint(cursor) {
      const top = cursor.y;
      draw?.(cursor, top);
      cursor.y = top + by;
    },
  });
  return [
    step(before, 0),
    ...Array.from({ length: count }, (_unused, row) =>
      step(height, height + (rows.overhang ?? 0), (cursor, top) => rows.paint(cursor, top, row, row + 1)),
    ),
    step(after, 0, rows.close === undefined ? undefined : (cursor, top) => rows.close?.(cursor, top)),
  ];
}

function within(row: number, from: number, to: number): boolean {
  return row >= from && row < to;
}

/** The uniform tracks a printed row divides its measure into. @internal */
export function gridTracks(width: number): number[] {
  return resolveTracks(
    Array.from({ length: ROW_COLUMNS }, () => 1),
    width,
    COLUMN_GUTTER,
  );
}

function drawMark(cursor: PdfCursor, x: number, y: number, mark: PdfMark): void {
  const drawn = (): void => {
    const bottom = y + MARK_DROP;
    cursor.roundedRect(x, bottom - MARK_SIZE, MARK_SIZE, MARK_RADIUS, MARK_WEIGHT);
    const near = MARK_INSET;
    const far = MARK_SIZE - MARK_INSET;
    if (mark === "ticked") {
      const foot = MARK_SIZE / 2 - 0.5;
      cursor.polyline(
        [
          [x + near, bottom - MARK_SIZE / 2],
          [x + foot, bottom - near],
          [x + far, bottom - far],
        ],
        GLYPH_WEIGHT,
      );
    }
    if (mark === "crossed") {
      cursor.polyline(
        [
          [x + near, bottom - near],
          [x + far, bottom - far],
        ],
        GLYPH_WEIGHT,
      );
      cursor.polyline(
        [
          [x + far, bottom - near],
          [x + near, bottom - far],
        ],
        GLYPH_WEIGHT,
      );
    }
  };
  cursor.tagged("mark", drawn, mark);
}

/** A section heading, set in capitals over a rule the width of its measure. @internal */
export function headingElement(heading: string): PdfElement {
  const upper = capitals(heading);
  return section(
    element([{ text: upper, size: HEADING_SIZE, style: HEADED }], (box, set) => {
      const lines = set.wrap(upper, HEADING_SIZE, box.width, HEADED);
      return rowFragments(
        {
          before: HEADING_LEAD - HEADING_LINE,
          count: lines.length,
          height: HEADING_LINE,
          after: 12,
          reserve: HEADING_LEAD + HEADING_LINE * lines.length + 12,
          paint(cursor, origin, from, to) {
            cursor.tagged("heading", () => {
              cursor.painted(cursor.channel.heading, () => {
                for (let row = from; row < to; row += 1) {
                  cursor.text(lines[row] ?? "", box.x, origin + HEADING_LINE * (row - from + 1), "bold", HEADING_SIZE, HEADING_TRACKING);
                }
              });
            });
          },
          close(cursor, y) {
            cursor.tagged("rule", () => {
              cursor.stroked(cursor.channel.rule, () => {
                cursor.rule(y + 6);
              });
            });
          },
        },
        box,
      );
    }),
  );
}

/** A bold line naming the answers beneath it. @internal */
export function subheadingElement(text: string): PdfElement {
  return element([{ text, size: LABEL_SIZE, style: BOLD_RUN }], (box, set) => {
    const lines = set.wrap(text, LABEL_SIZE, box.width, BOLD_RUN);
    return rowFragments(
      {
        before: SUBHEADING_LEAD,
        count: lines.length,
        height: LINE,
        after: PAIR_LEAD,
        paint(cursor, origin, from, to) {
          cursor.tagged("subheading", () => {
            for (let row = from; row < to; row += 1) cursor.text(lines[row] ?? "", box.x, origin + LINE * (row - from + 1), "bold", LABEL_SIZE);
          });
        },
      },
      box,
    );
  });
}

/** A paragraph of explanatory copy, broken a line at a time. @internal */
export function noteElement(note: string): PdfElement {
  return element([{ text: note, size: NOTE_SIZE }], (box, set) => {
    const fragments: PdfFragment[] = set.wrap(note, NOTE_SIZE, box.width).map((line) => ({
      reserve: LINE,
      advance: LINE,
      paint(cursor) {
        cursor.tagged("note", () => {
          cursor.y += LINE;
          cursor.text(line, box.x, cursor.y, "regular", NOTE_SIZE);
        });
      },
    }));
    fragments.push({
      reserve: 0,
      advance: 4,
      paint(cursor) {
        cursor.y += 4;
      },
    });
    return fragments;
  });
}

function optionWidth(option: PdfTick, set: PdfTypesetting): number {
  return MARK_SIZE + TICK_GAP + set.width(option.label, VALUE_SIZE);
}

/** A question and the boxes answering it, flowed across the measure and wrapped like words. @internal */
export function optionsElement(label: string, options: readonly PdfTick[]): PdfElement {
  const runs = [{ text: label, size: LABEL_SIZE, style: BOLD_RUN }, ...options.map((option) => ({ text: option.label, size: VALUE_SIZE }))];
  return element(runs, (box, set) => {
    const right = box.x + box.width;
    const total = options.reduce((width, option) => width + optionWidth(option, set) + OPTION_GUTTER, -OPTION_GUTTER);
    const flush = total <= WIDE_OPTIONS_WIDTH && set.wrap(label, LABEL_SIZE, LABEL_WIDTH, BOLD_RUN).length > 1;
    const valueColumn = box.x + LABEL_WIDTH + LABEL_GAP;
    const valueX = flush ? right - total : valueColumn;
    const labelWidth = (flush ? valueX - ANSWER_GUTTER : valueColumn - LABEL_GAP) - box.x;
    const labelLines = set.wrap(label, LABEL_SIZE, labelWidth, BOLD_RUN);
    const measure = right - valueX;
    const rows: PdfTick[][] = [];
    let row: PdfTick[] = [];
    let used = 0;
    for (const option of options) {
      const width = optionWidth(option, set);
      // A row is sized to its own content, so float error on its last option would otherwise wrap that option.
      if (row.length > 0 && used + width > measure + 0.01) {
        rows.push(row);
        row = [];
        used = 0;
      }
      row.push(option);
      used += width + OPTION_GUTTER;
    }
    if (row.length > 0) rows.push(row);

    const list: PdfScopeFrame = { kind: "list" };
    return rowFragments(
      {
        before: 0,
        count: Math.max(labelLines.length, rows.length),
        height: LINE,
        after: PAIR_LEAD,
        paint(cursor, origin, from, to) {
          const y = (line: number): number => origin + LINE * (line - from + 1);
          cursor.tagged("label", () => {
            labelLines.forEach((text, line) => {
              if (within(line, from, to)) cursor.text(text, box.x, y(line), "bold", LABEL_SIZE);
            });
          });
          cursor.grouped(list, () => {
            rows.forEach((laidRow, line) => {
              if (!within(line, from, to)) return;
              let x = valueX;
              for (const option of laidRow) {
                const at = x;
                cursor.grouped({ kind: "item" }, () => {
                  drawMark(cursor, at, y(line), option.mark);
                  cursor.tagged("value", () => {
                    cursor.text(option.label, at + MARK_SIZE + TICK_GAP, y(line), "regular", VALUE_SIZE);
                  });
                });
                x += optionWidth(option, set) + OPTION_GUTTER;
              }
            });
          });
        },
      },
      box,
    );
  });
}

/** A list of tick lines set in rows, each row breaking whole. @internal */
export function ticksElement(items: readonly PdfTick[]): PdfElement {
  return element(
    items.map((item) => ({ text: item.label, size: VALUE_SIZE })),
    (box, set) => {
      const span = box.width / TICK_COLUMNS;
      const width = span - COLUMN_GUTTER - MARK_SIZE - TICK_GAP;
      const laid = items.map((item) => ({ mark: item.mark, lines: set.wrap(item.label, VALUE_SIZE, width) }));
      const fragments: PdfFragment[] = [];
      const list: PdfScopeFrame = { kind: "list" };
      for (let index = 0; index < laid.length; index += TICK_COLUMNS) {
        const row = laid.slice(index, index + TICK_COLUMNS).map((cell) => ({ ...cell, item: { kind: "item" } satisfies PdfScopeFrame }));
        fragments.push(
          ...rowFragments(
            {
              before: 0,
              count: row.reduce((most, cell) => Math.max(most, cell.lines.length), 0),
              height: LINE,
              after: PAIR_LEAD,
              paint(cursor, origin, from, to) {
                const y = (line: number): number => origin + LINE * (line - from + 1);
                cursor.grouped(list, () => {
                  row.forEach((cell, column) => {
                    const x = box.x + span * column;
                    cursor.grouped(cell.item, () => {
                      if (within(0, from, to)) drawMark(cursor, x, y(0), cell.mark);
                      cursor.tagged("value", () => {
                        cell.lines.forEach((line, at) => {
                          if (within(at, from, to)) cursor.text(line, x + MARK_SIZE + TICK_GAP, y(at), "regular", VALUE_SIZE);
                        });
                      });
                    });
                  });
                });
              },
            },
            box,
          ),
        );
      }
      return fragments;
    },
  );
}

/** A row of signature cells, each a label over an answer or a rule to write one on. @internal */
export function columnsElement(cells: readonly PdfCell[]): PdfElement {
  const runs = cells.flatMap((cell) => [
    { text: cell.label, size: LABEL_SIZE, style: BOLD_RUN },
    ...("blank" in cell ? [] : [{ text: cell.value, size: VALUE_SIZE }]),
  ]);
  return element(runs, (box, set) => {
    if (cells.length === 0) return [];
    const span = box.width / cells.length;
    const laid = cells.map((cell, column) => {
      const width = column === cells.length - 1 ? box.x + box.width - (box.x + span * column) : span - SIGNATURE_GUTTER;
      return {
        width,
        label: set.wrap(cell.label, LABEL_SIZE, width, BOLD_RUN),
        value: "blank" in cell ? [] : set.wrap(cell.value, VALUE_SIZE, width),
        blank: "blank" in cell,
      };
    });
    return rowFragments(
      {
        before: 0,
        count: laid.reduce((most, cell) => Math.max(most, cell.label.length + Math.max(cell.value.length, 1)), 0),
        height: LINE,
        after: SIGNATURE_LEAD + SIGNATURE_TRAIL,
        overhang: SIGNATURE_LEAD + BLANK_DROP,
        paint(cursor, origin, from, to) {
          const y = (row: number): number => origin + LINE * (row - from + 1);
          laid.forEach((cell, index) => {
            const x = box.x + span * index;
            cursor.tagged("label", () => {
              cell.label.forEach((line, row) => {
                if (within(row, from, to)) cursor.text(line, x, y(row), "bold", LABEL_SIZE);
              });
            });
            cursor.tagged("value", () => {
              cell.value.forEach((line, row) => {
                const at = cell.label.length + row;
                if (within(at, from, to)) cursor.text(line, x, y(at) + SIGNATURE_LEAD, "regular", VALUE_SIZE);
              });
              if (cell.blank && within(cell.label.length, from, to)) {
                cursor.segment(x, y(cell.label.length) + SIGNATURE_LEAD + BLANK_DROP, cell.width, BLANK_WEIGHT);
              }
            });
          });
        },
      },
      box,
    );
  });
}

interface Placement {
  start: number;
  columns: number;
}

function placements(fields: readonly PdfField[]): Placement[] {
  let next = 1;
  return fields.map((field) => {
    const start = field.start ?? next;
    if (!Number.isInteger(start) || start < 1 || start > ROW_COLUMNS)
      throw new RangeError(`Field "${field.label}" starts at column ${start}, outside 1–${ROW_COLUMNS}`);
    const { span } = field;
    if (span !== undefined && (!Number.isInteger(span) || span < 1 || span > ROW_COLUMNS))
      throw new RangeError(`Field "${field.label}" spans ${span} columns, outside 1–${ROW_COLUMNS}`);
    if (span !== undefined && start + span - 1 > ROW_COLUMNS)
      throw new RangeError(`Field "${field.label}" spans columns ${start}–${start + span - 1}, past column ${ROW_COLUMNS}`);
    const columns = span ?? ROW_COLUMNS - start + 1;
    next = start + columns;
    return { start, columns };
  });
}

function labelColumn(label: string, width: number, set: PdfTypesetting): number {
  return Math.min(LABEL_WIDTH, set.width(label, LABEL_SIZE, BOLD_RUN), width - LABEL_GAP - MIN_VALUE_WIDTH);
}

function standsAbove(field: PdfField, width: number, set: PdfTypesetting): boolean {
  if (field.labels === "above") return true;
  if (width - LABEL_GAP - MIN_VALUE_WIDTH < set.width(field.label, LABEL_SIZE, BOLD_RUN) && width - LABEL_WIDTH - LABEL_GAP < MIN_VALUE_WIDTH)
    return true;
  return set.wrap(field.label, LABEL_SIZE, LABEL_WIDTH, BOLD_RUN).length > 2;
}

function layOut(fields: readonly PdfField[], placed: readonly Placement[], box: PdfBox, set: PdfTypesetting): LaidField[] {
  const widths = gridTracks(box.width);
  const offsets = trackOffsets(widths, COLUMN_GUTTER);
  return fields.map((field, index) => {
    const { start, columns } = placed[index] ?? { start: 1, columns: ROW_COLUMNS };
    const x = box.x + (offsets[start - 1] ?? 0);
    const width = spanOf(widths, start - 1, columns, COLUMN_GUTTER);
    const above = standsAbove(field, width, set);
    const column = above ? width : labelColumn(field.label, width, set);
    return {
      x,
      valueX: above ? x : x + column + LABEL_GAP,
      valueWidth: above ? width : width - column - LABEL_GAP,
      above,
      blank: field.value === undefined,
      label: set.wrap(field.label, LABEL_SIZE, column, BOLD_RUN),
      value: field.value === undefined ? [] : set.wrap(field.value, VALUE_SIZE, above ? width : width - column - LABEL_GAP),
    };
  });
}

/** One row of fields, each set at its own span of the grid, label beside its answer or above it. @internal */
export function fieldsElement(fields: readonly PdfField[]): PdfElement {
  const placed = placements(fields);
  const runs = fields.flatMap((field) => [
    { text: field.label, size: LABEL_SIZE, style: BOLD_RUN },
    ...(field.value === undefined ? [] : [{ text: field.value, size: VALUE_SIZE }]),
  ]);
  return element(runs, (box, set) => {
    if (fields.length === 0) return [];
    const laid = layOut(fields, placed, box, set);
    const lines = (cell: LaidField): number =>
      cell.above ? cell.label.length + Math.max(cell.value.length, 1) : Math.max(cell.label.length, cell.value.length, 1);
    return rowFragments(
      {
        before: 0,
        count: laid.reduce((most, cell) => Math.max(most, lines(cell)), 0),
        height: LINE,
        after: laid.some((cell) => cell.blank) ? BLANK_LEAD : PAIR_LEAD,
        overhang: BLANK_DROP,
        paint(cursor, origin, from, to) {
          const y = (row: number): number => origin + LINE * (row - from + 1);
          for (const cell of laid) {
            const valueFrom = cell.above ? cell.label.length : 0;
            cursor.tagged("label", () => {
              cell.label.forEach((line, row) => {
                if (within(row, from, to)) cursor.text(line, cell.x, y(row), "bold", LABEL_SIZE);
              });
            });
            cursor.tagged("value", () => {
              cell.value.forEach((line, index) => {
                if (within(valueFrom + index, from, to)) cursor.text(line, cell.valueX, y(valueFrom + index), "regular", VALUE_SIZE);
              });
              if (cell.blank && within(valueFrom, from, to)) cursor.segment(cell.valueX, y(valueFrom) + BLANK_DROP, cell.valueWidth, BLANK_WEIGHT);
            });
          }
        },
      },
      box,
    );
  });
}
