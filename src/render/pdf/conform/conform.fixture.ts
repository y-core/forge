import { parsePdfObjects } from "./parse.fixture";
import type { PdfConformFinding, PdfConformRule, PdfParsedFile, PdfStructElement } from "./types.fixture";

const decoder = new TextDecoder("latin1");

const HEADING = /^H(\d)$/;

function referenced(from: string, key: string): number | undefined {
  const found = new RegExp(`/${key} (\\d+) 0 R`).exec(from)?.[1];
  return found === undefined ? undefined : Number(found);
}

function structElement(id: number, dict: string): PdfStructElement | undefined {
  const type = /\/S \/(\w+)/.exec(dict)?.[1];
  if (type === undefined) return undefined;
  // An `/OBJR` names an annotation and no child. What is left is `n 0 R` for a child and a bare `n` for a run the element holds itself.
  const kids = (/\/K (\d+)/.exec(dict)?.[1] ?? /\/K \[([^\]]*)\]/.exec(dict)?.[1] ?? "").replaceAll(/<<.*?>>/g, "");
  return {
    id,
    type,
    children: [...kids.matchAll(/(\d+) 0 R/g)].map((found) => Number(found[1])),
    marks: [...kids.replaceAll(/\d+ 0 R/g, "").matchAll(/\d+/g)].map((found) => Number(found[0])),
    ...(/\/Alt \(/.test(dict) || /\/Alt </.test(dict) ? { alt: true } : {}),
    ...(referenced(dict, "Pg") === undefined ? {} : { page: referenced(dict, "Pg") }),
  };
}

function finding(rule: PdfConformRule, detail: string): PdfConformFinding {
  return { rule, detail };
}

function elementsOf(file: PdfParsedFile): Map<number, PdfStructElement> {
  const out = new Map<number, PdfStructElement>();
  for (const [id, object] of file.objects) {
    if (!object.dict.includes("/Type /StructElem")) continue;
    const element = structElement(id, object.dict);
    if (element !== undefined) out.set(id, element);
  }
  return out;
}

function leavesOf(elements: ReadonlyMap<number, PdfStructElement>, from: readonly number[]): PdfStructElement[] {
  return from.flatMap((id) => {
    const element = elements.get(id);
    if (element === undefined) return [];
    return element.children.length === 0 ? [element] : leavesOf(elements, element.children);
  });
}

const CHILDREN: Readonly<Record<string, readonly string[]>> = { L: ["LI"], LI: ["Lbl", "LBody"], TR: ["TD", "TH"], Table: ["TR"] };

/** Every way the emitted bytes fall short of PDF/UA-1's structural requirements. @internal */
export async function conformPdf(bytes: Uint8Array<ArrayBuffer>): Promise<PdfConformFinding[]> {
  const file = await parsePdfObjects(bytes);
  const findings: PdfConformFinding[] = [];
  const catalog = [...file.objects.values()].find((object) => object.dict.includes("/Type /Catalog"))?.dict ?? "";
  const rootId = referenced(catalog, "StructTreeRoot");
  if (rootId === undefined) return [finding("document-root", "the catalog names no /StructTreeRoot, so the file declares no structure at all")];

  const root = file.objects.get(rootId)?.dict ?? "";
  const elements = elementsOf(file);
  const rootKids = [...(/\/K \[([^\]]*)\]/.exec(root)?.[1] ?? "").matchAll(/(\d+) 0 R/g)].map((found) => Number(found[1]));
  const document = rootKids.length === 1 ? elements.get(rootKids[0] ?? 0) : undefined;
  if (document?.type !== "Document") {
    findings.push(finding("document-root", `the root must list exactly one /Document, and lists ${rootKids.length} kid(s)`));
  }

  for (const element of elements.values()) {
    const allowed = CHILDREN[element.type];
    if (allowed === undefined) continue;
    for (const child of element.children) {
      const type = elements.get(child)?.type ?? "?";
      if (allowed.includes(type)) continue;
      const rule: PdfConformRule = element.type === "L" || element.type === "LI" ? "list-shape" : "table-shape";
      findings.push(finding(rule, `a /${element.type} may hold only ${allowed.join(" or ")}, and holds a /${type}`));
    }
  }

  const leaves = leavesOf(elements, rootKids);
  for (const leaf of leaves) {
    if (leaf.type === "Figure" && leaf.alt !== true) {
      findings.push(finding("figure-alt", `a /Figure with no /Alt announces nothing; give element ${leaf.id} its alternate text`));
    }
  }

  let last = 0;
  for (const leaf of leaves) {
    const level = Number(HEADING.exec(leaf.type)?.[1] ?? 0);
    if (level === 0) continue;
    if (last !== 0 && level > last + 1) findings.push(finding("heading-skip", `an /H${level} follows an /H${last}, which skips a level`));
    last = level;
  }

  findings.push(...unresolvedMarks(file, elements));
  parentTree(file).keys.forEach((key, at, keys) => {
    const before = keys[at - 1];
    if (before === undefined || key > before) return;
    findings.push(finding("parent-tree-keys", `/Nums lists key ${key} after key ${before}, and each key must be greater than the one before it`));
  });
  findings.push(...annotationFindings(file, elements, parentTree(file).annots));
  findings.push(...archivalFindings(file));
  findings.push(...metadataFindings(file));
  return findings;
}

function rootOf(file: PdfParsedFile): string {
  const catalog = [...file.objects.values()].find((object) => object.dict.includes("/Type /Catalog"))?.dict ?? "";
  return file.objects.get(referenced(catalog, "StructTreeRoot") ?? 0)?.dict ?? "";
}

function parentTree(file: PdfParsedFile): { pages: Map<number, number[]>; annots: Map<number, number>; keys: number[] } {
  // A page's `/Nums` key holds an array indexed by marked-content id, and an annotation's holds exactly one reference.
  const nums = /\/Nums \[([\S\s]*?)\] >>/.exec(file.objects.get(referenced(rootOf(file), "ParentTree") ?? 0)?.dict ?? "")?.[1] ?? "";
  const pages = new Map(
    [...nums.matchAll(/(\d+) \[([^\]]*)\]/g)].map((found) => [
      Number(found[1]),
      [...(found[2] ?? "").matchAll(/(\d+) 0 R/g)].map((listed) => Number(listed[1])),
    ]),
  );
  // The array entries are removed before the scalars are read: two scalars in a row share the `R`
  // that separates them, and a pattern consuming it matches only every other one.
  const scalars = nums.replaceAll(/\d+ \[[^\]]*\]/g, "");
  const annots = new Map([...scalars.matchAll(/(\d+) (\d+) 0 R/g)].map((found) => [Number(found[1]), Number(found[2])]));
  // Read apart from the maps, which keep one value a key and so would hide a key listed twice.
  const keys = [...nums.matchAll(/(\d+) (?:\[[^\]]*\]|\d+ 0 R)/g)].map((found) => Number(found[1]));
  return { pages, annots, keys };
}

function unresolvedMarks(file: PdfParsedFile, elements: ReadonlyMap<number, PdfStructElement>): PdfConformFinding[] {
  const findings: PdfConformFinding[] = [];
  const byKey = parentTree(file).pages;

  for (const [id, object] of file.objects) {
    if (!object.dict.startsWith("<< /Type /Page ")) continue;
    const key = Number(/\/StructParents (\d+)/.exec(object.dict)?.[1] ?? -1);
    const stream = decoder.decode(file.objects.get(referenced(object.dict, "Contents") ?? 0)?.stream);
    const opened = [...stream.matchAll(/\/MCID (\d+) >> BDC/g)].map((found) => Number(found[1]));
    const listed = byKey.get(key) ?? [];
    for (const mcid of opened) {
      const owner = elements.get(listed[mcid] ?? 0);
      if (owner?.marks.includes(mcid) === true && owner.page === id) continue;
      findings.push(finding("mcid-unresolved", `page ${id} opens /MCID ${mcid}, which no element at offset ${mcid} of key ${key} owns`));
    }
    if (opened.length !== listed.length) {
      findings.push(
        finding("mcid-unresolved", `page ${id} opens ${opened.length} marked run(s) against ${listed.length} element(s) at key ${key}`),
      );
    }
  }
  return findings;
}

function wordsOfMark(stream: string, mcid: number): string[] {
  const opened = new RegExp(String.raw`<< /MCID ${mcid} >> BDC\n([\S\s]*?)\nEMC`).exec(stream)?.[1] ?? "";
  return [...opened.matchAll(/\(((?:\\.|[^()\\])*)\) Tj/g)].map((found) => found[1] ?? "");
}

function annotationFindings(
  file: PdfParsedFile,
  elements: ReadonlyMap<number, PdfStructElement>,
  byKey: ReadonlyMap<number, number>,
): PdfConformFinding[] {
  const findings: PdfConformFinding[] = [];
  const seen = new Set<number>();
  const streams = new Map<number, string>();
  for (const [id, object] of file.objects) {
    if (!object.dict.startsWith("<< /Type /Page ")) continue;
    if (!object.dict.includes("/Tabs /S"))
      findings.push(finding("page-tabs", `page ${id} carries no /Tabs /S, so tab order follows /Annots and not the tree`));
    streams.set(id, decoder.decode(file.objects.get(referenced(object.dict, "Contents") ?? 0)?.stream));
  }

  for (const [id, object] of file.objects) {
    if (!object.dict.includes("/Subtype /Link")) continue;
    if (!/\/F 4\b/.test(object.dict))
      findings.push(finding("annot-flags", `annotation ${id} does not set /F 4, so Print is unset or NoView is not cleared`));
    const key = Number(/\/StructParent (\d+)/.exec(object.dict)?.[1] ?? -1);
    if (key < 0) {
      findings.push(
        finding("annot-parent", `annotation ${id} carries no /StructParent, so a reader who tabbed to it cannot walk back to the tree`),
      );
      continue;
    }
    if (seen.has(key))
      findings.push(finding("annot-key", `key ${key} is claimed by more than one annotation, so one of them resolves to the other's element`));
    seen.add(key);
    const owner = elements.get(byKey.get(key) ?? 0);
    if (owner === undefined || owner.type !== "Link") {
      findings.push(finding("annot-parent", `annotation ${id} names key ${key}, which resolves to no /Link element`));
      continue;
    }
    const declared = /\/Contents \(((?:\\.|[^()\\])*)\)/.exec(object.dict)?.[1];
    const stream = streams.get(owner.page ?? 0) ?? "";
    const painted = owner.marks.flatMap((mark) => wordsOfMark(stream, mark)).join(" ");
    if (declared !== undefined && declared !== painted) {
      findings.push(
        finding("annot-contents", `annotation ${id} is described as ${declared}, but the element it owns paints ${painted || "nothing"}`),
      );
    }
  }

  const next = Number(/\/ParentTreeNextKey (\d+)/.exec(rootOf(file))?.[1] ?? -1);
  const issued = [
    ...seen,
    ...[...file.objects.values()].flatMap((object) => [...object.dict.matchAll(/\/StructParents (\d+)/g)].map((found) => Number(found[1]))),
  ];
  for (const key of issued) {
    if (key >= next)
      findings.push(finding("parent-tree-next-key", `key ${key} was issued but /ParentTreeNextKey is ${next}, so the next update would reuse it`));
  }
  return findings;
}

function archivalFindings(file: PdfParsedFile): PdfConformFinding[] {
  const findings: PdfConformFinding[] = [];
  const packet = decoder.decode([...file.objects.values()].find((object) => object.dict.includes("/Type /Metadata"))?.stream);
  const level = /<pdfaid:conformance>([BUA])<\/pdfaid:conformance>/.exec(packet)?.[1];
  if (level === undefined) return findings;
  if (!/<pdfaid:part>[23]<\/pdfaid:part>/.test(packet)) {
    findings.push(finding("pdfa-declaration", "the packet names a conformance letter but no part, so it declares half a level"));
  }
  if (packet.includes("pdfuaid:part") && !packet.includes("pdfaExtension:schemas")) {
    findings.push(finding("pdfa-declaration", "the packet declares PDF/UA beside PDF/A without describing the pdfuaid schema PDF/A requires"));
  }

  const catalog = [...file.objects.values()].find((object) => object.dict.includes("/Type /Catalog"))?.dict ?? "";
  const intents = [...catalog.matchAll(/\/Type \/OutputIntent/g)];
  if (intents.length !== 1) {
    findings.push(finding("output-intent", `a PDF/A file declares exactly one output intent, and this one declares ${intents.length}`));
  } else {
    const profile = file.objects.get(referenced(catalog, "DestOutputProfile") ?? 0);
    const device = profile?.stream === undefined ? "" : String.fromCharCode(...profile.stream.subarray(12, 16));
    if (device !== "mntr" && device !== "prtr") {
      findings.push(finding("output-intent", `the destination profile has device class ${device || "none"}, and PDF/A admits only mntr or prtr`));
    }
  }

  for (const [id, object] of file.objects) {
    if (object.dict.includes("/Type /Font") && object.dict.includes("/Subtype /Type1")) {
      findings.push(finding("font-not-embedded", `font ${id} is a base-14 Type1 face, whose glyphs the file does not carry`));
    }
    if (!object.dict.startsWith("<< /Type /Page ")) continue;
    const stream = decoder.decode(file.objects.get(referenced(object.dict, "Contents") ?? 0)?.stream);
    const composites = /\/GS\d+ gs/.test(stream) || /\/Sh\d+ sh/.test(stream);
    if (composites && !object.dict.includes("/Group")) {
      findings.push(
        finding("transparency-group", `page ${id} composites but names no blending space, which PDF/A reads as undeclared transparency`),
      );
    }
  }
  return findings;
}

// PDF/A requires every `/Info` entry to have an XMP counterpart that agrees with it.
const COUNTERPARTS: readonly (readonly [string, string])[] = [
  ["Title", "dc:title"],
  ["Author", "dc:creator"],
  ["Subject", "dc:description"],
  ["Keywords", "pdf:Keywords"],
  ["Creator", "xmp:CreatorTool"],
  ["Producer", "pdf:Producer"],
  ["CreationDate", "xmp:CreateDate"],
  ["ModDate", "xmp:ModifyDate"],
];

function agree(declared: string, shown: string): boolean {
  // A date is `D:20260921093000Z` in the dictionary and `2026-09-21T09:30:00Z` in the packet, so both reduce to their digits.
  if (!/^D:\d/.test(declared)) return declared === shown;
  const digits = (text: string): string => text.replaceAll(/\D/g, "");
  return digits(declared) === digits(shown);
}

function dictionaryValue(info: string, key: string): string | undefined {
  // `pdfTextString` writes `<FEFF…>` once a value passes printable ASCII, so the hex form is read as well as the literal.
  const literal = new RegExp(`/${key} \\(((?:\\\\.|[^()\\\\])*)\\)`).exec(info)?.[1];
  if (literal !== undefined) return literal;
  const hex = new RegExp(`/${key} <FEFF([\\dA-Fa-f]*)>`).exec(info)?.[1];
  if (hex === undefined) return undefined;
  return (hex.match(/.{4}/g) ?? []).map((unit) => String.fromCharCode(Number.parseInt(unit, 16))).join("");
}

function metadataFindings(file: PdfParsedFile): PdfConformFinding[] {
  // The packet is UTF-8 by XMP's own rule, while the rest of the file is read byte for byte.
  const packet = new TextDecoder().decode([...file.objects.values()].find((object) => object.dict.includes("/Type /Metadata"))?.stream);
  if (!packet.includes("pdfaid:conformance")) return [];
  const info = [...file.objects.values()].find((object) => /\/(Title|Producer|CreationDate) [(<]/.test(object.dict))?.dict ?? "";
  const findings: PdfConformFinding[] = [];
  for (const [key, property] of COUNTERPARTS) {
    const value = dictionaryValue(info, key);
    if (value === undefined) continue;
    const shown = new RegExp(`<${property}(?:[^>]*)>([\\S\\s]*?)</${property}>`).exec(packet)?.[1] ?? "";
    const stripped = shown.replaceAll(/<[^>]*>/g, "").trim();
    if (agree(value, stripped)) continue;
    findings.push(finding("info-xmp-mismatch", `/${key} is ${value} and ${property} is ${stripped || "absent"}; PDF/A requires the two to agree`));
  }
  return findings;
}
