import type { CssNode, DesignSystem } from "./types";
import type { ClassGroupsCheckOptions, ClassGroupTable, RootRow } from "./types";

const box = (property: string, suffix: string): [string, string[]][] => [
  [
    `${property}${suffix}`,
    [
      `${property}-top${suffix}`,
      `${property}-right${suffix}`,
      `${property}-bottom${suffix}`,
      `${property}-left${suffix}`,
      `${property}-inline${suffix}`,
      `${property}-block${suffix}`,
      `${property}-inline-start${suffix}`,
      `${property}-inline-end${suffix}`,
      `${property}-block-start${suffix}`,
      `${property}-block-end${suffix}`,
    ],
  ],
  [
    `${property}-inline${suffix}`,
    [`${property}-left${suffix}`, `${property}-right${suffix}`, `${property}-inline-start${suffix}`, `${property}-inline-end${suffix}`],
  ],
  [
    `${property}-block${suffix}`,
    [`${property}-top${suffix}`, `${property}-bottom${suffix}`, `${property}-block-start${suffix}`, `${property}-block-end${suffix}`],
  ],
];

/** Every CSS shorthand whose longhands a property-level view cannot see, physical and logical alike. */
export const SHORTHAND_CLOSURE: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ...box("padding", ""),
  ...box("margin", ""),
  [
    "inset",
    [
      "top",
      "right",
      "bottom",
      "left",
      "inset-inline",
      "inset-block",
      "inset-inline-start",
      "inset-inline-end",
      "inset-block-start",
      "inset-block-end",
    ],
  ],
  ["inset-inline", ["left", "right", "inset-inline-start", "inset-inline-end"]],
  ["inset-block", ["top", "bottom", "inset-block-start", "inset-block-end"]],
  ["gap", ["row-gap", "column-gap"]],
  ["overflow", ["overflow-x", "overflow-y"]],
  ["overscroll-behavior", ["overscroll-behavior-x", "overscroll-behavior-y"]],
  [
    "border-radius",
    [
      "border-top-left-radius",
      "border-top-right-radius",
      "border-bottom-right-radius",
      "border-bottom-left-radius",
      "border-start-start-radius",
      "border-start-end-radius",
      "border-end-end-radius",
      "border-end-start-radius",
    ],
  ],
  ...box("border", "-width"),
  ...box("border", "-color"),
  ...box("border", "-style"),
  ...box("scroll-padding", ""),
  ...box("scroll-margin", ""),
  ["flex", ["flex-grow", "flex-shrink", "flex-basis"]],
  ["place-content", ["align-content", "justify-content"]],
  ["place-items", ["align-items", "justify-items"]],
  ["place-self", ["align-self", "justify-self"]],
]);

const OWN_CLASS = /\.(?:\\.|[-\w])+/;

function selectorContext(selector: string | undefined, parent: string): string {
  if (selector === undefined) return parent;
  const nested = parent === "" ? selector : selector.replaceAll("&", parent);
  if (nested === "&" || nested.match(OWN_CLASS)?.[0] === nested) return "";
  return joinList(nested.replace(OWN_CLASS, "&"));
}

const joinList = (list: string): string => list.replace(/\s*,\s*/g, "|");

interface DeclarationScope {
  selector: string;
  atRules: string;
}

function scopeContext(scope: DeclarationScope): string {
  return [scope.atRules, scope.selector].filter((part) => part !== "").join(";");
}

function enterScope(node: CssNode, scope: DeclarationScope): DeclarationScope {
  if (node.kind === "rule") return { ...scope, selector: selectorContext(node.selector, scope.selector) };
  if (node.kind !== "at-rule" || node.name === undefined) return scope;
  const prelude = joinList(node.params === undefined || node.params === "" ? node.name : `${node.name} ${node.params}`);
  return { ...scope, atRules: scope.atRules === "" ? prelude : `${scope.atRules};${prelude}` };
}

function collect(nodes: readonly CssNode[], into: Set<string>, scope: DeclarationScope): void {
  for (const node of nodes) {
    if (node.kind === "declaration") {
      const context = scopeContext(scope);
      if (node.property !== undefined) into.add(context === "" ? node.property : `${node.property}@${context}`);
    } else if (node.kind === "at-rule" && node.name === "@property") continue;
    else if (node.nodes !== undefined) collect(node.nodes, into, enterScope(node, scope));
  }
}

const propertyOf = (token: string): string => token.split("@", 1)[0] as string;

/** The `--tw-*` variables and CSS properties a compiled utility sets, each tagged `@` the at-rules and selector it is set under when those are not the utility's own class alone. */
export function deriveUtilitySignature(nodes: readonly CssNode[]): string {
  const properties = new Set<string>();
  collect(nodes, properties, { selector: "", atRules: "" });
  return [...properties]
    .filter((token) => propertyOf(token).startsWith("--tw-") || !token.startsWith("--"))
    .sort()
    .join(",");
}

function expandShorthand(property: string): ReadonlySet<string> {
  const out = new Set([property]);
  const queue = [property];
  while (queue.length > 0) {
    for (const child of SHORTHAND_CLOSURE.get(queue.pop() as string) ?? []) {
      if (out.has(child)) continue;
      out.add(child);
      queue.push(child);
    }
  }
  return out;
}

/** Every property a group reaches once CSS shorthands are expanded, each keeping its selector context. */
export function expandGroupProperties(group: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const token of group.split(",")) {
    const property = propertyOf(token);
    const context = token.slice(property.length);
    for (const reached of expandShorthand(property)) out.add(`${reached}${context}`);
  }
  return out;
}

const isVariableOnly = (group: string): boolean => group.split(",").every((token) => propertyOf(token).startsWith("--tw-"));

const DEFAULT_KIND = "none";

const TYPE_HINTS: readonly string[] = [
  "absolute-size",
  "angle",
  "bg-size",
  "color",
  "family-name",
  "generic-name",
  "image",
  "integer",
  "length",
  "line-width",
  "number",
  "percentage",
  "position",
  "ratio",
  "relative-size",
  "size",
  "url",
  "vector",
];

// One probe per kind the rendered `arbitraryKind` answers. A kind is a set of values Tailwind's data types never tell apart, not a data
// type: `calc()` is a length, a number and a percentage at once, and each root's own type order decides which.
const ARBITRARY_PROBES: readonly (readonly [string, string])[] = [
  [DEFAULT_KIND, "[var(--x)]"],
  ["color", "[#abcdef]"],
  ["tint", "[rgb(calc(1)_0_0)]"],
  ["image", "[url(a.png)]"],
  ["math", "[calc(1px)]"],
  ["length", "[3px]"],
  ["lengths", "[3px_3px]"],
  ["number", "[3]"],
  ["percentage", "[10%]"],
  ["place", "[center]"],
  ["spaced", "[--spacing(2)_auto]"],
  ["offsets", "[--spacing(2)_--spacing(2)]"],
  ["extent", "[auto]"],
  ["line", "[thin]"],
  ["medium", "[medium]"],
  ["step", "[small]"],
  ["other", "[foo]"],
  ...TYPE_HINTS.map((hint): readonly [string, string] => [`${hint}:`, `[${hint}:var(--x)]`]),
];

const SR_ONLY_GROUP = "sr-only";

const SCALE_ROOT = "text-size";

const FACE_ROOT = "font-face";

function tally(values: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function modal(counts: ReadonlyMap<string, number>): string | undefined {
  let best: string | undefined;
  let bestCount = 0;
  for (const [key, count] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

const bare = (root: string): string => (root.startsWith("-") ? root.slice(1) : root);

// `getClassList()` enumerates a scale for `left` and nothing for `start`, so a root it leaves empty
// is asked directly whether it takes a scale value — as the bare roots above already are.
const SCALE_PROBES: readonly string[] = ["0", "4"];

const INTEGER_PROBES: readonly string[] = ["3", "13"];

function deriveOverrides(groups: readonly string[]): Map<string, readonly string[]> {
  const reaches = new Map(groups.map((group) => [group, expandGroupProperties(group)]));
  const out = new Map<string, readonly string[]>();
  for (const group of groups) {
    const own = reaches.get(group) as ReadonlySet<string>;
    const covered = groups
      .filter((other) => {
        if (other === group || isVariableOnly(other)) return false;
        const theirs = reaches.get(other) as ReadonlySet<string>;
        if (![...theirs].every((property) => own.has(property))) return false;
        if (theirs.size === own.size) {
          throw new Error(`Groups \`${group}\` and \`${other}\` reach the same properties, so an override edge between them would run both ways.`);
        }
        return true;
      })
      .sort();
    if (covered.length > 0) out.set(group, covered);
  }
  return out;
}

const stateRecipeGroup = (name: string): string => `forge:${name}`;

/** Reads every utility the design system knows and returns the conflict table `cn` resolves against. @public */
export function deriveClassGroups(ds: DesignSystem, stateRecipes: readonly string[] = []): ClassGroupTable {
  const conditional = new Set(stateRecipes);
  const signatures = (candidates: string[]): (string | undefined)[] =>
    ds.candidatesToAst(candidates).map((nodes) => (nodes !== null && nodes.length > 0 ? deriveUtilitySignature(nodes) : undefined));

  const statics = new Map<string, string>();
  const claim = (utility: string, group: string): void => {
    const name = bare(utility);
    const seen = statics.get(name);
    if (seen !== undefined && seen !== group) {
      throw new Error(`Utility \`${name}\` resolves to two signatures (\`${seen}\` and \`${group}\`) once its negative form is folded in.`);
    }
    statics.set(name, group);
  };

  const staticRoots = [...ds.utilities.keys("static")];
  const staticSignatures = signatures(staticRoots);
  for (let i = 0; i < staticRoots.length; i += 1) {
    const name = staticRoots[i] as string;
    // A state recipe's var-only signature would collide with a plain `ring-*`, so it takes a key no Tailwind utility reaches.
    const group = conditional.has(bare(name)) ? stateRecipeGroup(bare(name)) : staticSignatures[i];
    if (group !== undefined) claim(name, group);
  }
  for (const name of conditional) {
    if (!statics.has(name)) throw new Error(`\`${name}\` is declared a state recipe but the design system compiles no such static utility.`);
  }

  const functional = [...new Set(ds.utilities.keys("functional").map(bare))].sort();

  const bareSignatures = signatures(functional);
  for (let i = 0; i < functional.length; i += 1) {
    const group = bareSignatures[i];
    if (group !== undefined) claim(functional[i] as string, group);
  }

  const named = new Map<string, Map<string, string>>(functional.map((root) => [root, new Map<string, string>()]));
  const classList = ds.getClassList().map(([name]) => name);
  const classSignatures = signatures(classList);
  for (let i = 0; i < classList.length; i += 1) {
    const group = classSignatures[i];
    if (group === undefined) continue;
    const candidate = [...ds.parseCandidate(classList[i] as string)][0];
    if (candidate === undefined || candidate.kind !== "functional") continue;
    const value = candidate.value;
    if (value === undefined || value === null || value.kind !== "named") continue;
    named.get(bare(candidate.root))?.set(value.value, group);
  }

  const unlisted = functional.filter((root) => (named.get(root) as Map<string, string>).size === 0);
  const scaleNames = unlisted.flatMap((root) => SCALE_PROBES.map((value) => `${root}-${value}`));
  const scaleSignatures = signatures(scaleNames);
  const scaleGroups = new Map<string, string>();
  for (let i = 0; i < unlisted.length; i += 1) {
    const found = new Set(SCALE_PROBES.map((_, j) => scaleSignatures[i * SCALE_PROBES.length + j]));
    const only = found.size === 1 ? [...found][0] : undefined;
    if (only !== undefined) scaleGroups.set(unlisted[i] as string, only);
  }

  const integerSignatures = signatures(functional.flatMap((root) => INTEGER_PROBES.map((value) => `${root}-${value}`)));
  const integerGroups = new Map<string, string>();
  for (let i = 0; i < functional.length; i += 1) {
    const found = INTEGER_PROBES.map((_, j) => integerSignatures[i * INTEGER_PROBES.length + j]);
    if (found[0] !== undefined && found.every((group) => group === found[0])) integerGroups.set(functional[i] as string, found[0]);
  }

  statics.set("sr-only", SR_ONLY_GROUP);
  statics.set("not-sr-only", SR_ONLY_GROUP);

  const probeNames = functional.flatMap((root) => ARBITRARY_PROBES.map(([, probe]) => `${root}-${probe}`));
  const probeSignatures = signatures(probeNames);

  const roots = new Map<string, RootRow>();
  let cursor = 0;
  for (const root of functional) {
    const arbitraryGroups = new Map<string, string>();
    for (const [kind] of ARBITRARY_PROBES) {
      const group = probeSignatures[cursor];
      cursor += 1;
      if (group !== undefined) arbitraryGroups.set(kind, group);
    }

    const values = named.get(root) as Map<string, string>;
    const namedDefault = values.size > 0 ? modal(tally(values.values())) : scaleGroups.get(root);
    const arbitraryDefault = arbitraryGroups.get(DEFAULT_KIND) ?? modal(tally(arbitraryGroups.values()));
    const integer = integerGroups.get(root);
    const integerDefault = integer !== namedDefault ? integer : undefined;
    if (namedDefault === undefined && arbitraryDefault === undefined && integerDefault === undefined) continue;

    const row: RootRow = {};
    if (integerDefault !== undefined) row.integer = integerDefault;
    if (namedDefault !== undefined) {
      row.named = namedDefault;
      const minority = [...values].filter(([, group]) => group !== namedDefault);
      if (minority.length > 0) {
        const groups = new Set(minority.map(([, group]) => group));
        if (groups.size > 1) {
          throw new Error(`Functional root \`${root}\` spans ${groups.size + 1} signatures; the table encodes at most two per root.`);
        }
        row.exceptions = { values: minority.map(([value]) => value).sort(), group: [...groups][0] as string };
      }
    }
    if (arbitraryDefault !== undefined) {
      row.arbitrary = arbitraryDefault;
      const kinds = Object.fromEntries([...arbitraryGroups].filter(([, group]) => group !== arbitraryDefault));
      if (Object.keys(kinds).length > 0) row.kinds = kinds;
    }
    roots.set(root, row);
  }

  const textRow = roots.get("text");
  const fontSize = textRow?.exceptions?.group;
  if (fontSize !== undefined && !roots.has(SCALE_ROOT)) {
    const arbitrary = textRow?.kinds?.["length"] ?? textRow?.arbitrary;
    roots.set(SCALE_ROOT, arbitrary === undefined ? { named: fontSize } : { named: fontSize, arbitrary });
  }

  const fontRow = roots.get("font");
  const fontFamily = fontRow?.exceptions?.group;
  if (fontFamily !== undefined && !roots.has(FACE_ROOT)) {
    const arbitrary = fontRow?.kinds?.["other"] ?? fontRow?.arbitrary;
    roots.set(FACE_ROOT, arbitrary === undefined ? { named: fontFamily } : { named: fontFamily, arbitrary });
  }

  const groups = new Set<string>(statics.values());
  for (const row of roots.values()) {
    for (const group of [row.named, row.integer, row.arbitrary, row.exceptions?.group, ...Object.values(row.kinds ?? {})]) {
      if (group !== undefined) groups.add(group);
    }
  }

  const ordered = new Map([...roots].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  return { statics, roots: ordered, overrides: deriveOverrides([...groups].sort()) };
}

const quote = (value: string): string => JSON.stringify(value);

function interner(): { index: (key: string) => number; all: readonly string[] } {
  const keys: string[] = [];
  return {
    index: (key: string): number => {
      const found = keys.indexOf(key);
      if (found !== -1) return found;
      keys.push(key);
      return keys.length - 1;
    },
    all: keys,
  };
}

function renderRoots(table: ClassGroupTable): { valueSets: string; roots: string } {
  const sets = interner();

  const rows = [...table.roots].map(([root, row]) => {
    const parts: string[] = [];
    if (row.named !== undefined) parts.push(`n: ${quote(row.named)}`);
    if (row.integer !== undefined) parts.push(`i: ${quote(row.integer)}`);
    if (row.exceptions !== undefined) parts.push(`x: [${sets.index(row.exceptions.values.join(" "))}, ${quote(row.exceptions.group)}]`);
    if (row.arbitrary !== undefined) parts.push(`a: ${quote(row.arbitrary)}`);
    if (row.kinds !== undefined) {
      const byGroup = Map.groupBy(Object.entries(row.kinds), ([, group]) => group);
      const kinds = [...byGroup].map(([group, entries]) => `[${sets.index(entries.map(([kind]) => kind).join(" "))}, ${quote(group)}]`);
      parts.push(`k: [${kinds.join(", ")}]`);
    }
    return `  [${quote(root)}, { ${parts.join(", ")} }]`;
  });

  return { valueSets: sets.all.map((set) => `  [${set.split(" ").map(quote).join(", ")}]`).join(",\n"), roots: rows.join(",\n") };
}

const RESOLVER = `interface RootRow {
  readonly n?: string;
  readonly i?: string;
  readonly x?: readonly [number, string];
  readonly a?: string;
  readonly k?: readonly (readonly [number, string])[];
}

const valueSetLookups: readonly ReadonlySet<string>[] = VALUE_SETS.map((values) => new Set(values));

const INTEGER = /^\\d+$/;
const COLOR_NAMES: ReadonlySet<string> = new Set(
  (
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue " +
  "chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey " +
  "darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray " +
  "darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia " +
  "gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender " +
  "lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink " +
  "lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta " +
  "maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise " +
  "mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
  "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red " +
  "rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow " +
  "springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent currentcolor " +
  "canvas canvastext linktext visitedtext activetext buttonface buttontext buttonborder field fieldtext highlight highlighttext " +
  "selecteditem selecteditemtext mark marktext graytext accentcolor accentcolortext"
  ).split(" "),
);
const COLOR = /^(?:#|(?:rgba?|hsla?|hwb|color|(?:ok)?(?:lab|lch)|light-dark|color-mix|--alpha)\\()/i;
const IMAGES = /^(?:url|element|image|cross-fade|image-set|(?:repeating-)?(?:conic|linear|radial)-gradient)\\(/;
const MATH = /(?:calc|min|max|clamp|mod|rem|sin|cos|tan|atan2|pow|sqrt|hypot|log|exp|round)\\(/;
const NUMBER = /^[+-]?\\d*\\.?\\d+(?:e[+-]?\\d+)?$/i;
const PERCENTAGE = /^[+-]?\\d*\\.?\\d+(?:e[+-]?\\d+)?%$/i;
const LENGTH =
  /^(?:[+-]?\\d*\\.?\\d+(?:[eE][+-]?\\d+)?(?:cm|mm|Q|in|p[ctx]|r?(?:em|ex|ch|cap|ic|lh)|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))$|--spacing\\([^ ]*$)/;
const TYPE_HINT = /^([a-z-]+:)/;

const isExtent = (part: string): boolean => LENGTH.test(part) || PERCENTAGE.test(part);

function isLayeredSize(inner: string): boolean {
  const layers = inner.split(",").map((layer) => layer.split(" "));
  if (layers.some((parts) => parts.length > 2)) return false;
  return layers.some((parts) => /^(?:cover|contain)$/.test(parts.join(" ")) || parts.every((part) => part === "auto" || isExtent(part)));
}

function wordsKind(inner: string): string {
  const parts = inner.split(" ");
  const placed = parts.every((part) => /^(?:center|top|right|bottom|left|var\\(.*)$/.test(part) || isExtent(part));
  if (inner.startsWith("--spacing(")) return placed ? "offsets" : "spaced";
  if (inner === "medium") return "medium";
  if (/^(?:(?:xx?-)?(?:small|large)|xxx-large|smaller|larger)$/.test(inner)) return "step";
  if (parts.every((part) => LENGTH.test(part))) return "lengths";
  if (placed) return "place";
  if (isLayeredSize(inner)) return "extent";
  if (parts.every((part) => /^(?:thin|medium|thick)$/.test(part) || NUMBER.test(part) || LENGTH.test(part))) return "line";
  return /(?:^|,)\\d/.test(inner) ? "none" : "other";
}

function joinNested(value: string): string {
  let depth = 0;
  let joined = "";
  for (const ch of value) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    // Tailwind splits a value on top-level spaces and commas alone.
    if (depth === 0 || (ch !== " " && ch !== ",")) joined += ch;
  }
  return joined;
}

function arbitraryKind(value: string): string {
  const inner = joinNested(value.slice(1, -1).replaceAll("_", " "));
  const hint = TYPE_HINT.exec(inner)?.[1];
  if (hint !== undefined) return hint;
  if (value.startsWith("(") || inner.startsWith("var(")) return "none";
  if (IMAGES.test(inner)) return "image";
  if (COLOR.test(inner) || COLOR_NAMES.has(inner.toLowerCase())) return MATH.test(inner) ? "tint" : "color";
  if (MATH.test(inner)) return "math";
  if (LENGTH.test(inner)) return "length";
  if (PERCENTAGE.test(inner)) return "percentage";
  if (NUMBER.test(inner)) return "number";
  return wordsKind(inner);
}

function kindGroup(row: RootRow, value: string): string | undefined {
  const kind = arbitraryKind(value);
  return row.k?.find(([set]) => (valueSetLookups[set] as ReadonlySet<string>).has(kind))?.[1] ?? row.a;
}

function rootGroup(row: RootRow, value: string): string | undefined {
  if (value.startsWith("[") || value.startsWith("(")) return kindGroup(row, value);
  if (row.i !== undefined && INTEGER.test(value)) return row.i;
  if (row.x !== undefined && (valueSetLookups[row.x[0]] as ReadonlySet<string>).has(value)) return row.x[1];
  return row.n;
}

/** Names the CSS concern a modifier-stripped utility sets, or \`undefined\` when it is outside the table. @internal */
export function classGroup(utility: string): string | undefined {
  if (utility.length === 0) return undefined;

  if (utility.startsWith("[")) {
    const colon = utility.indexOf(":");
    return colon === -1 ? undefined : \`arb:\${utility.slice(1, colon)}\`;
  }

  const bare = utility.startsWith("-") ? utility.slice(1) : utility;

  const exact = STATIC_GROUPS.get(bare);
  if (exact !== undefined) return exact;

  // Longest root wins, so \`text-shadow-md\` is read as a shadow rather than as a color.
  for (let i = bare.length - 1; i > 0; i -= 1) {
    if (bare[i] !== "-") continue;
    const row = ROOT_GROUPS.get(bare.slice(0, i));
    if (row !== undefined) return rootGroup(row, bare.slice(i + 1));
  }

  return undefined;
}`;

/** Renders the derived table as the `class-groups.ts` module source, banner and resolver included. @public */
export function renderClassGroups(table: ClassGroupTable, module: Pick<ClassGroupsCheckOptions, "table" | "fixer">): string {
  const statics = [...table.statics]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([name, group]) => `  [${quote(name)}, ${quote(group)}]`)
    .join(",\n");
  const { valueSets, roots } = renderRoots(table);
  const overrides = [...table.overrides].map(([group, covered]) => `  [${quote(group)}, [${covered.map(quote).join(", ")}]]`).join(",\n");

  return [
    `// ${module.table.slice(module.table.lastIndexOf("/") + 1)} — GENERATED — do not edit; run \`${module.fixer}\`.`,
    "",
    "const STATIC_GROUPS: ReadonlyMap<string, string> = new Map<string, string>([",
    `${statics},`,
    "]);",
    "",
    "const VALUE_SETS: readonly (readonly string[])[] = [",
    `${valueSets},`,
    "];",
    "",
    "const ROOT_GROUPS: ReadonlyMap<string, RootRow> = new Map<string, RootRow>([",
    `${roots},`,
    "]);",
    "",
    "/** One-directional override edges: accepting a shorthand marks its longhands consumed, never the reverse. */",
    "export const GROUP_OVERRIDES: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([",
    `${overrides},`,
    "]);",
    "",
    RESOLVER,
    "",
  ].join("\n");
}
