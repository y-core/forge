import { BORDERS } from "./border";
import { stylePlain } from "./color";
import { renderGrid } from "./grid";
import type { Colorize } from "./types";
import type { GridColumn } from "./types";
import type { TableOptions, TableRow, TableSection } from "./types";
import { wrapLines } from "./wrap";

const BORDER = BORDERS.single;

const INDENT = "  ";

function heading(section: TableSection, style: Colorize, width: number | undefined): string[] {
  const title = style.bold(section.title);
  if (!section.note) return [title];
  const lines = width === undefined ? [section.note] : wrapLines(section.note, Math.max(1, width - INDENT.length));
  return [title, ...lines.map((line) => `${INDENT}${style.gray(line)}`)];
}

function deriveColumns(rows: readonly TableRow[], wrap: readonly string[]): GridColumn[] {
  return Object.keys(rows[0] ?? {}).map((key) => (wrap.includes(key) ? { key, wrap: true } : { key }));
}

/** Renders one grid on its own, with no heading above it. @internal */
export function renderTable(rows: TableRow[], options: TableOptions = {}): string {
  return renderGrid(rows, {
    border: BORDER,
    columns: deriveColumns(rows, options.wrap ?? []),
    ...(options.width === undefined ? {} : { maxWidth: options.width }),
  }).join("\n");
}

/** Renders several grids, each under its own heading and with its own column widths. @internal */
export function renderSections(sections: TableSection[], options: TableOptions = {}): string {
  const style = options.style ?? stylePlain;
  const blocks: string[] = [];

  for (const section of sections) {
    const lines = renderGrid(section.rows, {
      border: BORDER,
      columns: deriveColumns(section.rows, options.wrap ?? []),
      indent: 2,
      ...(options.width === undefined ? {} : { maxWidth: options.width }),
    });
    const footers = (section.footers ?? []).map((line) => `${INDENT}${line}`);
    if (lines.length === 0 && footers.length === 0) continue;

    blocks.push([...heading(section, style, options.width), ...lines, ...footers].join("\n"));
  }

  return blocks.join("\n\n");
}
