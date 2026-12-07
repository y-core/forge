import type { ModernCssReportedId } from "../../lint/types";
import { findCssBlocks, isModernCssSuppressed } from "./modern-css-parse";
import { findClosingBracket, maskSourceComments, findLineAtIndex } from "./source-scan";
import type { ModernCssFinding, ModernCssSourceContext } from "./types";

interface Emitter {
  file: string;
  lines: readonly string[];
  scanned: string;
  findings: ModernCssFinding[];
}

function emit(out: Emitter, index: number, ruleId: ModernCssReportedId, detail: string): void {
  const line = findLineAtIndex(out.scanned, index);
  if (isModernCssSuppressed(out.lines, line, ruleId)) return;
  out.findings.push({ file: out.file, line, ruleId, detail });
}

function emitter(source: string, file: string): Emitter {
  return { file, lines: source.split("\n"), scanned: maskSourceComments(source), findings: [] };
}

function callRegions(source: string, pattern: RegExp): { start: number; body: string }[] {
  const out: { start: number; body: string }[] = [];
  for (const match of source.matchAll(pattern)) {
    const open = match.index + match[0].length - 1;
    const close = findClosingBracket(source, open);
    if (close === -1) continue;
    out.push({ start: open + 1, body: source.slice(open + 1, close) });
  }
  return out;
}

function scanLines(out: Emitter, ruleId: ModernCssReportedId, pattern: RegExp, detail: (hit: string) => string): void {
  for (const match of out.scanned.matchAll(pattern)) emit(out, match.index, ruleId, detail(match[1] ?? match[0]));
}

function scanCalls(out: Emitter, ruleId: ModernCssReportedId, call: RegExp, inner: RegExp, detail: (hit: string) => string): void {
  for (const region of callRegions(out.scanned, call)) {
    const hit = inner.exec(region.body);
    if (hit === null) continue;
    emit(out, region.start + hit.index, ruleId, detail(hit[1] ?? hit[0]));
  }
}

const CLASS_LITERAL = /"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g;

function classLiterals(source: string): { index: number; text: string }[] {
  const out: { index: number; text: string }[] = [];
  for (const match of source.matchAll(CLASS_LITERAL)) out.push({ index: match.index, text: match[1] ?? match[2] ?? match[3] ?? "" });
  return out;
}

const RAF = /requestAnimationFrame\s*\(/g;

function enclosingTag(source: string, index: number): string {
  const open = source.lastIndexOf("<", index);
  if (open === -1) return "";
  return /^<\s*([A-Za-z][\w.-]*)/.exec(source.slice(open, index))?.[1] ?? "";
}

const DIALOG_ATTR = /(?<![\w-])(role)\s*=\s*["'](?:alert)?dialog["']|(?<![\w-])(aria-modal)(?=[\s=])/g;

const POPOVER_ATTR = /(?<![\w-])popover(?=[\s=])/;

/** The opening tag `index` sits inside, from `<` to its `>`, past any `{…}` expression; empty outside a tag. @internal */
export function openingTag(source: string, index: number): string {
  const open = source.lastIndexOf("<", index);
  if (open === -1) return "";
  let at = open + 1;
  while (at < source.length && source[at] !== ">") {
    if (source[at] === "{") {
      const close = findClosingBracket(source, at);
      if (close === -1) return source.slice(open);
      at = close;
    }
    at++;
  }
  return at < index ? "" : source.slice(open, at + 1);
}

function isPopoverElement(source: string, index: number): boolean {
  return POPOVER_ATTR.test(openingTag(source, index));
}

function findNativeDialog(out: Emitter): void {
  for (const match of out.scanned.matchAll(DIALOG_ATTR)) {
    const tag = enclosingTag(out.scanned, match.index);
    if (tag.toLowerCase() === "dialog") continue;
    if (match[1] !== undefined && isPopoverElement(out.scanned, match.index)) continue;
    const advice =
      match[1] === undefined
        ? "with `showModal()` instead of re-declaring the role"
        : "instead of re-declaring the role: `showModal()` for a modal, `show()` for a non-modal panel";
    emit(
      out,
      match.index,
      "forge-ui-platform-native-dialog",
      `\`${match[1] ?? match[2] ?? ""}\` on a \`<${tag}>\` — open a native \`<dialog>\` ${advice}`,
    );
  }
}

const POPOVER_DECLARED = /(?<![\w-])popover(?:target(?:action)?)?\s*=|showPopover\s*\(/;

const FLOATING_SLOT = /data-slot\s*=\s*["'][^"']*(menu|tooltip|dropdown|popover)[^"']*["']/g;

function findNativePopover(out: Emitter): void {
  if (POPOVER_DECLARED.test(out.scanned)) return;
  if (!classLiterals(out.scanned).some((literal) => /(?<![\w-])absolute(?![\w-])/.test(literal.text))) return;
  scanLines(
    out,
    "forge-ui-platform-native-popover",
    FLOATING_SLOT,
    (hit) => `an absolutely-positioned \`${hit}\` with no \`popover\` attribute — declare it through the Popover API`,
  );
}

const CLICK_HANDLER = /addEventListener\(\s*["']click["']|(?<![\w-])onclick\s*=/;

// `<summary>` permits no role, so a widget that owns `aria-expanded` would lose its own.
const WIDGET_EXPANDED = /(?<![\w-])aria-haspopup(?=[\s=>])|(?<![\w-])role\s*=\s*["'](?:combobox|menuitem|treeitem|row)["']/;

function findNativeDetails(out: Emitter): void {
  if (!CLICK_HANDLER.test(out.scanned)) return;
  for (const match of out.scanned.matchAll(/(?<![\w-])aria-expanded(?=[\s=])/g)) {
    if (WIDGET_EXPANDED.test(openingTag(out.scanned, match.index))) continue;
    emit(
      out,
      match.index,
      "forge-ui-platform-native-details",
      "`aria-expanded` toggled from a click handler — express the disclosure with `<details>` and `<summary>`, unless the trigger and the panel cannot be one subtree",
    );
  }
}

function findParentState(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-parent-state",
    /(?:parentElement|parentNode|closest\([^)\n]*\))[^;\n]*classList\s*\.\s*(?:add|remove|toggle)/g,
    () => "a class set on an ancestor from a descendant's state — select the ancestor with `:has()`",
  );
}

const TABINDEX_SAVE = /setAttribute\(\s*["']tabindex["']\s*,\s*["']-1["']\s*\)|(?:prev|previous|saved|original)[\w]*\s*=\s*[^;\n]*tab[iI]ndex/g;

function findInert(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-inert",
    TABINDEX_SAVE,
    () => "`tabindex` swept and restored to hold focus inside a subtree — mark the rest of the page `inert`",
  );
}

function findThemeDetection(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-theme-detection",
    /matchMedia\(\s*[`"'][^`"']*prefers-color-scheme/g,
    () => "`matchMedia` reads the color scheme in script — resolve the per-mode value with `light-dark()`",
  );
}

function findSmoothScroll(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-smooth-scroll",
    /behavior\s*:\s*["']smooth["']|scroll(?:To|By)\(\s*[^)\n]*offsetTop\s*-/g,
    () => "a scroll animated from script — declare `scroll-behavior` and clear the header with `scroll-margin`",
  );
}

function findTicker(out: Emitter): void {
  scanCalls(
    out,
    "forge-ui-platform-ticker",
    /setInterval\s*\(/g,
    /style\s*\.\s*(transform|left|top|translate)/,
    (hit) => `\`setInterval\` mutating \`style.${hit}\` — declare the motion as keyframes gated on \`prefers-reduced-motion\``,
  );
}

function findCounters(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-counters",
    /(?:textContent|innerText)\s*=\s*[^;\n]*(?:\b(?:index|idx)\b|\bi\s*\+\s*1\b)/g,
    () => "an index written into text content — number the items with CSS counters",
  );
}

function findCountUp(out: Emitter): void {
  scanCalls(
    out,
    "forge-ui-platform-count-up",
    RAF,
    /(?:textContent|innerText)\s*=\s*[^;\n]*(?:toFixed\(|Math\.round\(|toLocaleString\()/,
    () => "a number stepped per frame — interpolate a registered `@property` and print it with a counter",
  );
}

function findAnimatedBorder(out: Emitter): void {
  scanCalls(
    out,
    "forge-ui-platform-animated-border",
    RAF,
    /setProperty\([^;\n]*deg|conic-gradient/,
    () => "a gradient angle mutated per frame — register the angle with `@property` and animate the `conic-gradient()`",
  );
}

function findMotionPath(out: Emitter): void {
  scanCalls(
    out,
    "forge-ui-platform-motion-path",
    RAF,
    /Math\.(?:sin|cos)\(/,
    () => "coordinates computed per frame along a fixed path — declare the path with `offset-path`",
  );
}

function findRevealMask(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-reveal-mask",
    /style\s*\.\s*(?:clipPath|maskImage|webkitMaskImage)\s*=|setProperty\(\s*["'](?:clip-path|mask|mask-image)["']/g,
    () => "clip or mask geometry computed in script — declare the mask in CSS and drive it with one custom property",
  );
}

// The observers forge ships load modules and mark a nav link; neither touches a class, and the
// callback body is what separates them from a reveal that a view timeline would replace outright.
const OBSERVER_CTOR = /new\s+[\w$.]*[Oo]bserver[\w$]*\s*\(/g;

function findScrollReveal(out: Emitter): void {
  if (!/IntersectionObserver/.test(out.scanned)) return;
  scanCalls(
    out,
    "forge-ui-platform-scroll-reveal",
    OBSERVER_CTOR,
    /classList\s*\.\s*(?:add|remove|toggle)\s*\(/,
    () => "a class added inside an `IntersectionObserver` callback — drive the reveal with `animation-timeline: view()`",
  );
}

function findCarousel(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-carousel",
    /scrollLeft\s*[+-]?=|\.scrollBy\(|translateX\(\s*[^)\n]*(?:index|current|slide)/g,
    () => "slides stepped from script — page the track with scroll snap and `::scroll-button()`",
  );
}

function findFieldSizing(out: Emitter): void {
  scanLines(
    out,
    "forge-ui-platform-field-sizing",
    /style\s*\.\s*height\s*=[^;\n]*scrollHeight|setProperty\(\s*["']height["'][^;\n]*scrollHeight/g,
    () => "`scrollHeight` written back as a height — let the control grow with `field-sizing: content`",
  );
}

function findAnchorPositioning(out: Emitter): void {
  if (!/getBoundingClientRect/.test(out.scanned)) return;
  scanLines(
    out,
    "forge-ui-platform-anchor-positioning",
    /style\s*\.\s*(top|left|right|bottom)\s*=|setProperty\(\s*["'](top|left|right|bottom)["']/g,
    (hit) => `a measured rectangle written to \`${hit}\` — position against the anchor with \`anchor()\``,
  );
}

function findFieldSizingAdoption(out: Emitter): void {
  if (/field-sizing/.test(out.scanned)) return;
  scanLines(
    out,
    "forge-ui-platform-field-sizing-adopt",
    /<textarea(?=[\s/>])/g,
    () => "`<textarea>` with no `field-sizing-content` — let the control grow with `field-sizing: content`",
  );
}

const CHECKABLE_BINDING = /(?<![\w$])([A-Za-z_$][\w$]*)\??\s*:\s*["'](?:checkbox|radio)["'](?:\s*\|\s*["'](?:checkbox|radio)["'])*(?!\s*\|)/g;
const BOUND_TYPE = /type\s*=\s*\{\s*([A-Za-z_$][\w$]*)\s*\}/g;

function findAccentColor(out: Emitter): void {
  if (/(?<![\w-])accent-/.test(out.scanned)) return;
  if (!/(?<![\w-])appearance-none(?![\w-])/.test(out.scanned)) return;
  scanLines(
    out,
    "forge-ui-platform-accent-color",
    /type\s*=\s*\{?\s*["'`](checkbox|radio)["'`]/g,
    (hit) => `a hand-styled \`<input type="${hit}">\` — tint the native control with \`accent-color\``,
  );
  const checkable = new Set([...out.scanned.matchAll(CHECKABLE_BINDING)].map((match) => match[1]));
  for (const match of out.scanned.matchAll(BOUND_TYPE)) {
    const name = match[1] ?? "";
    if (!checkable.has(name) || enclosingTag(out.scanned, match.index) !== "input") continue;
    emit(
      out,
      match.index,
      "forge-ui-platform-accent-color",
      `a hand-styled \`<input type={${name}}>\` — tint the native control with \`accent-color\``,
    );
  }
}

const CROSS_DOCUMENT_OPT_IN = /(?:^|;)\s*navigation\s*:\s*auto\s*(?:;|$)/;

/** Whether a stylesheet opts its documents' navigations into a view transition with `@view-transition { navigation: auto; }`. @internal */
export function declaresCrossDocumentTransition(css: string): boolean {
  return findCssBlocks(maskSourceComments(css)).some((block) => block.prelude === "@view-transition" && CROSS_DOCUMENT_OPT_IN.test(block.body));
}

// A cross-document navigation is animated by the stylesheet's opt-in alone: `startViewTransition()` is the same-document API,
// and the document unloads before its callback's navigation could be captured.
function findViewTransition(out: Emitter, context: ModernCssSourceContext): void {
  if (context.crossDocumentTransition) return;
  scanLines(
    out,
    "forge-ui-platform-view-transition",
    /location\s*\.\s*(?:href\s*=|assign\(|replace\()/g,
    () =>
      "a cross-document navigation with no `@view-transition { navigation: auto; }` in the stylesheets — opt the navigation into a view transition in CSS",
  );
}

const WIDTH_QUERY = /[`"']\s*\((?:min|max)-width\s*:/g;

function findScriptedWidthQuery(out: Emitter): void {
  if (/@container|container-type/.test(out.scanned)) return;
  scanLines(
    out,
    "forge-ui-platform-container-query",
    WIDTH_QUERY,
    () => "a width query in script sizes a component against the viewport — measure the container with `@container`",
  );
}

const LAYOUT_PARENT = /class\s*=\s*[{'"].*(?<![\w-])(?:grid|flex)(?![\w-])/;
// The wrapper has to open a subtree, as a `<span>Left</span>` closed on its line is a row sibling.
const BARE_WRAPPER = /^[ \t]*<(?:div|span)>[\s{}]*$/;
// A blanked JSX comment leaves only braces, so only an allow reason read by `emit` clears a wrapper.
const BLANKED = /^[\s{}]*$/;

function findDisplayContents(out: Emitter): void {
  const lines = out.scanned.split("\n");
  const starts: number[] = [];
  lines.reduce((start, line) => (starts.push(start), start + line.length + 1), 0);
  for (const [index, line] of lines.entries()) {
    if (!LAYOUT_PARENT.test(line)) continue;
    let next = index + 1;
    while (next < lines.length && BLANKED.test(lines[next] ?? "")) next++;
    const candidate = lines[next];
    if (candidate === undefined || !BARE_WRAPPER.test(candidate)) continue;
    emit(
      out,
      (starts[next] ?? 0) + candidate.indexOf("<"),
      "forge-ui-platform-display-contents",
      "an attribute-free wrapper inside a `display: grid` or `display: flex` parent — let its children join the parent with `display: contents`, or, if it makes them one item of the parent, wrap a heading and its intro in `<hgroup>` and give any other group a `modern-css-allow` reason",
    );
  }
}

function findSourceViolations(source: string, file: string, context: ModernCssSourceContext): ModernCssFinding[] {
  const out = emitter(source, file);
  findNativeDialog(out);
  findNativePopover(out);
  findNativeDetails(out);
  findParentState(out);
  findInert(out);
  findThemeDetection(out);
  findSmoothScroll(out);
  findTicker(out);
  findCounters(out);
  findCountUp(out);
  findAnimatedBorder(out);
  findMotionPath(out);
  findRevealMask(out);
  findScrollReveal(out);
  findCarousel(out);
  findFieldSizing(out);
  findAnchorPositioning(out);
  findFieldSizingAdoption(out);
  findAccentColor(out);
  findViewTransition(out, context);
  findScriptedWidthQuery(out);
  findDisplayContents(out);
  return out.findings;
}

function findMissingLayer(out: Emitter): void {
  if (/@layer/.test(out.scanned)) return;
  if (out.scanned.trim() === "") return;
  emit(out, 0, "forge-ui-platform-layer", "the stylesheet declares no `@layer` — order the cascade in named layers");
}

function findViewportMediaQueries(out: Emitter): void {
  if (/@container|container-type/.test(out.scanned)) return;
  const first = /@media[^{]*\((?:min|max)-width/.exec(out.scanned);
  if (first === null) return;
  emit(
    out,
    first.index,
    "forge-ui-platform-container-query",
    "a viewport `@media` query sizes a component against the page — measure the container with `@container`",
  );
}

const GRID_TRACKS = /(?<![\w-])grid-template-(?:columns|rows)\s*:\s*([^;}]+)/;

function findRestatedTracks(out: Emitter): void {
  const blocks = findCssBlocks(out.scanned).flatMap((block) => {
    const tracks = GRID_TRACKS.exec(block.body);
    return tracks === null ? [] : [{ prelude: block.prelude, value: (tracks[1] ?? "").trim(), index: block.start + tracks.index }];
  });

  for (const block of blocks) {
    if (block.value.includes("subgrid")) continue;
    const parent = blocks.find((other) => other !== block && other.value === block.value && block.prelude.startsWith(`${other.prelude} `));
    if (parent === undefined) continue;
    emit(
      out,
      block.index,
      "forge-ui-platform-subgrid",
      `\`${block.value}\` restates the tracks \`${parent.prelude}\` declares — inherit them with \`subgrid\``,
    );
  }
}

const LIST_THRESHOLD = 4;

function findLongSelectorLists(out: Emitter): void {
  for (const block of findCssBlocks(out.scanned)) {
    if (block.prelude.startsWith("@") || /:is\(|:where\(/.test(block.prelude)) continue;
    const selectors = block.prelude.split(",").filter((part) => part.trim() !== "");
    if (selectors.length < LIST_THRESHOLD) continue;
    emit(
      out,
      out.scanned.indexOf(block.prelude.split(",")[0]?.trim() ?? "", 0),
      "forge-ui-platform-selector-list",
      `${selectors.length} selectors in one list — group them with \`:is()\` or \`:where()\``,
    );
  }
}

const FAMILY_THRESHOLD = 5;

const CLASS_FAMILY = /^\.([a-z0-9]+-[a-z0-9]+)-[a-z0-9-]+/;

function findScopeFamilies(out: Emitter): void {
  if (/@scope/.test(out.scanned)) return;
  const families = new Map<string, number>();
  const first = new Map<string, number>();

  for (const block of findCssBlocks(out.scanned)) {
    const family = CLASS_FAMILY.exec(block.prelude)?.[1];
    if (family === undefined) continue;
    families.set(family, (families.get(family) ?? 0) + 1);
    if (!first.has(family)) first.set(family, block.start);
  }

  for (const [family, count] of families) {
    if (count < FAMILY_THRESHOLD) continue;
    emit(out, first.get(family) ?? 0, "forge-ui-platform-scope", `${count} selectors prefixed \`.${family}-\` — bound the family with \`@scope\``);
  }
}

const HEIGHT_TRANSITION = /transition[^;}]*(?:height|all)/;

const FIXED_MAX_HEIGHT = /(?<![\w-])max-height\s*:\s*(\d+(?:\.\d+)?(?:px|rem))/;

function findFixedHeightTransitions(out: Emitter): void {
  if (/interpolate-size/.test(out.scanned)) return;
  for (const block of findCssBlocks(out.scanned)) {
    if (!HEIGHT_TRANSITION.test(block.body)) continue;
    const capped = FIXED_MAX_HEIGHT.exec(block.body);
    if (capped === null) continue;
    emit(
      out,
      block.start + capped.index,
      "forge-ui-platform-interpolate-size",
      `\`max-height: ${capped[1]}\` stands in for an \`auto\` height transition — allow the keyword with \`interpolate-size\``,
    );
  }
}

const OPEN_STATE = /:popover-open(?![\w-])|\[\s*open\s*(?:[~|^$*]?=[^\]]*)?\]/i;

const SCOPED_STATE = /:(?:not|has)\(/g;

const GEOMETRY =
  /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|inset(?:-.+)?|top|right|bottom|left|(?:margin|padding)(?:-.+)?|position|grid(?:-.+)?|translate|transform|scale|rotate)$/;

function openStateOf(prelude: string): ":popover-open" | "[open]" | undefined {
  let remainder = "";
  let cursor = 0;
  for (const match of prelude.matchAll(SCOPED_STATE)) {
    if (match.index < cursor) continue;
    const open = match.index + match[0].length - 1;
    const close = findClosingBracket(prelude, open);
    remainder += prelude.slice(cursor, open);
    cursor = close === -1 ? prelude.length : close + 1;
  }
  remainder += prelude.slice(cursor);
  const state = OPEN_STATE.exec(remainder);
  if (state === null) return undefined;
  return state[0].startsWith(":") ? ":popover-open" : "[open]";
}

function transitionedProperties(scanned: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of scanned.matchAll(/(?:^|[;{])\s*transition(?:-property)?\s*:([^;}]*)/g)) {
    for (const token of (match[1] ?? "").matchAll(/(?<![\w-])[a-z][a-z-]*/g)) tokens.add(token[0]);
  }
  return tokens;
}

function findOpenStateGeometry(out: Emitter): void {
  const transitioned = transitionedProperties(out.scanned);
  const covered = (property: string): boolean =>
    transitioned.has("all") || transitioned.has(property) || [...transitioned].some((token) => property.startsWith(`${token}-`));

  for (const block of findCssBlocks(out.scanned)) {
    const chain = [...block.ancestors, block.prelude];
    if (chain.some((entry) => entry.startsWith("@starting-style"))) continue;
    const state = chain
      .filter((entry) => !entry.startsWith("@"))
      .map(openStateOf)
      .find((found) => found !== undefined);
    if (state === undefined) continue;

    for (const match of block.body.matchAll(/(?:^|;)\s*([a-z][a-z-]*)\s*:/g)) {
      const property = match[1] ?? "";
      if (!GEOMETRY.test(property) || covered(property)) continue;
      emit(
        out,
        block.start + match.index + match[0].indexOf(property),
        "forge-ui-platform-exit-geometry",
        `\`${property}\` keyed on \`${state}\` collapses mid-exit, because the element stays painted through its exit fade after \`${state}\` stops matching — declare it on the base selector and key only \`opacity\`, \`overlay\` and \`display\` on the open state`,
      );
    }
  }
}

const DERIVED_SUFFIX = /^(--[a-z0-9-]+)-(hover|active|light|dark|muted|subtle|soft|strong|emphasis|hint)$/;

const COLOR_VALUE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/;

// A `color-mix()` with an alpha composites against whatever sits behind it, and ring, border and
// outline tokens carry a WCAG 1.4.11 3:1 floor of their own (`reference/09-interaction.md`).
const CONTRAST_BEARING = /(?:^|-)(?:ring|border|outline)(?:-|$)/;

function findManualTintPairs(out: Emitter): void {
  const declared = new Map<string, { index: number; value: string }>();
  for (const match of out.scanned.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+)/g)) {
    const name = match[1] ?? "";
    if (!declared.has(name)) declared.set(name, { index: match.index, value: (match[2] ?? "").trim() });
  }

  for (const [name, declaration] of declared) {
    const derived = DERIVED_SUFFIX.exec(name);
    if (derived === null) continue;
    const base = derived[1] ?? "";
    if (CONTRAST_BEARING.test(base.slice(2)) || CONTRAST_BEARING.test(name.slice(2))) continue;
    const source = declared.get(base);
    if (source === undefined) continue;
    if (!COLOR_VALUE.test(declaration.value) || !COLOR_VALUE.test(source.value)) continue;
    emit(out, declaration.index, "forge-ui-platform-color-mix", `\`${name}\` restates \`${base}\` as a literal — derive it with \`color-mix()\``);
  }
}

function findStyleViolations(source: string, file: string): ModernCssFinding[] {
  const out = emitter(source, file);
  findMissingLayer(out);
  findViewportMediaQueries(out);
  findRestatedTracks(out);
  findLongSelectorLists(out);
  findScopeFamilies(out);
  findFixedHeightTransitions(out);
  findManualTintPairs(out);
  findOpenStateGeometry(out);
  return out.findings;
}

function findPreprocessorNesting(file: string): ModernCssFinding[] {
  const extension = /\.(scss|sass)$/.exec(file)?.[1];
  if (extension === undefined) return [];
  return [
    {
      file,
      line: 1,
      ruleId: "forge-ui-platform-nesting",
      detail: `\`.${extension}\` compiles a nesting the browser now parses — author plain CSS with native nesting`,
    },
  ];
}

/** Every Tier B and Tier C rule over one file, in line order, then by rule id. `context` carries what the rest of the scanned tree declares. @public */
export function findModernCssSourceViolations(
  source: string,
  file: string,
  context: ModernCssSourceContext = { crossDocumentTransition: false },
): ModernCssFinding[] {
  const found = /\.(?:scss|sass)$/.test(file)
    ? findPreprocessorNesting(file)
    : file.endsWith(".css")
      ? findStyleViolations(source, file)
      : findSourceViolations(source, file, context);
  return found.sort((a, b) => a.line - b.line || a.ruleId.localeCompare(b.ruleId));
}
