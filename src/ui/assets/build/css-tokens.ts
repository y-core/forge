const MAX_RESOLVE_HOPS = 20;

interface CssRule {
  readonly prelude: string;
  readonly body: string;
}

// One brace depth at a time: a rule's body is handed back raw, and the declarations at this depth
// are returned with every nested rule, prelude and all, cut out.
function readRules(cssText: string): { rules: CssRule[]; declarations: string } {
  const rules: CssRule[] = [];
  let declarations = "";
  let depth = 0;
  let segmentStart = 0;
  let bodyStart = 0;
  let prelude = "";
  for (let i = 0; i < cssText.length; i++) {
    const char = cssText[i];
    if (char === "{") {
      if (depth === 0) {
        const segment = cssText.slice(segmentStart, i);
        const boundary = segment.lastIndexOf(";") + 1;
        declarations += segment.slice(0, boundary);
        prelude = segment.slice(boundary).trim();
        bodyStart = i + 1;
      }
      depth++;
    } else if (char === "}" && depth > 0) {
      depth--;
      if (depth === 0) {
        rules.push({ prelude, body: cssText.slice(bodyStart, i) });
        declarations += ";";
        segmentStart = i + 1;
      }
    }
  }
  return { rules, declarations: declarations + cssText.slice(segmentStart) };
}

function splitSelectorList(prelude: string): string[] {
  const selectors: string[] = [];
  let parens = 0;
  let from = 0;
  for (let i = 0; i < prelude.length; i++) {
    const char = prelude[i];
    if (char === "(" || char === "[") parens++;
    else if (char === ")" || char === "]") parens--;
    else if (char === "," && parens === 0) {
      selectors.push(prelude.slice(from, i));
      from = i + 1;
    }
  }
  selectors.push(prelude.slice(from));
  return selectors.map((selector) => selector.trim().replace(/\s+/g, " "));
}

// A theme's tokens are the unconditional ones its selector sets on its own: a block under `@media`
// applies only sometimes, and a compound or descendant selector styles something else.
function extractSelectorBlocks(cssText: string, selector: string): string[] {
  const [wanted = ""] = splitSelectorList(selector);
  const blocks: string[] = [];
  for (const rule of readRules(cssText.replace(/\/\*[\s\S]*?\*\//g, "")).rules) {
    if (/^@layer\b/i.test(rule.prelude)) blocks.push(...extractSelectorBlocks(rule.body, wanted));
    else if (!rule.prelude.startsWith("@") && splitSelectorList(rule.prelude).includes(wanted)) blocks.push(readRules(rule.body).declarations);
  }
  return blocks;
}

function parseDeclarations(block: string, into: Map<string, string>): void {
  // Minifiers omit the final declaration's `;`, so `$` must also terminate a declaration.
  const declRegex = /(?<![\w-])(--[a-zA-Z0-9-]+|color-scheme)\s*:\s*([^;}{]+?)\s*(?:;|$)/g;
  let match = declRegex.exec(block);
  while (match !== null) {
    if (match[1] && match[2] !== undefined) {
      into.set(match[1], match[2].trim());
    }
    match = declRegex.exec(block);
  }
}

/** Extracts a per-theme CSS custom-property map from compiled CSS text. @public */
export function readThemeTokens(cssText: string, selectors: Record<string, string>): Record<string, Map<string, string>> {
  const base = new Map<string, string>();
  for (const block of extractSelectorBlocks(cssText, ":root")) {
    parseDeclarations(block, base);
  }

  const result: Record<string, Map<string, string>> = {};
  for (const [theme, selector] of Object.entries(selectors)) {
    const map = new Map(base);
    if (selector !== ":root") {
      for (const block of extractSelectorBlocks(cssText, selector)) {
        parseDeclarations(block, map);
      }
    }
    result[theme] = map;
  }
  return result;
}

function stripVar(value: string): { token: string; fallback: string | null } | null {
  const match = value.match(/^var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([\s\S]+))?\)$/);
  if (!match?.[1]) return null;
  return { token: match[1], fallback: match[2] !== undefined ? match[2].trim() : null };
}

/** Resolves a CSS custom-property through `var()` chains to its terminal literal. @public */
export function resolveToken(token: string, map: Map<string, string>): string | null {
  let current: string | undefined = map.get(token);
  if (current === undefined) return null;

  for (let hops = 0; hops < MAX_RESOLVE_HOPS; hops++) {
    const trimmed = current.trim();
    const parsed = stripVar(trimmed);
    if (!parsed) return trimmed;

    const next = map.get(parsed.token);
    if (next === undefined) {
      if (parsed.fallback !== null) return parsed.fallback;
      return null;
    }
    current = next;
  }
  return null;
}
