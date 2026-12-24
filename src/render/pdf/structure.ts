import type { PdfArtifact, PdfMarkedRun, PdfNode, PdfPage, PdfScopeFrame, PdfStructureElement, PdfStructureNode, PdfTag } from "./types";

const TYPES: Readonly<Partial<Record<PdfTag, string>>> = {
  title: "H1",
  subtitle: "H2",
  heading: "H1",
  subheading: "H2",
  intro: "P",
  note: "P",
  label: "P",
  value: "P",
  letterhead: "P",
  link: "Link",
  mark: "Figure",
  artwork: "Figure",
};

function isFigure(type: string): boolean {
  return type === "Figure";
}

/** The structure type a tag becomes, or nothing where the tag is decoration. @internal */
export function structureType(tag: PdfTag): string | undefined {
  return TYPES[tag];
}

function typeOf(node: PdfNode): string | undefined {
  if (node.artifact !== undefined) return undefined;
  const type = structureType(node.tag);
  if (type === undefined) return undefined;
  if (node.scope?.at(-1)?.kind === "item") return node.tag === "mark" ? "Lbl" : "LBody";
  return isFigure(type) && node.alt === undefined ? undefined : type;
}

const ARTIFACTS: Readonly<Record<PdfArtifact, string>> = { pagination: "Pagination" };

/** The bracket a run opens in the content stream. @internal */
export function markedBracket(run: PdfMarkedRun): string {
  if (run.type !== undefined) return `/${run.type} << /MCID ${run.mcid} >> BDC`;
  // A bare `BMC` cannot carry a subtype, so furniture takes the `BDC` dictionary form.
  return run.artifact === undefined ? "/Artifact BMC" : `/Artifact << /Type /${ARTIFACTS[run.artifact]} >> BDC`;
}

/** One page's nodes grouped into the runs a reader announces, in the order they are painted. @internal */
export function markedRuns(page: PdfPage): readonly PdfMarkedRun[] {
  const runs: PdfMarkedRun[] = [];
  let open: PdfTag | undefined;
  page.nodes.forEach((node, at) => {
    const type = typeOf(node);
    const last = runs.at(-1);
    if (
      last !== undefined &&
      open === node.tag &&
      last.alt === node.alt &&
      last.scope === node.scope &&
      last.artifact === node.artifact &&
      last.link === node.link
    ) {
      last.to = at;
      return;
    }
    open = node.tag;
    runs.push({
      type,
      from: at,
      to: at,
      mcid: type === undefined ? -1 : 0,
      ...(node.alt === undefined ? {} : { alt: node.alt }),
      ...(node.scope === undefined ? {} : { scope: node.scope }),
      ...(node.artifact === undefined ? {} : { artifact: node.artifact }),
      ...(node.link === undefined ? {} : { link: node.link }),
    });
  });
  let mcid = 0;
  for (const run of runs) {
    if (run.type === undefined) continue;
    run.mcid = mcid;
    mcid += 1;
  }
  return runs;
}

function wordsOf(page: PdfPage, run: PdfMarkedRun): string | undefined {
  const runs = page.nodes.slice(run.from, run.to + 1).flatMap((node) => (node.kind === "text" ? [node.run] : []));
  return runs.length === 0 ? undefined : runs.join(" ");
}

function elementRuns(page: PdfPage): PdfMarkedRun[][] {
  const groups: PdfMarkedRun[][] = [];
  const areas = new Map<number, PdfMarkedRun[]>();
  for (const run of markedRuns(page)) {
    if (run.type === undefined) continue;
    // An annotation's key resolves to one element, so every run of its area belongs to that element, wherever the page paints them.
    const area = run.type === "Link" && run.link !== undefined ? areas.get(run.link) : undefined;
    if (area !== undefined) {
      area.push(run);
      continue;
    }
    const group = [run];
    groups.push(group);
    if (run.type === "Link" && run.link !== undefined) areas.set(run.link, group);
  }
  return groups;
}

/** Every structure element a document declares, each naming the page and the run it covers, or every run of its link area. @internal */
export function structureElements(pages: readonly PdfPage[]): readonly PdfStructureElement[] {
  return pages.flatMap((page, index) =>
    elementRuns(page).flatMap((runs) => {
      const [run] = runs;
      if (run === undefined) return [];
      const words = runs.flatMap((one) => wordsOf(page, one) ?? []);
      const covered =
        runs.length === 1
          ? { mcid: run.mcid, ...(run.alt === undefined ? {} : { alt: run.alt }) }
          : { pieces: runs.map(({ mcid, alt }) => ({ mcid, ...(alt === undefined ? {} : { alt }) })) };
      return [
        {
          type: run.type ?? "P",
          page: index,
          ...covered,
          ...(words.length === 0 ? {} : { text: words.join(" ") }),
          ...(run.scope === undefined ? {} : { scope: run.scope }),
          ...(run.link === undefined ? {} : { link: run.link }),
        },
      ];
    }),
  );
}

const CONTAINERS: Readonly<Record<PdfScopeFrame["kind"], string>> = {
  cell: "TD",
  document: "Document",
  item: "LI",
  list: "L",
  row: "TR",
  sect: "Sect",
  table: "Table",
};

const HEADINGS: Readonly<Record<string, number>> = { H1: 1, H2: 2 };

const ATTRIBUTES: Readonly<Partial<Record<string, string>>> = {
  L: "/A << /O /List /ListNumbering /None >>",
  TH: "/A << /O /Table /Scope /Column >>",
};

function containerOf(frame: PdfScopeFrame): { type: string; attributes?: string } {
  const type = frame.kind === "cell" && frame.header === true ? "TH" : CONTAINERS[frame.kind];
  const attributes = ATTRIBUTES[type];
  return attributes === undefined ? { type } : { type, attributes };
}

function nestElements(leaves: readonly PdfStructureElement[]): PdfStructureNode[] {
  const roots: PdfStructureNode[] = [];
  const open: PdfScopeFrame[] = [];
  const lists: PdfStructureNode[][] = [roots];
  for (const leaf of leaves) {
    const scope = leaf.scope ?? [];
    let common = 0;
    while (common < open.length && common < scope.length && open[common] === scope[common]) common += 1;
    open.length = common;
    lists.length = common + 1;
    for (const frame of scope.slice(common)) {
      const node: PdfStructureNode = { ...containerOf(frame), children: [] };
      lists[lists.length - 1]?.push(node);
      open.push(frame);
      lists.push(node.children);
    }
    const { scope: _grouping, ...rest } = leaf;
    lists[lists.length - 1]?.push({ ...rest, children: [] });
  }
  return roots;
}

/** The nodes regrouped so each heading owns the run that follows it. @internal */
export function sectioned(nodes: readonly PdfStructureNode[]): PdfStructureNode[] {
  const roots: PdfStructureNode[] = [];
  const open: PdfStructureNode[] = [];
  for (const node of nodes) {
    const level = HEADINGS[node.type];
    if (level === undefined) {
      (open.at(-1)?.children ?? roots).push(node);
      continue;
    }
    while (open.length >= level) open.pop();
    const sect: PdfStructureNode = { type: "Sect", children: [node] };
    (open.at(-1)?.children ?? roots).push(sect);
    open.push(sect);
  }
  return roots;
}

/** The whole nested tree a document declares, rooted in the one `/Document` UA-1 requires. @internal */
export function structureTreeOf(pages: readonly PdfPage[]): PdfStructureNode {
  return { type: "Document", children: sectioned(nestElements(structureElements(pages))) };
}
