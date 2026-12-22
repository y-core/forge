import { classLiteralVisitor } from "../ast.ts";
import { COLOR_ROOTS, COLOR_TOKENS } from "../data/design-scale.ts";
import { defineLintRule } from "../report.ts";

const ROOTS = new Set(COLOR_ROOTS);

const TOKENS = new Set(COLOR_TOKENS);

// The palette is declared in its `--color-` form only, so no palette entry resolves bare.
const PALETTE_TOKEN = /^(?:black|white)$|-\d+$/;

const BARE_TOKENS = new Set(COLOR_TOKENS.filter((token) => !PALETTE_TOKEN.test(token)));

// A bare `shadow-(--x)` sets `--tw-shadow`, not a color: a shadow family is a color position only
// in its explicit `shadow-(color:--x)` form, which `CUSTOM_PROPERTY` does not match.
const SHADOW_ROOTS = new Set(["shadow", "inset-shadow", "drop-shadow", "text-shadow"]);

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/g;

const NAMED_COLORS = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
    " ",
  ),
);

const ARBITRARY_NAME = /(?<![\w-])(?:[a-z][a-z0-9-]*:)*(-?[a-z][a-z0-9-]*)-\[(color:)?([a-z]+)\]/g;

// `tone.ts` declares these with `[--tone:…]` utilities, which never reach the compiled `@theme` and
// so never appear in the generated scale; the linter runs per file, so the declaration is unreachable.
const DECLARED_PROPERTIES = new Set(["--tone", "--tone-fg", "--tone-text", "--tone-soft", "--tone-soft-fg", "--tone-soft-border"]);

// Both spellings Tailwind accepts for a custom property: `bg-[--x]` and the newer `bg-(--x)`.
const CUSTOM_PROPERTY = /(?<![\w-])(?:[a-z][a-z0-9-]*:)*(-?[a-z][a-z0-9-]*)-[[(](--[a-z0-9-]+)[\])]/g;

/** A raw color literal in a class string, or a color utility resolving a property the theme does not declare. */
export const colorTokenOnly = defineLintRule("forge-ui-color-token-only", {
  meta: {
    type: "problem",
    docs: { description: "A color is resolved through a semantic token, so the theme — and every mode it has — decides what is painted." },
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const literals = new Set<string>();
      for (const match of found.text.matchAll(COLOR_LITERAL)) literals.add(match[0]);
      for (const [, root = "", hinted, name = ""] of found.text.matchAll(ARBITRARY_NAME)) {
        if (NAMED_COLORS.has(name) && (hinted !== undefined || ROOTS.has(root.replace(/^-/, "")))) literals.add(name);
      }
      for (const literal of literals) {
        report(`raw color literal \`${literal}\` in a class string — resolve the color through a semantic token`, found.loc);
      }

      const undeclared = new Set<string>();
      for (const match of found.text.matchAll(CUSTOM_PROPERTY)) {
        const root = (match[1] ?? "").replace(/^-/, "");
        const property = match[2] ?? "";
        if (!ROOTS.has(root) || SHADOW_ROOTS.has(root) || DECLARED_PROPERTIES.has(property)) continue;
        const declared = property.startsWith("--color-") ? TOKENS.has(property.slice("--color-".length)) : BARE_TOKENS.has(property.slice(2));
        if (declared) continue;
        undeclared.add(`${root}|${property}`);
      }
      for (const hit of undeclared) {
        const [root = "", property = ""] = hit.split("|");
        report(`\`${root}-(${property})\` names a property the theme declares no color token for`, found.loc);
      }
    });
  },
});
