import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { collectShownFootnotes } from "./footnotes";
import { findLineAtOffset } from "./source";
import type { MarkdownDocument, MarkdownFootnoteDefinition, MarkdownListItem, MarkdownTask } from "./types";
import { walkMarkdown } from "./walk";

/** The task box on a list item, its line and offset read under the unit starting at `base`, or null for a plain item. @internal */
export function readListItemTask(document: MarkdownDocument, item: MarkdownListItem, base: number): MarkdownTask | null {
  if (item.box === null || item.checked === null) return null;
  const offset = base + item.box;
  return { line: findLineAtOffset(document.lineStarts, offset), offset, checked: item.checked };
}

/** Every task box in the source, one in a footnote no page shows included, which is what an editor marks. @internal */
export function listTaskBoxes(document: MarkdownDocument): MarkdownTask[] {
  return collectTasks(document, () => true);
}

/** Every GFM task box a page shows, in source order; one in a footnote the page does not render is left out. */
export function listTasks(document: MarkdownDocument): MarkdownTask[] {
  if (document.footnoteDefinitions.size === 0) return listTaskBoxes(document);
  const shown = collectShownFootnotes(document);
  // The unit is compared too, because a `UnitCache` gives two units of one text the same nodes.
  return collectTasks(document, (definition, base) => {
    const place = shown.get(definition.label);
    return place?.definition === definition && place.unit.start === base;
  });
}

function collectTasks(document: MarkdownDocument, isShown: (definition: MarkdownFootnoteDefinition, base: number) => boolean): MarkdownTask[] {
  const tasks: MarkdownTask[] = [];
  walkMarkdown(document, (node, { base, ancestors }) => {
    const task = node.type === "listItem" ? readListItemTask(document, node, base) : null;
    if (task !== null) {
      const footnote = ancestors.findLast((ancestor) => ancestor.type === "footnoteDefinition");
      if (footnote === undefined || isShown(footnote, base)) tasks.push(task);
    }
    if (node.type === "paragraph" || node.type === "heading" || node.type === "table") return false;
    return undefined;
  });
  return tasks;
}

/** Ticks the boxes on `checkedLines` and unticks every other that `listTasks` lists, writing only the character between a box's brackets; refuses lines holding no box. */
export function setTasks(source: string, document: MarkdownDocument, checkedLines: ReadonlySet<number>): Result<string, readonly number[]> {
  if (source !== document.source) throw new Error("setTasks: `source` is not the source `document` was parsed from.");
  const tasks = listTasks(document);
  const boxLines = new Set(tasks.map((task) => task.line));
  const refused = [...checkedLines].filter((line) => !boxLines.has(line));
  if (refused.length > 0) return err(refused);
  let from = 0;
  let next = "";
  for (const task of tasks) {
    const wanted = checkedLines.has(task.line);
    if (wanted === task.checked) continue;
    next += source.slice(from, task.offset + 1) + (wanted ? "x" : " ");
    from = task.offset + 2;
  }
  return ok(from === 0 ? source : next + source.slice(from));
}
