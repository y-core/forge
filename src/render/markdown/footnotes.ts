import type { FootnotePlace, MarkdownDocument, MarkdownFootnoteDefinition, MarkdownNode, WalkNode } from "./types";
import { readMarkdownChildren, walkMarkdown, walkTree } from "./walk";

const INLINE_LEAVES: ReadonlySet<string> = new Set(["paragraph", "heading", "table"]);

const FOOTNOTE_CALL_MARKUP = 256;

const DEFAULT_ID_PREFIX = "user-content-";

/** What the renderer may spend on repeated reference URLs, and separately on footnote calls, before it writes the rest as their source text. @internal */
export function referenceBudgetOf(document: MarkdownDocument): number {
  return Math.max(64 * 1024, 2 * document.source.length);
}

/** Answers, for each footnote call in the order the page shows them, whether the budget still covers it; it counts no render option, so `listTasks` and the renderer agree. @internal */
export function createFootnoteAllowance(document: MarkdownDocument): (label: string) => boolean {
  const budget = referenceBudgetOf(document);
  let spent = 0;
  return (label) => {
    spent += FOOTNOTE_CALL_MARKUP + 2 * (DEFAULT_ID_PREFIX.length + label.length);
    return spent <= budget;
  };
}

/** The definition each footnote label resolves to, which is the first one in source order. @internal */
export function collectFootnoteDefinitions(document: MarkdownDocument): Map<string, FootnotePlace> {
  const found = new Map<string, FootnotePlace>();
  if (document.footnoteDefinitions.size === 0) return found;
  for (const unit of document.units) {
    walkTree<WalkNode>(unit.node, (node) => {
      if (node.type === "footnoteDefinition") {
        const definition = node as MarkdownFootnoteDefinition;
        if (!found.has(definition.label)) found.set(definition.label, { definition, unit });
      }
      return !INLINE_LEAVES.has(node.type);
    });
  }
  return found;
}

/** The definitions a page shows: each one called from the text, or from another definition the page shows, while the footnote budget lasts. @internal */
export function collectShownFootnotes(document: MarkdownDocument): Map<string, FootnotePlace> {
  const shown = new Map<string, FootnotePlace>();
  const definitions = collectFootnoteDefinitions(document);
  if (definitions.size === 0) return shown;
  const admits = createFootnoteAllowance(document);
  const call = (node: MarkdownNode): boolean | undefined => {
    if (node.type === "footnoteDefinition") return false;
    if (node.type !== "footnoteReference" || !admits(node.label)) return undefined;
    const place = definitions.get(node.label);
    if (place !== undefined) shown.set(node.label, place);
    return undefined;
  };
  walkMarkdown(document, call);
  // A map's iterator also visits the entries added while it runs, so a definition called from a shown one gets its turn.
  for (const { definition } of shown.values()) {
    // Last child first, so the calls are popped in the order the page shows them, which is the order the budget is spent in.
    const pending: MarkdownNode[] = definition.children.toReversed();
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (call(node) === false) continue;
      // One push per child: a spread passes each as an argument, and a long paragraph holds more than a call takes.
      for (const child of readMarkdownChildren(node).toReversed()) pending.push(child);
    }
  }
  return shown;
}
