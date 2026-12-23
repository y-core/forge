import { countDashes, dashDensityOf } from "./svg-dash";
import { layersOpacity } from "./svg-opacity";
import { numbersIn, readSegments, SEGMENT_NUMBERS } from "./svg-path";
import type { SanitizedSvg } from "./types";

const MAX_ADDED_ELEMENTS = 2_000;
const MAX_SOURCE_DEPTH = 64;
const MAX_NESTED_RESOURCES = 2;
// Chromium paints a pattern or a mask on a surface of its own, which costs about as much as this many shapes, however little it holds.
const SURFACE_ELEMENTS = 30;
// It paints a faded group, or a clip it cannot reduce to one outline, on a layer that costs less.
const LAYER_ELEMENTS = 12;
// How much of each Chromium paints in about the time one plain shape takes.
const VERTICES_PER_ELEMENT = 8;
const CHARACTERS_PER_ELEMENT = 2;
const ATTRIBUTE_CHARACTERS_PER_ELEMENT = 200;
const DASHES_PER_ELEMENT = 2.5;
const STOPS_PER_ELEMENT = 100;
const GRADIENT_ELEMENTS = 16;
// Chromium unites the outlines of a clip that holds several, in a time that grows with the square of their segments.
const SQUARED_SEGMENTS_PER_ELEMENT = 40;

type InheritedReference = "fill" | "stroke" | "marker-start" | "marker-mid" | "marker-end";

// A gradient is no target here, since it holds no elements to count: `gradientWeightOf` weighs each paint of one.
const INHERITED_TARGETS: Readonly<Record<InheritedReference, string>> = {
  fill: "pattern",
  stroke: "pattern",
  "marker-start": "marker",
  "marker-mid": "marker",
  "marker-end": "marker",
};
const inheritedNames = Object.keys(INHERITED_TARGETS) as InheritedReference[];
const OWN_TARGETS = { "clip-path": "clipPath", mask: "mask" };
const REFERENCES = [...inheritedNames, ...Object.keys(OWN_TARGETS)];
const PAINTED: ReadonlySet<string> = new Set(["path", "polygon", "polyline", "rect", "circle", "ellipse", "line"]);
const TEXTUAL: ReadonlySet<string> = new Set(["text", "tspan"]);
const MARKED: ReadonlySet<string> = new Set(["path", "polygon", "polyline", "line"]);
// Their content inherits from where it is written, never from the shape that refers to it.
const RESOURCES: ReadonlySet<string> = new Set(["pattern", "marker", "mask", "clipPath"]);

const SURFACES: ReadonlySet<string> = new Set(["pattern", "mask"]);

// An arc's two flags may run into the number after them, which leaves five numbers of its seven.
const FEWEST_ARC_NUMBERS = 5;

interface Expansion {
  readonly elements: number;
  readonly unreplaced: Readonly<Record<InheritedReference, number>>;
}

// A browser ignores a paint it cannot read, and the shape then inherits. Any paint not listed here counts as inherited, a color this
// misses included, so a miss can only refuse a drawing.
const REPLACING_PAINT =
  /^(?:url\(#.*|#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|none|transparent|currentcolor|aqua|black|blue|fuchsia|gray|green|lime|maroon|navy|olive|orange|purple|red|silver|teal|white|yellow)$/i;
const CONTEXT_PAINT = /context-(?:fill|stroke)/i;

type InheritedValues = Readonly<Partial<Record<InheritedReference, string>>>;

const NOTHING_UNREPLACED: Expansion["unreplaced"] = { fill: 0, stroke: 0, "marker-start": 0, "marker-mid": 0, "marker-end": 0 };
const NOTHING: Expansion = { elements: 0, unreplaced: NOTHING_UNREPLACED };

function attributesOf(node: SanitizedSvg): Map<string, string> {
  return new Map(node.attributes.flatMap(([name, value]) => (typeof value === "string" ? [[name, value] as const] : [])));
}

function countVertices(tag: string, attributes: ReadonlyMap<string, string>): number {
  if (tag === "line") return 0;
  if (tag !== "path") return Math.ceil(numbersIn(attributes.get("points") ?? "").length / 2);
  let vertices = 0;
  for (const { command, written } of readSegments(attributes.get("d") ?? "")) {
    const kind = command.toLowerCase();
    vertices += Math.max(1, Math.ceil(written.length / (kind === "a" ? FEWEST_ARC_NUMBERS : (SEGMENT_NUMBERS[kind] ?? 1))));
  }
  return vertices;
}

function countTextPaints(node: SanitizedSvg, rotated: boolean): number {
  let paints = 0;
  // Chromium paints a pattern again for each run of text, and for each character of a rotated one.
  for (const child of node.children) if (typeof child === "string" && child.trim() !== "") paints += rotated ? child.length : 1;
  return paints;
}

function weightOf(node: SanitizedSvg, attributes: ReadonlyMap<string, string>): number {
  const vertices = MARKED.has(node.tag) ? countVertices(node.tag, attributes) : 0;
  let characters = 0;
  for (const child of node.children) if (typeof child === "string") characters += child.length;
  let attributed = 0;
  for (const value of attributes.values()) attributed += value.length;
  return (
    1 +
    Math.floor(vertices / VERTICES_PER_ELEMENT) +
    Math.floor(characters / CHARACTERS_PER_ELEMENT) +
    Math.floor(attributed / ATTRIBUTE_CHARACTERS_PER_ELEMENT)
  );
}

function unreplacedOf(node: SanitizedSvg, attributes: ReadonlyMap<string, string>, rotated: boolean): Record<InheritedReference, number> {
  const { tag } = node;
  const painted = TEXTUAL.has(tag) ? countTextPaints(node, rotated) : Number(PAINTED.has(tag));
  const marked = MARKED.has(tag) ? 1 : 0;
  const vertices = marked === 1 ? countVertices(tag, attributes) : 0;
  return { fill: painted, stroke: painted, "marker-start": marked, "marker-mid": vertices, "marker-end": marked };
}

function ownValueOf(name: InheritedReference, attributes: ReadonlyMap<string, string>): string | undefined {
  const value = attributes.get(name);
  const paint = name === "fill" || name === "stroke";
  return value === undefined || (paint && !REPLACING_PAINT.test(value)) ? undefined : value;
}

function clipsByLayer(target: SanitizedSvg): boolean {
  if (target.tag !== "clipPath") return false;
  return target.children.some(
    (child) => typeof child === "object" && (!PAINTED.has(child.tag) || child.attributes.some(([name]) => name === "clip-path")),
  );
}

function weighUnitedClips(resources: Iterable<SanitizedSvg>, byId: ReadonlyMap<string, SanitizedSvg>): number {
  const segments = new Map<SanitizedSvg, number>();
  let weight = 0;
  for (const clip of resources) {
    if (clip.tag !== "clipPath") continue;
    let outlines = 0;
    let united = 0;
    for (const child of clip.children) {
      if (typeof child === "string") continue;
      const outline = child.tag === "use" ? byId.get(attributesOf(child).get("href")?.slice(1) ?? "") : child;
      if (outline === undefined || !PAINTED.has(outline.tag)) continue;
      const counted = segments.get(outline) ?? Math.max(1, countVertices(outline.tag, attributesOf(outline)));
      segments.set(outline, counted);
      outlines += 1;
      united += counted;
    }
    if (outlines > 1) weight += Math.floor(united ** 2 / SQUARED_SEGMENTS_PER_ELEMENT);
  }
  return weight;
}

function gradientWeightOf(target: SanitizedSvg | undefined): number {
  return target?.tag.endsWith("Gradient") === true ? GRADIENT_ELEMENTS + Math.floor(target.children.length / STOPS_PER_ELEMENT) : 0;
}

function idIn(value: string | undefined): string | undefined {
  return value?.startsWith("url(#") ? value.slice(5, -1) : undefined;
}

function referencedIds(attributes: ReadonlyMap<string, string>): string[] {
  return REFERENCES.flatMap((name) => idIn(attributes.get(name)) ?? []);
}

function indexDrawing(root: SanitizedSvg) {
  const byId = new Map<string, SanitizedSvg>();
  const inheritedBy = new Map<SanitizedSvg, InheritedValues>();
  const inheritedIds = new Map<SanitizedSvg, readonly string[]>();
  const rotatedNodes = new Set<SanitizedSvg>();
  let written = 0;
  let reusedDensity = 0;
  let stroked = false;
  const densities = new Map<SanitizedSvg, number>();
  let patterned = false;
  let repainting = false;
  const pending: { node: SanitizedSvg; inherited: InheritedValues; references: InheritedValues; density: number }[] = [
    { node: root, inherited: {}, references: {}, density: 0 },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, inherited, references } = next;
    const attributes = attributesOf(node);
    written += weightOf(node, attributes);
    const density = dashDensityOf(attributes) ?? next.density;
    if (density > 0) densities.set(node, density);
    if (node.tag === "use") reusedDensity = Math.max(reusedDensity, density);
    const id = attributes.get("id");
    if (id !== undefined && !byId.has(id)) byId.set(id, node);
    if (RESOURCES.has(node.tag)) {
      inheritedBy.set(node, inherited);
      inheritedIds.set(
        node,
        Object.values(references).flatMap((value) => idIn(value) ?? []),
      );
    }
    if (attributes.has("rotate")) rotatedNodes.add(node);
    const rotated = rotatedNodes.has(node);
    stroked ||= ["stroke", "marker-start", "marker-mid", "marker-end"].some((name) => !/^none$/i.test(attributes.get(name) ?? "none"));
    patterned ||= node.tag === "pattern";
    repainting ||= CONTEXT_PAINT.test(`${attributes.get("fill")} ${attributes.get("stroke")}`);
    // The page's stylesheet, `markdown.css` included, may underline a link whatever its attributes say.
    repainting ||= node.tag === "a" || !/^none$/i.test(attributes.get("text-decoration") ?? "none");
    const own = inheritedNames.map((name) => [name, ownValueOf(name, attributes)] as const).filter(([, value]) => value !== undefined);
    const passed = own.length === 0 ? inherited : { ...inherited, ...Object.fromEntries(own) };
    const ownReferences = inheritedNames.filter((name) => idIn(attributes.get(name)) !== undefined).map((name) => [name, attributes.get(name)]);
    const passedReferences = ownReferences.length === 0 ? references : { ...references, ...Object.fromEntries(ownReferences) };
    for (let at = node.children.length - 1; at >= 0; at--) {
      const child = node.children[at];
      if (typeof child !== "object") continue;
      if (rotated) rotatedNodes.add(child);
      pending.push({ node: child, inherited: passed, references: passedReferences, density });
    }
  }
  return { byId, inheritedBy, inheritedIds, rotatedNodes, densities, reusedDensity, stroked, written, repaintsPatterns: patterned && repainting };
}

function nestsTooDeep(
  root: SanitizedSvg,
  byId: ReadonlyMap<string, SanitizedSvg>,
  inheritedIds: ReadonlyMap<SanitizedSvg, readonly string[]>,
): boolean {
  function collectResources(from: readonly SanitizedSvg[], found: Set<SanitizedSvg>): boolean {
    const written = new Set<SanitizedSvg>();
    const reused = new Set<SanitizedSvg>();
    // `holder` is the resource a node is written in, whose reference to itself a browser skips.
    const pending: { node: SanitizedSvg; holder: SanitizedSvg | undefined }[] = from.map((node) => ({ node, holder: node }));
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { node, holder } = next;
      const seen = holder === undefined ? reused : written;
      if (seen.has(node)) continue;
      seen.add(node);
      const attributes = attributesOf(node);
      const href = byId.get(attributes.get("href")?.slice(1) ?? "");
      for (const id of [...referencedIds(attributes), ...(holder === node ? (inheritedIds.get(node) ?? []) : [])]) {
        const target = byId.get(id);
        if (target === undefined || target === holder || !RESOURCES.has(target.tag)) continue;
        if (target.tag === "pattern" && from[0]?.tag === "pattern") return true;
        found.add(target);
      }
      if (node.tag === "pattern" && href?.tag === "pattern" && href !== holder) found.add(href);
      if (node.tag === "use" && href !== undefined) pending.push({ node: href, holder: undefined });
      for (const child of node.children) if (typeof child === "object" && !RESOURCES.has(child.tag)) pending.push({ node: child, holder });
    }
    return false;
  }

  // Read from the attributes alone, whatever paint wins, so that a cost the count misses cannot multiply from level to level.
  let level = new Set([root]);
  for (let depth = 0; level.size > 0; depth++) {
    if (depth > MAX_NESTED_RESOURCES) return true;
    const deeper = new Set<SanitizedSvg>();
    const tiles = [...level].filter((node) => node.tag === "pattern");
    const others = [...level].filter((node) => node.tag !== "pattern");
    if (collectResources(others, deeper) || collectResources(tiles, deeper)) return true;
    level = deeper;
  }
  return false;
}

/** Whether a drawing costs too much to paint beyond the elements it writes, or its references run in a cycle through another id. @internal */
export function expandsPastBound(root: SanitizedSvg): boolean {
  const { byId, inheritedBy, inheritedIds, rotatedNodes, densities, reusedDensity, stroked, written, repaintsPatterns } = indexDrawing(root);
  const ceiling = written + MAX_ADDED_ELEMENTS + 1;
  const settled = new Map<SanitizedSvg, Expansion>();
  const active = new Set<SanitizedSvg>();
  const path: { node: SanitizedSvg; id: string | undefined }[] = [];
  // A context paint takes the paint of the shape that refers to it, so a marker paints that shape's pattern at every vertex.
  // A line decorating a text costs over 50 paints of its pattern.
  let refused = repaintsPatterns || nestsTooDeep(root, byId, inheritedIds);

  // A browser skips a reference to what it is already painting. The skip is wrong for any other id on the way, whose own count would
  // keep it, so only a cycle through no other id adds nothing.
  function closesOverAnotherId(target: SanitizedSvg): boolean {
    for (let at = path.length - 1; at >= 0 && path[at]?.node !== target; at--) if (path[at]?.id !== undefined) return true;
    return false;
  }

  function follow(id: string | undefined, tag?: string): Expansion {
    const target = id === undefined ? undefined : byId.get(id);
    if (target === undefined || (tag !== undefined && target.tag !== tag)) return NOTHING;
    if (!active.has(target)) {
      const content = measure(target);
      const surface = SURFACES.has(target.tag) ? SURFACE_ELEMENTS : clipsByLayer(target) ? LAYER_ELEMENTS : 0;
      return surface === 0 ? content : { ...content, elements: content.elements + surface };
    }
    if (closesOverAnotherId(target)) refused = true;
    return NOTHING;
  }

  function measure(node: SanitizedSvg): Expansion {
    const known = settled.get(node);
    if (known !== undefined) return known;
    if (refused || path.length > MAX_ADDED_ELEMENTS + MAX_SOURCE_DEPTH) {
      refused = true;
      return NOTHING;
    }
    const attributes = attributesOf(node);
    active.add(node);
    path.push({ node, id: attributes.get("id") });

    let elements = weightOf(node, attributes);
    elements += Math.floor(countDashes(node.tag, attributes, Math.max(densities.get(node) ?? 0, reusedDensity)) / DASHES_PER_ELEMENT);
    if (layersOpacity(node.tag, attributes.get("opacity"), stroked)) elements += LAYER_ELEMENTS;
    const unreplaced = unreplacedOf(node, attributes, rotatedNodes.has(node));
    const include = (part: Expansion) => {
      elements += part.elements;
      for (const name of inheritedNames) unreplaced[name] += part.unreplaced[name];
    };
    for (const child of node.children) if (typeof child === "object") include(measure(child));
    if (node.tag === "use") include(follow(attributes.get("href")?.slice(1)));
    if (node.tag === "pattern") elements += follow(attributes.get("href")?.slice(1), "pattern").elements;

    const resource = RESOURCES.has(node.tag);
    const inherited = inheritedBy.get(node) ?? {};
    for (const name of inheritedNames) {
      const value = ownValueOf(name, attributes) ?? inherited[name];
      if (value !== undefined && unreplaced[name] > 0)
        elements += unreplaced[name] * (follow(idIn(value), INHERITED_TARGETS[name]).elements + gradientWeightOf(byId.get(idIn(value) ?? "")));
      if (value !== undefined || resource) unreplaced[name] = 0;
    }
    for (const [name, tag] of Object.entries(OWN_TARGETS)) elements += follow(idIn(attributes.get(name)), tag).elements;

    path.pop();
    active.delete(node);
    // Held at the ceiling, or nested references overflow to `Infinity`, whose product with 0 is a `NaN` that passes the bound.
    for (const name of inheritedNames) unreplaced[name] = Math.min(unreplaced[name], ceiling);
    const expansion = { elements: Math.min(elements, ceiling), unreplaced };
    settled.set(node, expansion);
    return expansion;
  }

  const { elements } = measure(root);
  // Added once for each clip, since Chromium keeps the united outline for every use of it.
  return refused || elements - written + weighUnitedClips(inheritedBy.keys(), byId) > MAX_ADDED_ELEMENTS;
}
