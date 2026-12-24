import { outlineCount } from "../outline";
import { num, pdfString, pdfTextString } from "../text";
import type { PdfLink, PdfOutlineItem, PdfPage, PdfStructureNode, PdfTagging } from "../types";
import type { PdfObjectManager } from "./types";

// `/F 4` sets Print and clears Hidden, Invisible and NoView, as PDF/A asks of every annotation and UA-1 of every reachable one.
const ANNOT_FLAGS = 4;

// PDF/A forbids undeclared transparency, not transparency, so a blend space named where none is needed is legal.
/** Whether a page draws anything an archival file has to name a blending color space for. @internal */
export function pageIsTransparent(page: PdfPage): boolean {
  return page.nodes.some(
    (node) =>
      (node.kind === "ink" && node.ink[3] !== undefined) ||
      (node.kind === "image" && node.alpha !== undefined) ||
      (node.kind === "path" && node.shading !== undefined),
  );
}

function asciiUri(uri: string): string {
  // A `/URI` action is 7-bit ASCII, so a character past it travels as its UTF-8 percent-escapes.
  return uri.replace(/[^\u0020-\u007e]/gu, (character) => encodeURIComponent(character));
}

/** One link annotation, with its rectangle flipped into user space and its action resolved. @internal */
export function annotObject(link: PdfLink, height: number, pageId: (index: number) => number, key?: number, words?: string): string {
  const up = (y: number): number => height - y;
  const rect = `[${num(link.x)} ${num(up(link.y + link.height))} ${num(link.x + link.width)} ${num(up(link.y))}]`;
  const action =
    "uri" in link.target ? `/A << /S /URI /URI (${pdfString(asciiUri(link.target.uri))}) >>` : `/Dest [${pageId(link.target.page)} 0 R /Fit]`;
  // An `/OBJR` is a forward edge only, so the annotation's own `/StructParent` leads a reader back to its element.
  const parent = key === undefined ? "" : ` /StructParent ${key}`;
  const contents = words === undefined ? "" : ` /Contents ${pdfTextString(words)}`;
  // `/Border [0 0 0]` stops a viewer drawing its own rectangle over a run already set to read as a link.
  return `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /F ${ANNOT_FLAGS}${parent}${contents} ${action} >>`;
}

/** Every `/Link` leaf of the tree, in the order the annotations they own were allocated. @internal */
export function linkLeaves(node: PdfStructureNode): PdfStructureNode[] {
  return node.type === "Link" ? [node] : node.children.flatMap((child) => linkLeaves(child));
}

/** The structure tree as objects, answering the catalog entries that name its root. @internal */
export function structureTree(
  manager: PdfObjectManager,
  pages: readonly PdfPage[],
  pageId: (index: number) => number,
  tagging: PdfTagging,
  annots: readonly (readonly number[])[],
  document: PdfStructureNode,
  annotKeys: readonly (readonly number[])[],
): string {
  const rootId = manager.reserve();
  const byPage: number[][] = pages.map(() => []);
  const annotNums: { key: number; id: number }[] = [];

  const write = (node: PdfStructureNode, parent: number): number => {
    const id = manager.reserve();
    const kids = node.children.map((child) => write(child, id));
    const alt = node.alt === undefined ? "" : ` /Alt ${pdfTextString(node.alt)}`;
    const declared = node.attributes === undefined ? "" : ` ${node.attributes}`;
    const pieces = node.pieces ?? (node.mcid === undefined ? [] : [{ mcid: node.mcid }]);
    if (node.page === undefined || pieces.length === 0) {
      const listed = kids.map((kid) => `${kid} 0 R`).join(" ");
      manager.fill(id, `<< /Type /StructElem /S /${node.type} /P ${parent} 0 R /K [${listed}]${alt}${declared} >>`);
      return id;
    }
    const at = node.link;
    const annot = at === undefined ? undefined : annots[node.page]?.[at];
    if (at !== undefined) {
      const key = annotKeys[node.page]?.[at];
      if (key !== undefined) annotNums.push({ key, id });
    }
    const owners = byPage[node.page] ?? [];
    const held = pieces.map(({ mcid, alt: described }) => {
      // An `/Alt` on the link itself would replace the words of its other pieces, so a described drawing keeps its own on a `/Figure`.
      const owner = described === undefined ? id : write({ type: "Figure", children: [], page: node.page, mcid, alt: described }, id);
      owners[mcid] = owner;
      return owner === id ? `${mcid}` : `${owner} 0 R`;
    });
    const listed = [...held, ...(annot === undefined ? [] : [`<< /Type /OBJR /Obj ${annot} 0 R >>`])];
    const marks = listed.length === 1 ? listed.join("") : `[${listed.join(" ")}]`;
    manager.fill(id, `<< /Type /StructElem /S /${node.type} /P ${parent} 0 R /Pg ${pageId(node.page)} 0 R /K ${marks}${alt}${declared} >>`);
    return id;
  };

  const documentId = write(document, rootId);
  const numbers = byPage.map((page, index) => `${index} [${page.map((id) => `${id} 0 R`).join(" ")}]`).join(" ");
  const next = pages.length + annotKeys.reduce((total, page) => total + page.length, 0);
  // A number tree is searched by key, and a link painted inside another reaches the tree before the one around it.
  const linkNumbers = annotNums.toSorted((one, other) => one.key - other.key).map(({ key, id }) => `${key} ${id} 0 R`);
  const parentTree = manager.allocate(`<< /Nums [${[numbers, ...linkNumbers].join(" ")}] >>`);
  manager.fill(rootId, `<< /Type /StructTreeRoot /K [${documentId} 0 R] /ParentTree ${parentTree} 0 R /ParentTreeNextKey ${next} >>`);
  return (
    ` /StructTreeRoot ${rootId} 0 R /MarkInfo << /Marked true >> /Lang (${pdfString(tagging.lang)})` +
    " /ViewerPreferences << /DisplayDocTitle true >>"
  );
}

function outlineObjects(manager: PdfObjectManager, items: readonly PdfOutlineItem[], parent: number, pageId: (index: number) => number): string {
  if (items.length === 0) return "";
  const ids = items.map(() => manager.reserve());
  items.forEach((item, at) => {
    const id = ids[at] ?? 0;
    const nested = outlineObjects(manager, item.children, id, pageId);
    const siblings = [at > 0 ? ` /Prev ${ids[at - 1]} 0 R` : "", at < ids.length - 1 ? ` /Next ${ids[at + 1]} 0 R` : ""].join("");
    manager.fill(id, `<< /Title ${pdfTextString(item.title)} /Parent ${parent} 0 R${siblings} /Dest [${pageId(item.page)} 0 R /Fit]${nested} >>`);
  });
  return ` /First ${ids[0]} 0 R /Last ${ids.at(-1)} 0 R /Count ${outlineCount(items)}`;
}

/** The outline as objects, answering the catalog entries that name its root. @internal */
export function outlineFor(manager: PdfObjectManager, items: readonly PdfOutlineItem[], pageId: (index: number) => number): string {
  if (items.length === 0) return "";
  const rootId = manager.reserve();
  manager.fill(rootId, `<< /Type /Outlines${outlineObjects(manager, items, rootId, pageId)} >>`);
  return ` /Outlines ${rootId} 0 R /PageMode /UseOutlines`;
}
