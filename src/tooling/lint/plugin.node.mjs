// Generated from src/tooling/lint/mod.ts by `bun run gen:bundles` — do not edit.

// src/tooling/lint/modern-css-rules.ts
var MODERN_CSS_RULES = {
  "forge-ui-platform-aspect-ratio": {
    tier: "A",
    severity: "fail",
    replacement: "aspect-ratio",
    verify: "the percentage resolves against the inline size, so a ratio taken from a block-size padding is not the same box"
  },
  "forge-ui-platform-centering": {
    tier: "A",
    severity: "fail",
    replacement: "place-items: center",
    verify: "the replacement moves the rule onto the container, so a child positioned against a different containing block changes box"
  },
  "forge-ui-platform-image-set": {
    tier: "A",
    severity: "fail",
    replacement: "image-set()",
    verify: "a density query may also be switching art direction, which image-set() does not express"
  },
  "forge-ui-platform-isolation": {
    tier: "A",
    severity: "fail",
    replacement: "isolation: isolate",
    verify: "the negative layer may be deliberately painting behind an ancestor's background rather than behind a sibling"
  },
  "forge-ui-platform-light-dark": {
    tier: "A",
    severity: "fail",
    replacement: "light-dark()",
    verify: "light-dark() reads color-scheme, so the element must sit under a declared scheme rather than the media query's"
  },
  "forge-ui-platform-line-clamp": {
    tier: "A",
    severity: "fail",
    replacement: "line-clamp",
    verify: "the prefixed form needs display: -webkit-box, which the standard property does not, so the box type changes with it"
  },
  "forge-ui-platform-logical-spacing": {
    tier: "A",
    severity: "fail",
    replacement: "the logical property or utility on the same axis",
    verify: "a rule that is physical on purpose \u2014 anchored placement, a mirrored glyph \u2014 states so rather than being rewritten"
  },
  "forge-ui-platform-scrollbar": {
    tier: "A",
    severity: "fail",
    replacement: "scrollbar-color and scrollbar-width",
    verify: "the standard properties style the scrollbar but cannot size or shape its parts the way the pseudo-elements did"
  },
  "forge-ui-platform-native-dialog": {
    tier: "B",
    severity: "warn",
    replacement: "<dialog> opened with showModal(), or show() when non-modal",
    verify: "showModal() puts the element in the top layer and makes the rest of the page inert, which a positioned div was not doing"
  },
  "forge-ui-platform-native-popover": {
    tier: "B",
    severity: "warn",
    replacement: "the Popover API",
    verify: "a popover light-dismisses on outside click and Escape, so a panel that must survive either one is not one"
  },
  "forge-ui-platform-native-details": {
    tier: "B",
    severity: "warn",
    replacement: "<details> and <summary>",
    verify: "a closed <details> hides its content from find-in-page only until the browser expands it, which changes what a scripted panel guaranteed"
  },
  "forge-ui-platform-entry-motion": {
    tier: "B",
    severity: "warn",
    replacement: "@starting-style with transition-behavior: allow-discrete",
    verify: "the starting style applies on the first style change after insertion, so an element already in the DOM never enters"
  },
  "forge-ui-platform-exit-geometry": {
    tier: "B",
    severity: "warn",
    replacement: "geometry on the base selector, with only opacity, overlay and display keyed on the open state",
    verify: "a declaration moved to the base selector applies while closed too, so a closed state that must differ \u2014 a drawer docked off-screen \u2014 keys that difference on :not([open])"
  },
  "forge-ui-platform-parent-state": {
    tier: "B",
    severity: "warn",
    replacement: ":has()",
    verify: ":has() re-evaluates on every state change, so a class the script only set once becomes live"
  },
  "forge-ui-platform-inert": {
    tier: "B",
    severity: "warn",
    replacement: "the inert attribute",
    verify: "inert removes the subtree from the accessibility tree as well as from the tab order, which a tabindex sweep did not"
  },
  "forge-ui-platform-theme-detection": {
    tier: "B",
    severity: "warn",
    replacement: "light-dark()",
    verify: "light-dark() follows color-scheme, so a theme the app drives from a class rather than the media query needs the script"
  },
  "forge-ui-platform-smooth-scroll": {
    tier: "B",
    severity: "warn",
    replacement: "scroll-behavior with scroll-margin",
    verify: "scroll-behavior is honored for user-initiated scrolls too, which a per-call option was not"
  },
  "forge-ui-platform-ticker": {
    tier: "B",
    severity: "warn",
    replacement: "keyframes gated on prefers-reduced-motion",
    verify: "keyframes run off the main thread and cannot read a value the interval was recomputing each tick"
  },
  "forge-ui-platform-counters": {
    tier: "B",
    severity: "warn",
    replacement: "CSS counters",
    verify: "generated content is not in the DOM, so a number that has to be copied or read by a script stays in text"
  },
  "forge-ui-platform-count-up": {
    tier: "B",
    severity: "warn",
    replacement: "@property with counters",
    verify: "a registered custom property interpolates as a number but renders through content, which no assistive technology announces mid-animation"
  },
  "forge-ui-platform-animated-border": {
    tier: "B",
    severity: "warn",
    replacement: "@property with conic-gradient()",
    verify: "registering the angle makes it animatable, and the gradient then repaints without a frame callback"
  },
  "forge-ui-platform-motion-path": {
    tier: "B",
    severity: "warn",
    replacement: "offset-path",
    verify: "offset-path also rotates the element along the path unless offset-rotate says otherwise"
  },
  "forge-ui-platform-reveal-mask": {
    tier: "B",
    severity: "warn",
    replacement: "a CSS mask driven by one custom property",
    verify: "a mask composites the whole element, so a child that was outside the scripted clip is now masked too"
  },
  "forge-ui-platform-scroll-reveal": {
    tier: "B",
    severity: "warn",
    replacement: "animation-timeline: view()",
    verify: "a view timeline re-runs as the element scrolls back out, where a one-shot observer did not"
  },
  "forge-ui-platform-carousel": {
    tier: "B",
    severity: "warn",
    replacement: "scroll snap with ::scroll-button()",
    verify: "scroll snap steps by snap position rather than by index, so a track with uneven slides pages differently"
  },
  "forge-ui-platform-field-sizing": {
    tier: "B",
    severity: "warn",
    replacement: "field-sizing: content",
    verify: "the control now grows without bound unless a max-block-size caps it, which the scripted height implicitly did"
  },
  "forge-ui-platform-anchor-positioning": {
    tier: "B",
    severity: "warn",
    replacement: "anchor()",
    verify: "anchor() needs the anchor and the positioned element in the same anchor scope, which a measured rectangle did not require"
  },
  "forge-ui-platform-layer": {
    tier: "C",
    severity: "warn",
    replacement: "@layer",
    verify: "an unlayered rule beats every layered one, so moving only part of a stylesheet into a layer inverts the order it had"
  },
  "forge-ui-platform-nesting": {
    tier: "C",
    severity: "warn",
    replacement: "native CSS nesting",
    verify: "native nesting resolves a bare element selector differently from the preprocessor, which needed no & before a type"
  },
  "forge-ui-platform-container-query": {
    tier: "C",
    severity: "warn",
    replacement: "@container",
    verify: "a container query needs an ancestor declaring container-type, which establishes containment and can change that ancestor's own sizing"
  },
  "forge-ui-platform-subgrid": {
    tier: "C",
    severity: "warn",
    replacement: "subgrid",
    verify: "subgrid inherits the parent's tracks, so a child that was sized independently now stretches to the parent's"
  },
  "forge-ui-platform-selector-list": {
    tier: "C",
    severity: "warn",
    replacement: ":is() or :where()",
    verify: ":is() takes the specificity of its most specific argument and :where() takes none, so neither matches the list's own specificity"
  },
  "forge-ui-platform-accent-color": {
    tier: "C",
    severity: "warn",
    replacement: "accent-color",
    verify: "accent-color tints the native control and cannot change its shape, so a design that redrew the box is not expressible"
  },
  "forge-ui-platform-view-transition": {
    tier: "C",
    severity: "warn",
    replacement: "@view-transition { navigation: auto; }",
    verify: "the opt-in animates only a same-origin navigation whose outgoing and incoming documents both carry it"
  },
  "forge-ui-platform-text-balance": {
    tier: "C",
    severity: "warn",
    replacement: "text-wrap: balance",
    verify: "balancing is capped at a few lines, so it silently does nothing on a heading that wraps past the limit"
  },
  "forge-ui-platform-text-pretty": {
    tier: "C",
    severity: "warn",
    replacement: "text-wrap: pretty",
    verify: "pretty wrapping changes line breaks, so a block whose height was measured for a fixed box may now take another line"
  },
  "forge-ui-platform-field-sizing-adopt": {
    tier: "C",
    severity: "warn",
    replacement: "field-sizing: content",
    verify: "the control grows without bound unless a max-block-size caps it, and the rows attribute stops being the height"
  },
  "forge-ui-platform-interpolate-size": {
    tier: "C",
    severity: "warn",
    replacement: "interpolate-size: allow-keywords",
    verify: "the keyword is allowed from the declaring element down, so a transition on an ancestor's descendant needs it declared above both"
  },
  "forge-ui-platform-scope": {
    tier: "C",
    severity: "warn",
    replacement: "@scope",
    verify: "a scoped rule stops at the scope's lower boundary, so a descendant the prefix used to reach through a slot is no longer matched"
  },
  "forge-ui-platform-display-contents": {
    tier: "C",
    severity: "warn",
    replacement: "display: contents",
    verify: "the box disappears with its background, border and any transform, and until recently took its accessibility role with it"
  },
  "forge-ui-platform-color-mix": {
    tier: "C",
    severity: "warn",
    replacement: "color-mix()",
    verify: "a mix with transparent composites against whatever is behind it, so a derived token carrying a contrast floor is not one"
  }
};
var MODERN_CSS_CITED_RULES = {
  "forge-ui-interaction-focus-visible": {
    tier: "C",
    severity: "warn",
    replacement: ":focus-visible",
    verify: "a control reachable only by pointer never matches :focus-visible, so it would lose its indicator entirely"
  }
};
var REPORTED = { ...MODERN_CSS_RULES, ...MODERN_CSS_CITED_RULES };
function getModernCssRule(id) {
  return REPORTED[id];
}

// src/tooling/lint/report.ts
function defineLintRule(id, spec) {
  return {
    id,
    ...spec.meta === void 0 ? {} : { meta: spec.meta },
    create(context) {
      const report = (detail, at) => {
        const message = `[${id}] ${detail}`;
        context.report("node" in at ? { message, node: at.node } : { message, loc: at });
      };
      return spec.create(context, report);
    }
  };
}

// src/tooling/lint/rules/a11y-aria-beside-data.ts
var PRESENCE_STATES = ["pressed", "checked", "selected", "disabled", "invalid", "busy"];
var PRESENCE_ATTRS = new Set(PRESENCE_STATES.map((state) => `data-${state}`));
var a11yAriaBesideData = defineLintRule("forge-ui-a11y-aria-beside-data", {
  meta: {
    type: "problem",
    docs: { description: "A state hook is emitted through `createStateAttrs`, so its `aria-*` counterpart is never written alone." }
  },
  create(_context, report) {
    return {
      JSXAttribute(node) {
        const name = node.name?.name ?? "";
        if (!PRESENCE_ATTRS.has(name)) return;
        report(
          `hand-written \`${name}\` \u2014 emit it through \`createStateAttrs\`, beside its \`aria-${name.slice("data-".length)}\` counterpart`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/ast.ts
var CLASS_ATTRIBUTES = /* @__PURE__ */ new Set(["class", "className"]);
var CLASS_CALLEES = /* @__PURE__ */ new Set(["cn", "cva"]);
var CLASS_CONSTANT_NAME = /_CLASS(?:ES)?$/;
var NOT_A_CLASS_LIST = /* @__PURE__ */ new Set(["DARK_CLASS"]);
var STRING_VALUED = /* @__PURE__ */ new Set(["Literal", "TemplateLiteral", "BinaryExpression"]);
function keyName(key) {
  if (key === void 0) return "";
  return key.name ?? (typeof key.value === "string" ? key.value : "");
}
function isClassPosition(node) {
  if (node.type === "JSXAttribute") return CLASS_ATTRIBUTES.has(node.name?.name ?? "");
  if (node.type === "Property") return CLASS_ATTRIBUTES.has(keyName(node.key));
  if (node.type === "VariableDeclarator") return isClassConstant(node);
  if (node.type !== "CallExpression") return false;
  const callee = node.callee;
  return callee?.type === "Identifier" && CLASS_CALLEES.has(callee.name);
}
function enclosingClassPosition(node) {
  let found;
  for (let current = node.parent ?? void 0; current !== void 0; current = current.parent ?? void 0) {
    if (isClassPosition(current)) found = current;
  }
  return found;
}
function childrenOf(node) {
  const out = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent" || value === null || typeof value !== "object") continue;
    for (const candidate of Array.isArray(value) ? value : [value]) {
      if (typeof candidate?.type === "string") out.push(candidate);
    }
  }
  return out;
}
function statedText(node, bindingOf, out = [], seen = /* @__PURE__ */ new Set()) {
  if (node.type === "Literal") {
    const value = node.value;
    if (typeof value === "string") out.push(value);
    return out;
  }
  if (node.type === "TemplateLiteral") {
    const template = node;
    for (const quasi of template.quasis) out.push(quasi.value.cooked ?? quasi.value.raw);
    for (const expression of template.expressions ?? []) statedText(expression, bindingOf, out, seen);
    return out;
  }
  if (node.type === "Identifier") {
    const init = bindingOf(node);
    if (init !== void 0 && !seen.has(init)) {
      seen.add(init);
      statedText(init, bindingOf, out, seen);
      return out;
    }
  }
  for (const child of childrenOf(node)) statedText(child, bindingOf, out, seen);
  return out;
}
function isModuleScope(declarator) {
  const declaration = declarator.parent ?? void 0;
  if (declaration?.type !== "VariableDeclaration") return false;
  const holder = declaration.parent ?? void 0;
  return holder?.type === "Program" || holder?.type === "ExportNamedDeclaration" && holder.parent?.type === "Program";
}
function isClassConstant(node) {
  if (node.type !== "VariableDeclarator") return false;
  const declarator = node;
  if (declarator.id?.type !== "Identifier") return false;
  const name = declarator.id.name;
  if (!CLASS_CONSTANT_NAME.test(name) || NOT_A_CLASS_LIST.has(name)) return false;
  const init = declarator.init;
  if (init == null || !STRING_VALUED.has(init.type)) return false;
  if (init.type === "Literal" && typeof init.value !== "string") return false;
  return isModuleScope(node);
}
function literalVisitor(onPart) {
  const moduleConstants = /* @__PURE__ */ new Map();
  const judgedWhereWritten = /* @__PURE__ */ new Set();
  const bindingOf = (identifier) => {
    const parent = identifier.parent ?? void 0;
    if (parent?.type === "CallExpression" && parent.callee === identifier) return void 0;
    const member = parent;
    if (parent?.type === "MemberExpression" && member?.computed !== true && member?.property === identifier) return void 0;
    if (parent?.type === "Property" && parent.key === identifier) return void 0;
    const name = identifier.name;
    if (judgedWhereWritten.has(name)) return void 0;
    const init = moduleConstants.get(name);
    if (init === void 0 || isClassPosition(init)) return void 0;
    return init;
  };
  return {
    VariableDeclarator(node) {
      const declarator = node;
      const name = declarator.id?.type === "Identifier" ? declarator.id.name : void 0;
      if (name === void 0 || declarator.init == null || !isModuleScope(node)) return;
      moduleConstants.set(name, declarator.init);
      if (isClassConstant(node)) judgedWhereWritten.add(name);
    },
    Identifier(node) {
      const init = bindingOf(node);
      if (init === void 0) return;
      const position = enclosingClassPosition(node);
      if (position === void 0) return;
      for (const text of statedText(init, bindingOf)) onPart(position, { node, text, loc: node.loc });
    },
    Literal(node) {
      const value = node.value;
      if (typeof value !== "string") return;
      if (node.parent?.type === "Property" && node.parent.key === node) return;
      const position = enclosingClassPosition(node);
      if (position === void 0) return;
      onPart(position, { node, text: value, loc: node.loc });
    },
    TemplateLiteral(node) {
      const position = enclosingClassPosition(node);
      if (position === void 0) return;
      for (const quasi of node.quasis) {
        onPart(position, { node: quasi, text: quasi.value.cooked ?? quasi.value.raw, loc: quasi.loc });
      }
    }
  };
}
function classLiteralVisitor(onLiteral) {
  return literalVisitor((_position, part) => {
    onLiteral(part);
  });
}
function classExpressionVisitor(onExpression) {
  const buffered = /* @__PURE__ */ new Map();
  const flush = (node) => {
    const parts = buffered.get(node);
    if (parts === void 0) return;
    buffered.delete(node);
    const first = parts[0];
    if (first === void 0) return;
    onExpression({ node, text: parts.map((part) => part.text).join(" "), loc: first.loc });
  };
  const visitor = literalVisitor((position, part) => {
    const parts = buffered.get(position);
    if (parts === void 0) buffered.set(position, [part]);
    else parts.push(part);
  });
  return { ...visitor, "JSXAttribute:exit": flush, "CallExpression:exit": flush, "Property:exit": flush, "VariableDeclarator:exit": flush };
}

// src/tooling/lint/rules/a11y-heading-size-by-class.ts
var HEADING_TAG = /^h[1-6]$/;
var TEXT_SIZE = /(?<![\w-])text-(?:xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/;
function headingTag(position) {
  if (position.type !== "JSXAttribute") return void 0;
  const element = position.parent ?? void 0;
  if (element?.type !== "JSXOpeningElement") return void 0;
  const name = element.name;
  return name.type === "JSXIdentifier" && HEADING_TAG.test(name.name) ? name.name : void 0;
}
var a11yHeadingSizeByClass = defineLintRule("forge-ui-a11y-heading-size-by-class", {
  meta: {
    type: "problem",
    docs: {
      description: "A heading's size comes from a `text-*` class, so its level can follow the section's position rather than the size wanted."
    }
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const tag = headingTag(found.node);
      if (tag === void 0 || TEXT_SIZE.test(found.text)) return;
      report(
        `\`<${tag}>\` names no \`text-*\` size, so it inherits one \u2014 set the size with a \`text-*\` class and the level from the section's position`,
        found.loc
      );
    });
  }
});

// src/tooling/lint/jsx.ts
function tagName(node) {
  if (node === void 0) return "element";
  const name = node;
  if (typeof name.name === "string") return name.name;
  if (name.object !== void 0) return `${tagName(name.object)}.${tagName(name.property)}`;
  if (name.namespace !== void 0) return `${tagName(name.namespace)}:${tagName(name.name)}`;
  return "element";
}
var openingTag = (node) => tagName(node.name);
var attributesOf = (node) => node.attributes ?? [];
function attributeNamed(node, name) {
  for (const attribute of attributesOf(node)) {
    if (attribute.type === "JSXAttribute" && attribute.name?.name === name) return attribute;
  }
  return void 0;
}
function statedString(value) {
  if (value == null) return void 0;
  const inner = value.type === "JSXExpressionContainer" ? value.expression ?? void 0 : value;
  if (inner?.type === "TemplateLiteral") {
    const { quasis, expressions } = inner;
    return (expressions?.length ?? 0) === 0 && quasis.length === 1 ? quasis[0]?.value.cooked ?? quasis[0]?.value.raw : void 0;
  }
  if (inner === void 0 || inner.type !== "Literal") return void 0;
  const stated = inner.value;
  return typeof stated === "string" ? stated : void 0;
}
function spreadName(node) {
  const argument = node.argument;
  return argument?.type === "Identifier" ? argument.name : void 0;
}
function enclosingElement(node) {
  return node.parent?.type === "JSXElement" ? node.parent : void 0;
}
function containsTag(node, matches) {
  const own = node.openingElement;
  return childrenOf(node).some((child) => child !== own && reachesTag(child, matches));
}
function reachesTag(node, matches) {
  if (node.type === "JSXOpeningElement" && matches(openingTag(node))) return true;
  return childrenOf(node).some((child) => reachesTag(child, matches));
}

// src/tooling/lint/rules/a11y-label-association.ts
var LABEL_CONTROLS = /* @__PURE__ */ new Set([
  "input",
  "select",
  "textarea",
  "button",
  "meter",
  "progress",
  "Input",
  "Select",
  "Textarea",
  "Switch",
  "Slider",
  "NumberField",
  "Toggle",
  "FileInput",
  "OtpInput"
]);
var isControl = (tag) => LABEL_CONTROLS.has(tag.slice(tag.lastIndexOf(".") + 1));
var a11yLabelAssociation = defineLintRule("forge-ui-a11y-label-association", {
  meta: { type: "problem", docs: { description: "A label names a control, by `for` or by wrapping it; otherwise it labels nothing." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        if (openingTag(node) !== "label") return;
        if (attributeNamed(node, "for") !== void 0 || attributeNamed(node, "htmlFor") !== void 0) return;
        if (attributesOf(node).some((attribute) => attribute.type === "JSXSpreadAttribute")) return;
        const element = enclosingElement(node);
        if (element !== void 0 && containsTag(element, isControl)) return;
        report("`<label>` with neither a `for` nor a wrapped control \u2014 it labels nothing", node.loc);
      }
    };
  }
});

// src/tooling/lint/rules/a11y-live-politeness.ts
var a11yLivePoliteness = defineLintRule("forge-ui-a11y-live-politeness", {
  meta: { type: "problem", docs: { description: "A live region announces politely unless it has stated why it interrupts the reader." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        const value = statedString(attributeNamed(node, "aria-live")?.value);
        if (value === void 0 || value === "polite" || value === "off") return;
        report(
          value === "assertive" ? '`aria-live="assertive"` interrupts the reader \u2014 state why in a suppression, or use `polite`' : `\`aria-live="${value}"\` is neither \`polite\` nor \`assertive\``,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/a11y-no-aria-readonly-on-button.ts
var a11yNoAriaReadonlyOnButton = defineLintRule("forge-ui-a11y-no-aria-readonly-on-button", {
  meta: { type: "problem", docs: { description: "The button role carries no readonly state, so the attribute states nothing a reader hears." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        if (attributeNamed(node, "aria-readonly") === void 0) return;
        const tag = openingTag(node);
        if (tag !== "button" && tag !== "Button" && statedString(attributeNamed(node, "role")?.value) !== "button") return;
        report(
          `\`aria-readonly\` on \`<${tag}>\` \u2014 the button role does not support it; carry the state on the control the button acts on`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/a11y-one-live-region.ts
var LIVE_ROLES = /* @__PURE__ */ new Set(["alert", "status", "log"]);
var ROUTE = "speak through `announce()` into the page's one `<Announcer />`";
var a11yOneLiveRegion = defineLintRule("forge-ui-a11y-one-live-region", {
  meta: { type: "problem", docs: { description: "A page has one live region; a second one interleaves its announcements with the first." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        const liveAttribute = attributeNamed(node, "aria-live");
        if (liveAttribute) {
          const live = statedString(liveAttribute.value);
          if (live !== void 0 && live !== "off") report(`\`aria-live="${live}"\` opens a second live region \u2014 ${ROUTE}`, node.loc);
          return;
        }
        const roleAttribute = attributeNamed(node, "role");
        if (roleAttribute) {
          const role = statedString(roleAttribute.value);
          if (role !== void 0 && LIVE_ROLES.has(role)) report(`\`role="${role}"\` opens a second live region \u2014 ${ROUTE}`, node.loc);
          return;
        }
        if (openingTag(node) === "output" && !attributesOf(node).some((attribute) => attribute.type === "JSXSpreadAttribute")) {
          report(
            `\`<output>\` is an implicit \`role="status"\` and opens a second live region \u2014 give a readout \`aria-live="off"\`, or ${ROUTE}`,
            node.loc
          );
        }
      }
    };
  }
});

// src/tooling/lint/rules/a11y-state-attrs-source.ts
var STATE_ATTR_KEYS = [
  "pressed",
  "checked",
  "selected",
  "disabled",
  "invalid",
  "busy",
  "orientation",
  "side",
  "align",
  "instant",
  "dismissing",
  "state"
];
var ARIA_STATE = new RegExp(`(?<![a-z0-9])aria-\\[?(${STATE_ATTR_KEYS.join("|")})(?![a-z0-9-])`);
var a11yStateAttrsSource = defineLintRule("forge-ui-a11y-state-attrs-source", {
  meta: {
    type: "problem",
    docs: { description: "State is read in CSS from the `data-*` hook `STATE_ATTRS` registers, never from its `aria-*` counterpart." }
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const hits = /* @__PURE__ */ new Map();
      for (const token of found.text.split(/\s+/)) {
        const state = ARIA_STATE.exec(token.slice(0, Math.max(token.lastIndexOf(":"), 0)))?.[1];
        if (state !== void 0) hits.set(token, state);
      }
      for (const [token, state] of hits) {
        report(`\`${token}\` styles from \`aria-${state}\` \u2014 read the state from \`data-${state}\`, which \`STATE_ATTRS\` registers`, found.loc);
      }
    });
  }
});

// src/tooling/lint/rules/catalog-wrong-raw-input.ts
var RAW_CONTROLS = /* @__PURE__ */ new Set(["select", "input", "textarea", "button"]);
var catalogWrongRawInput = defineLintRule("forge-ui-catalog-wrong-raw-input", {
  meta: { type: "problem", docs: { description: "Composed markup renders the component the corpus points at, never the raw control it wraps." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        const tag = openingTag(node);
        if (!RAW_CONTROLS.has(tag)) return;
        if (tag === "input" && statedString(attributeNamed(node, "type")?.value) === "hidden") return;
        report(`raw \`<${tag}>\` in composed markup \u2014 render the \`ui/core\` component the corpus points at`, node.loc);
      }
    };
  }
});

// src/tooling/lint/rules/control-barrel.ts
var BOUND_CONTROL_NAMES = /* @__PURE__ */ new Set([
  "CheckboxGroup",
  "FileInput",
  "Input",
  "NumberField",
  "OtpInput",
  "RadioGroup",
  "Select",
  "Slider",
  "Switch",
  "Textarea",
  "Toggle",
  "ToggleGroup"
]);
var BARREL_DIR = /\/ui\/(core|controls)\/[^/]+$/;
function barrelOf(specifier, importer = "") {
  if (specifier.startsWith("./")) {
    const dir = BARREL_DIR.exec(importer.replaceAll("\\", "/"))?.[1];
    if (dir === void 0) return void 0;
    return dir === "core" ? "ui/core" : "ui/controls";
  }
  if (/(?:^|\/)ui\/core(?:\/|$)|^\.\.\/core\//.test(specifier)) return "ui/core";
  if (/(?:^|\/)ui\/controls(?:\/|$)|^\.\.\/controls\//.test(specifier)) return "ui/controls";
  return void 0;
}
function importedName(specifier) {
  if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") return void 0;
  const imported = specifier.imported;
  return imported?.name ?? (typeof imported?.value === "string" ? imported.value : void 0);
}

// src/tooling/lint/rules/catalog-wrong-unbound-input.ts
var CONTROLS_SOURCE = /\/ui\/controls\/[^/]+$/;
function spreadsFieldAttr(attribute, fieldAttrNames) {
  if (attribute.type !== "JSXSpreadAttribute") return false;
  const argument = attribute.argument;
  if (argument?.type !== "CallExpression" || argument.callee?.type !== "Identifier") return false;
  return fieldAttrNames.has(argument.callee.name);
}
var catalogWrongUnboundInput = defineLintRule("forge-ui-catalog-wrong-unbound-input", {
  meta: {
    type: "problem",
    docs: {
      description: "A control bound to a signal is the `ui/controls` one taking `bind`, never the `ui/core` one handed `data-field` by hand."
    }
  },
  create(context, report) {
    const fieldAttrNames = /* @__PURE__ */ new Set(["createFieldAttr"]);
    const namespaces = /* @__PURE__ */ new Set();
    const shadowed = /* @__PURE__ */ new Map();
    const inControls = CONTROLS_SOURCE.test((context.filename ?? "").replaceAll("\\", "/"));
    return {
      ImportDeclaration(node) {
        const declaration = node;
        const source = declaration.source?.value;
        if (declaration.importKind === "type" || typeof source !== "string") return;
        const specifiers = declaration.specifiers ?? [];
        for (const specifier of specifiers) {
          const local = specifier.local?.name;
          if (local !== void 0 && importedName(specifier) === "createFieldAttr") fieldAttrNames.add(local);
        }
        if (barrelOf(source) !== "ui/core" || inControls && source.startsWith("../core/")) return;
        for (const specifier of specifiers) {
          const local = specifier.local?.name;
          if (local === void 0) continue;
          if (specifier.type === "ImportNamespaceSpecifier") {
            namespaces.add(local);
            continue;
          }
          const name = importedName(specifier);
          if (name !== void 0 && BOUND_CONTROL_NAMES.has(name)) shadowed.set(local, name);
        }
      },
      JSXOpeningElement(node) {
        const tag = openingTag(node);
        const [root = "", part] = tag.split(".");
        const name = shadowed.get(root) ?? (part !== void 0 && namespaces.has(root) && BOUND_CONTROL_NAMES.has(part) ? part : void 0);
        if (name === void 0) return;
        const bound = attributeNamed(node, "data-field") !== void 0 || attributesOf(node).some((attribute) => spreadsFieldAttr(attribute, fieldAttrNames));
        if (!bound) return;
        report(`\`<${tag}>\` from \`ui/core\` is bound by hand \u2014 render \`${name}\` from \`ui/controls\` and pass \`bind\``, node.loc);
      }
    };
  }
});

// src/tooling/lint/data/design-scale.ts
var SPACING_UNIT = "0.25rem";
var SPACING_ROOTS = [
  "basis",
  "block",
  "border-spacing",
  "border-spacing-x",
  "border-spacing-y",
  "bottom",
  "gap",
  "gap-x",
  "gap-y",
  "h",
  "indent",
  "inline",
  "inset",
  "inset-be",
  "inset-bs",
  "inset-e",
  "inset-s",
  "inset-x",
  "inset-y",
  "leading",
  "left",
  "m",
  "mask-b-from",
  "mask-b-to",
  "mask-conic-from",
  "mask-conic-to",
  "mask-l-from",
  "mask-l-to",
  "mask-linear-from",
  "mask-linear-to",
  "mask-r-from",
  "mask-r-to",
  "mask-radial-from",
  "mask-radial-to",
  "mask-t-from",
  "mask-t-to",
  "mask-x-from",
  "mask-x-to",
  "mask-y-from",
  "mask-y-to",
  "max-block",
  "max-h",
  "max-inline",
  "max-w",
  "mb",
  "mbe",
  "mbs",
  "me",
  "min-block",
  "min-h",
  "min-inline",
  "min-w",
  "ml",
  "mr",
  "ms",
  "mt",
  "mx",
  "my",
  "p",
  "pb",
  "pbe",
  "pbs",
  "pe",
  "pl",
  "pr",
  "ps",
  "pt",
  "px",
  "py",
  "right",
  "scroll-m",
  "scroll-mb",
  "scroll-mbe",
  "scroll-mbs",
  "scroll-me",
  "scroll-ml",
  "scroll-mr",
  "scroll-ms",
  "scroll-mt",
  "scroll-mx",
  "scroll-my",
  "scroll-p",
  "scroll-pb",
  "scroll-pbe",
  "scroll-pbs",
  "scroll-pe",
  "scroll-pl",
  "scroll-pr",
  "scroll-ps",
  "scroll-pt",
  "scroll-px",
  "scroll-py",
  "size",
  "space-x",
  "space-y",
  "top",
  "translate",
  "translate-x",
  "translate-y",
  "translate-z",
  "w"
];
var SPACING_STEPS = [
  "0.5",
  "1",
  "1.5",
  "2",
  "2.5",
  "3",
  "3.5",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "11",
  "12",
  "14",
  "16",
  "20",
  "24",
  "28",
  "32",
  "36",
  "40",
  "44",
  "48",
  "52",
  "56",
  "60",
  "64",
  "72",
  "80",
  "96"
];
var COLOR_ROOTS = [
  "accent",
  "bg",
  "border",
  "border-b",
  "border-be",
  "border-bs",
  "border-e",
  "border-l",
  "border-r",
  "border-s",
  "border-t",
  "border-x",
  "border-y",
  "caret",
  "decoration",
  "divide",
  "drop-shadow",
  "fill",
  "from",
  "inset-ring",
  "inset-shadow",
  "mask-b-from",
  "mask-b-to",
  "mask-conic-from",
  "mask-conic-to",
  "mask-l-from",
  "mask-l-to",
  "mask-linear-from",
  "mask-linear-to",
  "mask-r-from",
  "mask-r-to",
  "mask-radial-from",
  "mask-radial-to",
  "mask-t-from",
  "mask-t-to",
  "mask-x-from",
  "mask-x-to",
  "mask-y-from",
  "mask-y-to",
  "outline",
  "placeholder",
  "ring",
  "ring-offset",
  "scrollbar-thumb",
  "scrollbar-track",
  "shadow",
  "stroke",
  "text",
  "text-shadow",
  "to",
  "via"
];
var COLOR_TOKENS = [
  "accent",
  "accent-foreground",
  "amber-100",
  "amber-200",
  "amber-300",
  "amber-400",
  "amber-50",
  "amber-500",
  "amber-600",
  "amber-700",
  "amber-800",
  "amber-900",
  "amber-950",
  "background",
  "black",
  "blue-100",
  "blue-200",
  "blue-300",
  "blue-400",
  "blue-50",
  "blue-500",
  "blue-600",
  "blue-700",
  "blue-800",
  "blue-900",
  "blue-950",
  "border",
  "card",
  "card-foreground",
  "cyan-100",
  "cyan-200",
  "cyan-300",
  "cyan-400",
  "cyan-50",
  "cyan-500",
  "cyan-600",
  "cyan-700",
  "cyan-800",
  "cyan-900",
  "cyan-950",
  "destructive",
  "destructive-foreground",
  "destructive-text",
  "emerald-100",
  "emerald-200",
  "emerald-300",
  "emerald-400",
  "emerald-50",
  "emerald-500",
  "emerald-600",
  "emerald-700",
  "emerald-800",
  "emerald-900",
  "emerald-950",
  "foreground",
  "fuchsia-100",
  "fuchsia-200",
  "fuchsia-300",
  "fuchsia-400",
  "fuchsia-50",
  "fuchsia-500",
  "fuchsia-600",
  "fuchsia-700",
  "fuchsia-800",
  "fuchsia-900",
  "fuchsia-950",
  "gray-100",
  "gray-200",
  "gray-300",
  "gray-400",
  "gray-50",
  "gray-500",
  "gray-600",
  "gray-700",
  "gray-800",
  "gray-900",
  "gray-950",
  "green-100",
  "green-200",
  "green-300",
  "green-400",
  "green-50",
  "green-500",
  "green-600",
  "green-700",
  "green-800",
  "green-900",
  "green-950",
  "indigo-100",
  "indigo-200",
  "indigo-300",
  "indigo-400",
  "indigo-50",
  "indigo-500",
  "indigo-600",
  "indigo-700",
  "indigo-800",
  "indigo-900",
  "indigo-950",
  "info",
  "info-foreground",
  "info-text",
  "input",
  "lime-100",
  "lime-200",
  "lime-300",
  "lime-400",
  "lime-50",
  "lime-500",
  "lime-600",
  "lime-700",
  "lime-800",
  "lime-900",
  "lime-950",
  "mauve-100",
  "mauve-200",
  "mauve-300",
  "mauve-400",
  "mauve-50",
  "mauve-500",
  "mauve-600",
  "mauve-700",
  "mauve-800",
  "mauve-900",
  "mauve-950",
  "mist-100",
  "mist-200",
  "mist-300",
  "mist-400",
  "mist-50",
  "mist-500",
  "mist-600",
  "mist-700",
  "mist-800",
  "mist-900",
  "mist-950",
  "muted",
  "muted-foreground",
  "neutral-100",
  "neutral-200",
  "neutral-300",
  "neutral-400",
  "neutral-50",
  "neutral-500",
  "neutral-600",
  "neutral-700",
  "neutral-800",
  "neutral-900",
  "neutral-950",
  "olive-100",
  "olive-200",
  "olive-300",
  "olive-400",
  "olive-50",
  "olive-500",
  "olive-600",
  "olive-700",
  "olive-800",
  "olive-900",
  "olive-950",
  "orange-100",
  "orange-200",
  "orange-300",
  "orange-400",
  "orange-50",
  "orange-500",
  "orange-600",
  "orange-700",
  "orange-800",
  "orange-900",
  "orange-950",
  "pink-100",
  "pink-200",
  "pink-300",
  "pink-400",
  "pink-50",
  "pink-500",
  "pink-600",
  "pink-700",
  "pink-800",
  "pink-900",
  "pink-950",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "primary-soft",
  "primary-soft-border",
  "primary-soft-foreground",
  "primary-text",
  "purple-100",
  "purple-200",
  "purple-300",
  "purple-400",
  "purple-50",
  "purple-500",
  "purple-600",
  "purple-700",
  "purple-800",
  "purple-900",
  "purple-950",
  "red-100",
  "red-200",
  "red-300",
  "red-400",
  "red-50",
  "red-500",
  "red-600",
  "red-700",
  "red-800",
  "red-900",
  "red-950",
  "ring",
  "rose-100",
  "rose-200",
  "rose-300",
  "rose-400",
  "rose-50",
  "rose-500",
  "rose-600",
  "rose-700",
  "rose-800",
  "rose-900",
  "rose-950",
  "secondary",
  "secondary-foreground",
  "sky-100",
  "sky-200",
  "sky-300",
  "sky-400",
  "sky-50",
  "sky-500",
  "sky-600",
  "sky-700",
  "sky-800",
  "sky-900",
  "sky-950",
  "slate-100",
  "slate-200",
  "slate-300",
  "slate-400",
  "slate-50",
  "slate-500",
  "slate-600",
  "slate-700",
  "slate-800",
  "slate-900",
  "slate-950",
  "status-danger-border",
  "status-danger-strong",
  "status-danger-strong-foreground",
  "status-danger-subtle",
  "status-danger-subtle-foreground",
  "status-info-border",
  "status-info-strong",
  "status-info-strong-foreground",
  "status-info-subtle",
  "status-info-subtle-foreground",
  "status-success-border",
  "status-success-strong",
  "status-success-strong-foreground",
  "status-success-subtle",
  "status-success-subtle-foreground",
  "status-warning-border",
  "status-warning-strong",
  "status-warning-strong-foreground",
  "status-warning-subtle",
  "status-warning-subtle-foreground",
  "stone-100",
  "stone-200",
  "stone-300",
  "stone-400",
  "stone-50",
  "stone-500",
  "stone-600",
  "stone-700",
  "stone-800",
  "stone-900",
  "stone-950",
  "success",
  "success-foreground",
  "success-text",
  "taupe-100",
  "taupe-200",
  "taupe-300",
  "taupe-400",
  "taupe-50",
  "taupe-500",
  "taupe-600",
  "taupe-700",
  "taupe-800",
  "taupe-900",
  "taupe-950",
  "teal-100",
  "teal-200",
  "teal-300",
  "teal-400",
  "teal-50",
  "teal-500",
  "teal-600",
  "teal-700",
  "teal-800",
  "teal-900",
  "teal-950",
  "track",
  "violet-100",
  "violet-200",
  "violet-300",
  "violet-400",
  "violet-50",
  "violet-500",
  "violet-600",
  "violet-700",
  "violet-800",
  "violet-900",
  "violet-950",
  "warning",
  "warning-foreground",
  "warning-text",
  "white",
  "yellow-100",
  "yellow-200",
  "yellow-300",
  "yellow-400",
  "yellow-50",
  "yellow-500",
  "yellow-600",
  "yellow-700",
  "yellow-800",
  "yellow-900",
  "yellow-950",
  "zinc-100",
  "zinc-200",
  "zinc-300",
  "zinc-400",
  "zinc-50",
  "zinc-500",
  "zinc-600",
  "zinc-700",
  "zinc-800",
  "zinc-900",
  "zinc-950"
];

// src/tooling/lint/rules/color-theme-no-raw-utility.ts
var PALETTE_HUES = [...new Set(COLOR_TOKENS.flatMap((token) => /^([a-z]+)-\d+$/.exec(token)?.[1] ?? []))].join("|");
var COLOR_UTILITIES = [...COLOR_ROOTS].sort((a, b) => b.length - a.length).join("|");
var PALETTE_UTILITY = new RegExp(`(?<![\\w-])((?:[a-z][a-z0-9-]*:)*)(${COLOR_UTILITIES})-(${PALETTE_HUES})-(?:50|[1-9]00|950)(?![\\w-])`, "g");
var colorThemeNoRawUtility = defineLintRule("forge-ui-color-theme-no-raw-utility", {
  meta: { type: "problem", docs: { description: "A raw palette utility is paired with its `dark:` counterpart, or replaced by a theme token." } },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const paired = /* @__PURE__ */ new Set();
      const bare = /* @__PURE__ */ new Map();
      for (const match of found.text.matchAll(PALETTE_UTILITY)) {
        const family = `${match[2]}-${match[3]}`;
        if ((match[1] ?? "").split(":").includes("dark")) paired.add(family);
        else if (!bare.has(family)) bare.set(family, match[0]);
      }
      for (const [family, written] of bare) {
        if (paired.has(family)) continue;
        report(`\`${written}\` has no \`dark:${family}-*\` counterpart beside it \u2014 a raw palette utility survives the theme switch`, found.loc);
      }
    });
  }
});

// src/tooling/lint/rules/color-token-only.ts
var ROOTS = new Set(COLOR_ROOTS);
var TOKENS = new Set(COLOR_TOKENS);
var PALETTE_TOKEN = /^(?:black|white)$|-\d+$/;
var BARE_TOKENS = new Set(COLOR_TOKENS.filter((token) => !PALETTE_TOKEN.test(token)));
var SHADOW_ROOTS = /* @__PURE__ */ new Set(["shadow", "inset-shadow", "drop-shadow", "text-shadow"]);
var COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/g;
var NAMED_COLORS = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
    " "
  )
);
var ARBITRARY_NAME = /(?<![\w-])(?:[a-z][a-z0-9-]*:)*(-?[a-z][a-z0-9-]*)-\[(color:)?([a-z]+)\]/g;
var DECLARED_PROPERTIES = /* @__PURE__ */ new Set(["--tone", "--tone-fg", "--tone-text", "--tone-soft", "--tone-soft-fg", "--tone-soft-border"]);
var CUSTOM_PROPERTY = /(?<![\w-])(?:[a-z][a-z0-9-]*:)*(-?[a-z][a-z0-9-]*)-[[(](--[a-z0-9-]+)[\])]/g;
var colorTokenOnly = defineLintRule("forge-ui-color-token-only", {
  meta: {
    type: "problem",
    docs: { description: "A color is resolved through a semantic token, so the theme \u2014 and every mode it has \u2014 decides what is painted." }
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const literals = /* @__PURE__ */ new Set();
      for (const match of found.text.matchAll(COLOR_LITERAL)) literals.add(match[0]);
      for (const [, root = "", hinted, name = ""] of found.text.matchAll(ARBITRARY_NAME)) {
        if (NAMED_COLORS.has(name) && (hinted !== void 0 || ROOTS.has(root.replace(/^-/, "")))) literals.add(name);
      }
      for (const literal of literals) {
        report(`raw color literal \`${literal}\` in a class string \u2014 resolve the color through a semantic token`, found.loc);
      }
      const undeclared = /* @__PURE__ */ new Set();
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
  }
});

// src/tooling/lint/rules/control-one-barrel.ts
var controlOneBarrel = defineLintRule("forge-ui-control-one-barrel", {
  meta: {
    type: "problem",
    docs: { description: "`ui/controls` shadows the `ui/core` control names, so a module takes each name from one of the two barrels." }
  },
  create(context, report) {
    const firstSeen = /* @__PURE__ */ new Map();
    return {
      ImportDeclaration(node) {
        const declaration = node;
        const source = declaration.source?.value;
        if (declaration.importKind === "type" || typeof source !== "string") return;
        const barrel = barrelOf(source, context.filename);
        if (barrel === void 0) return;
        for (const specifier of declaration.specifiers ?? []) {
          const name = importedName(specifier);
          if (name === void 0) continue;
          const earlier = firstSeen.get(name);
          if (earlier === void 0) firstSeen.set(name, barrel);
          else if (earlier !== barrel)
            report(
              `\`${name}\` is imported from both \`${earlier}\` and \`${barrel}\` \u2014 take it from one, the bound or the unbound variant.`,
              specifier.loc
            );
        }
      }
    };
  }
});

// src/tooling/lint/rules/data-slot-before-spread.ts
var dataSlotBeforeSpread = defineLintRule("forge-data-slot-before-spread", {
  meta: {
    type: "problem",
    docs: { description: "A literal `data-slot` written before `{...rest}` loses to the spread, so the element ships the caller's token." }
  },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        let slot;
        for (const attribute of attributesOf(node)) {
          if (attribute.type === "JSXAttribute") {
            const jsx = attribute;
            if (slot !== void 0 || jsx.name?.name !== "data-slot") continue;
            const value = statedString(jsx.value);
            if (value !== void 0) slot = { value, loc: attribute.loc };
            continue;
          }
          if (attribute.type !== "JSXSpreadAttribute" || slot === void 0) continue;
          const spread = spreadName(attribute);
          if (spread === void 0) continue;
          report(
            `\`<${openingTag(node)}>\` has a literal \`data-slot='${slot.value}'\` before \`{...${spread}}\` \u2014 the spread wins and the token is lost; destructure \`"data-slot": inherited\` and write \`data-slot={slotToken("${slot.value}", inherited)}\``,
            slot.loc
          );
          return;
        }
      }
    };
  }
});

// src/tooling/lint/rules/exact-markup-assertion.ts
var SEED_RENDERER = /^render(?:[A-Z]\w*)?$/;
var SUBSTRING_MATCHERS = /* @__PURE__ */ new Set(["toContain", "toMatch", "toInclude", "toStartWith", "toEndWith"]);
var ASYMMETRIC_MATCHERS = /* @__PURE__ */ new Set(["stringContaining", "stringMatching"]);
var LIST_METHODS = /* @__PURE__ */ new Set(["split", "map", "filter", "flatMap", "concat", "matchAll"]);
var LIST_HELPERS = ["readClasses", "findTags", "findElements", "readAttributeValues"];
var BOOLEAN_SEARCHES = /* @__PURE__ */ new Set(["includes", "startsWith", "endsWith"]);
var POSITION_SEARCHES = /* @__PURE__ */ new Set(["indexOf", "lastIndexOf", "search"]);
var PRESENT_MATCHERS = /* @__PURE__ */ new Set(["toBeTruthy", "toBeDefined"]);
var ABSENT_MATCHERS = /* @__PURE__ */ new Set(["toBeFalsy", "toBeNull", "toBeUndefined"]);
var nameOf = (node) => node?.type === "Identifier" ? node.name : void 0;
function memberName(node) {
  if (node?.type !== "MemberExpression" || node.computed === true) return void 0;
  return nameOf(node.property);
}
function spellsName(node, child) {
  if (memberName(node) !== void 0) return child === node.property;
  const property = node;
  return node.type === "Property" && property.computed !== true && property.shorthand !== true && child === property.key;
}
function unwrap(node) {
  if (node?.type === "AwaitExpression") return unwrap(node.argument);
  if (node?.type === "TSAsExpression" || node?.type === "TSNonNullExpression" || node?.type === "ChainExpression") {
    return unwrap(node.expression);
  }
  return node;
}
function isFunction(node) {
  return node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression" || node?.type === "FunctionDeclaration";
}
function producesList(node, isList) {
  const value = unwrap(node);
  if (value == null) return false;
  if (value.type === "ArrayExpression") return true;
  if (value.type === "Identifier") return isList(value);
  if (value.type === "LogicalExpression" || value.type === "ConditionalExpression") {
    const branches = value.type === "LogicalExpression" ? ["left", "right"] : ["consequent", "alternate"];
    return branches.some((key) => producesList(value[key], isList));
  }
  if (value.type !== "CallExpression") return false;
  const callee = value.callee;
  const method = memberName(callee);
  if (method !== void 0 && LIST_METHODS.has(method)) return true;
  if (isList(callee)) return true;
  return method === "from" && nameOf(callee.object) === "Array";
}
function annotatesList(node) {
  if (node == null) return false;
  if (node.type === "TSArrayType" || node.type === "TSTupleType") return true;
  if (node.type === "TSTypeReference") {
    const name = nameOf(node.typeName);
    if (name === "Array" || name === "ReadonlyArray") return true;
    return name === "Promise" && childrenOf(node).some(annotatesList);
  }
  if (node.type === "TSTypeAnnotation" || node.type === "TSTypeOperator" || node.type === "TSUnionType") {
    return childrenOf(node).some(annotatesList);
  }
  return false;
}
var returnTypeOf = (node) => node.returnType;
function blockReturnsList(node, isList) {
  return childrenOf(node).some((child) => {
    if (isFunction(child)) return false;
    if (child.type === "ReturnStatement") return producesList(child.argument, isList);
    return blockReturnsList(child, isList);
  });
}
function yieldsList(node, isList) {
  const value = unwrap(node);
  if (value == null) return false;
  if (isFunction(value)) {
    const body = value.body;
    return annotatesList(returnTypeOf(value)) || yieldsList(body, isList);
  }
  if (value.type === "BlockStatement") return blockReturnsList(value, isList);
  return producesList(value, isList);
}
var EQUALITY_MATCHERS = /* @__PURE__ */ new Set(["toEqual", "toStrictEqual"]);
var itemsOf = (node) => node.elements ?? [];
function keyOf(node) {
  const property = node;
  if (node?.type !== "Property" || property?.computed === true) return void 0;
  const key = property?.key;
  return nameOf(key) ?? (key?.type === "Literal" && typeof key.value === "string" ? key.value : void 0);
}
function matcherArgument(matcher) {
  const call = matcher?.parent;
  return call?.type === "CallExpression" ? call.arguments[0] : void 0;
}
var isLiteral = (node, value) => node?.type === "Literal" && node.value === value;
function expectedInSlot(node) {
  const holder = node.parent;
  let subject;
  let pick;
  if (holder?.type === "ArrayExpression") {
    const index = itemsOf(holder).indexOf(node);
    subject = holder;
    pick = (expected2) => expected2.type === "ArrayExpression" ? itemsOf(expected2)[index] : void 0;
  } else if (holder?.type === "Property" && holder.value === node && keyOf(holder) !== void 0) {
    const key = keyOf(holder);
    subject = holder.parent;
    pick = (expected2) => expected2.type === "ObjectExpression" ? expected2.properties?.find((property) => keyOf(property) === key) : void 0;
  } else {
    return void 0;
  }
  const asserted = subject?.parent;
  if (asserted?.type !== "CallExpression" || nameOf(asserted.callee) !== "expect" || asserted.arguments[0] !== subject) {
    return void 0;
  }
  const expected = EQUALITY_MATCHERS.has(memberName(asserted.parent) ?? "") ? matcherArgument(asserted.parent) : void 0;
  const slot = expected === void 0 ? void 0 : pick(expected);
  return slot?.type === "Property" ? slot.value : slot;
}
var isMinusOne = (node) => {
  const negation = node;
  return node?.type === "UnaryExpression" && negation?.operator === "-" && negation.argument?.type === "Literal" && negation.argument.value === 1;
};
function expectation(node) {
  const asserted = node.parent;
  if (asserted?.type !== "CallExpression" || nameOf(asserted.callee) !== "expect" || asserted.arguments[0] !== node) {
    return void 0;
  }
  const negated = memberName(asserted.parent) === "not";
  const matcher = negated ? asserted.parent?.parent : asserted.parent;
  const name = memberName(matcher);
  return name === void 0 ? void 0 : { matcher: name, negated, argument: matcherArgument(matcher) };
}
function assertsAbsence(node) {
  if (isLiteral(expectedInSlot(node), false)) return true;
  const asserted = expectation(node);
  if (asserted === void 0) return false;
  if (asserted.matcher === "toBe") return isLiteral(asserted.argument, asserted.negated);
  return asserted.negated ? PRESENT_MATCHERS.has(asserted.matcher) : ABSENT_MATCHERS.has(asserted.matcher);
}
var isZero = (node) => node?.type === "Literal" && node.value === 0;
var isNothing = (node) => node?.type === "Literal" && node.value === null || nameOf(node) === "undefined";
var MIRRORED = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
function comparedTo(node) {
  const holder = node.parent;
  if (holder?.type !== "BinaryExpression") return void 0;
  const { operator, left, right } = holder;
  return left === node ? { operator, other: right } : { operator: MIRRORED[operator] ?? operator, other: left };
}
function claimsPresence(node) {
  const compared = comparedTo(node);
  if (compared !== void 0) {
    const { operator, other } = compared;
    return ["!==", "!=", ">"].includes(operator) && isMinusOne(other) || operator === ">=" && isZero(other);
  }
  const asserted = expectation(node);
  if (asserted === void 0) return false;
  if (asserted.negated) return asserted.matcher === "toBe" && isMinusOne(asserted.argument);
  return asserted.matcher === "toBeGreaterThan" && isMinusOne(asserted.argument) || asserted.matcher === "toBeGreaterThanOrEqual" && isZero(asserted.argument);
}
function claimsMatch(node) {
  const compared = comparedTo(node);
  if (compared !== void 0) return ["!==", "!="].includes(compared.operator) && isNothing(compared.other);
  const asserted = expectation(node);
  if (asserted === void 0) return false;
  return asserted.negated ? ABSENT_MATCHERS.has(asserted.matcher) : PRESENT_MATCHERS.has(asserted.matcher);
}
function asymmetricSubject(node) {
  for (let at = node.parent; at != null; at = at.parent) {
    if (at.type !== "CallExpression") continue;
    const callee = at.callee;
    const receiver = callee.object;
    if (receiver?.type === "CallExpression" && nameOf(receiver.callee) === "expect") return receiver.arguments[0];
    if (memberName(receiver) === "not") return void 0;
  }
  return void 0;
}
function declarationOf(identifier, sourceCode) {
  const name = nameOf(identifier);
  if (name === void 0) return void 0;
  for (let scope = sourceCode.getScope?.(identifier) ?? null; scope !== null; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable !== void 0) return variable.defs[0]?.node;
  }
  return void 0;
}
var CALLBACK_RESULT_ARGS = /* @__PURE__ */ new Map([
  ["then", [0, 1]],
  ["map", [0]],
  ["flatMap", [0]]
]);
function namesMarkupFunction(ref, markup, resolve) {
  if (SEED_RENDERER.test(nameOf(ref) ?? "")) return true;
  const declared = resolve(ref);
  return declared !== void 0 && markup.functions.has(declared);
}
function callbackReturnsMarkup(callback, markup, resolve) {
  const fn = unwrap(callback);
  if (fn == null) return false;
  if (isFunction(fn)) return returnsMarkup(fn, markup, resolve);
  return fn.type === "Identifier" && namesMarkupFunction(fn, markup, resolve);
}
function reachesMarkup(node, markup, resolve) {
  if (node === void 0) return false;
  if (markup.responseText && node.type === "AwaitExpression" && memberName(unwrap(node)?.callee) === "text") return true;
  if (node.type === "CallExpression") {
    const callee = node.callee;
    if (namesMarkupFunction(callee, markup, resolve)) return true;
    const callbacks = CALLBACK_RESULT_ARGS.get(memberName(callee) ?? "") ?? [];
    if (callbacks.some((index) => callbackReturnsMarkup(node.arguments[index], markup, resolve))) return true;
  }
  if (node.type === "Identifier") {
    const declared = resolve(node);
    if (declared !== void 0 && markup.values.has(declared)) return true;
  }
  return childrenOf(node).some((child) => !spellsName(node, child) && reachesMarkup(child, markup, resolve));
}
function resultOf(node) {
  const last = node.type === "SequenceExpression" ? node.expressions.at(-1) : void 0;
  return last === void 0 ? node : resultOf(last);
}
function blockReturns(node) {
  return childrenOf(node).flatMap((child) => {
    if (isFunction(child)) return [];
    if (child.type !== "ReturnStatement") return blockReturns(child);
    const argument = child.argument;
    return argument == null ? [] : [resultOf(argument)];
  });
}
var readsText = (node) => {
  const value = unwrap(node);
  return value?.type === "CallExpression" && memberName(value.callee) === "text";
};
function returnsMarkup(node, markup, resolve) {
  const fn = unwrap(node);
  const body = isFunction(fn) ? fn.body : fn;
  if (body == null) return false;
  const returned = body.type === "BlockStatement" ? blockReturns(body) : [resultOf(body)];
  return returned.some((expression) => markup.responseText && readsText(expression) || reachesMarkup(expression, markup, resolve));
}
var DESTRUCTURING = /* @__PURE__ */ new Set(["ObjectPattern", "ArrayPattern"]);
var exactMarkupAssertion = defineLintRule("libs-testing-exact-match", {
  meta: {
    type: "problem",
    docs: {
      description: "A substring assertion \u2014 `toContain`, `toMatch`, a string search or a `RegExp.test` and their kin \u2014 on rendered markup passes on markup that moved."
    },
    schema: [{ type: "object", properties: { responseText: { type: "boolean" } }, additionalProperties: false }]
  },
  create(context, report) {
    const responseText = context.options?.[0]?.responseText ?? true;
    const markup = { functions: /* @__PURE__ */ new Set(), values: /* @__PURE__ */ new Set(), responseText };
    const lists = /* @__PURE__ */ new Set();
    const resolved = /* @__PURE__ */ new Map();
    const bindings = [];
    const candidates = [];
    const resolve = (identifier) => {
      if (resolved.has(identifier)) return resolved.get(identifier);
      const declared = declarationOf(identifier, context.sourceCode);
      resolved.set(identifier, declared);
      return declared;
    };
    const isList = (identifier) => {
      if (LIST_HELPERS.includes(nameOf(identifier) ?? "")) return true;
      const declared = resolve(identifier);
      return declared !== void 0 && lists.has(declared);
    };
    const addCandidate = (node) => {
      const callee = node.callee;
      const method = memberName(callee);
      if (method === void 0) return;
      const receiver = callee.object;
      const searched = node.arguments[0];
      if (BOOLEAN_SEARCHES.has(method)) {
        if (receiver !== void 0 && !assertsAbsence(node)) candidates.push({ subject: receiver, matcher: `.${method}`, loc: node.loc });
        return;
      }
      if (POSITION_SEARCHES.has(method)) {
        if (receiver !== void 0 && claimsPresence(node)) candidates.push({ subject: receiver, matcher: `.${method}`, loc: node.loc });
        return;
      }
      if (method === "test") {
        if (searched !== void 0 && !assertsAbsence(node)) candidates.push({ subject: searched, matcher: "RegExp.test", loc: node.loc });
        return;
      }
      if (method === "match" || method === "exec") {
        const subject2 = method === "match" ? receiver : searched;
        if (subject2 !== void 0 && claimsMatch(node))
          candidates.push({ subject: subject2, matcher: method === "match" ? ".match" : "RegExp.exec", loc: node.loc });
        return;
      }
      if (ASYMMETRIC_MATCHERS.has(method) && nameOf(receiver) === "expect") {
        const subject2 = asymmetricSubject(node);
        if (subject2 !== void 0) candidates.push({ subject: subject2, matcher: `expect.${method}`, loc: node.loc });
        return;
      }
      if (!SUBSTRING_MATCHERS.has(method)) return;
      if (memberName(receiver) === "not") return;
      if (receiver?.type !== "CallExpression" || nameOf(receiver.callee) !== "expect") return;
      const subject = receiver.arguments[0];
      if (subject !== void 0) candidates.push({ subject, matcher: method, loc: node.loc });
    };
    return {
      CallExpression(node) {
        addCandidate(node);
      },
      VariableDeclarator(node) {
        const declarator = node;
        if (declarator.init == null) return;
        if (nameOf(declarator.id) !== void 0)
          bindings.push({ declaration: node, body: declarator.init, fn: isFunction(unwrap(declarator.init)) });
        else if (DESTRUCTURING.has(declarator.id?.type ?? ""))
          bindings.push({ declaration: node, body: declarator.init, fn: false, destructured: true });
      },
      FunctionDeclaration(node) {
        const declared = node;
        if (nameOf(declared.id) !== void 0 && declared.body !== void 0) {
          bindings.push({ declaration: node, body: declared.body, fn: true, returnType: returnTypeOf(node) });
        }
      },
      "Program:exit"() {
        for (let size = -1; size !== markup.functions.size + markup.values.size + lists.size; ) {
          size = markup.functions.size + markup.values.size + lists.size;
          for (const binding of bindings) {
            if (binding.destructured === true) {
              if (reachesMarkup(binding.body, markup, resolve)) markup.values.add(binding.declaration);
              continue;
            }
            if (annotatesList(binding.returnType) || yieldsList(binding.body, isList)) lists.add(binding.declaration);
            if (binding.fn) {
              if (returnsMarkup(binding.body, markup, resolve)) markup.functions.add(binding.declaration);
            } else if (!lists.has(binding.declaration) && reachesMarkup(binding.body, markup, resolve)) {
              markup.values.add(binding.declaration);
            }
          }
        }
        for (const { subject, matcher, loc } of candidates) {
          if (producesList(subject, isList) || !reachesMarkup(subject, markup, resolve)) continue;
          report(
            `\`${matcher}\` on rendered markup \u2014 assert the exact string: a substring assertion passes on markup that moved, so the attribute may have landed on the wrong element. \`toBe\` the whole render, or extract the fragment and \`toBe\` that`,
            loc
          );
        }
      }
    };
  }
});

// src/tooling/lint/rules/focus-ring.ts
var OUTLINE_SUPPRESSOR = /(?<![\w-])(outline-none|outline-hidden)(?![\w-])/;
var FOCUS_VISIBLE_RING = /focus-visible[^\s]*:ring(?:-(?!0(?![\w-])|offset)[\w-]+)?(?![\w-])|(?<![\w-])focus-ring(?:-outset)?(?![\w-])/;
var POINTER_TARGET = /(?<![\w-])cursor-pointer(?![\w-])/;
var focusRing = defineLintRule("forge-ui-focus-ring", {
  meta: {
    type: "problem",
    docs: { description: "An outline a class list suppresses is replaced by a `focus-visible:` ring, not simply removed." }
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      if (!POINTER_TARGET.test(found.text)) return;
      const suppressor = OUTLINE_SUPPRESSOR.exec(found.text);
      if (suppressor === null || FOCUS_VISIBLE_RING.test(found.text)) return;
      report(
        `\`${suppressor[1]}\` on a pointer target with no \`focus-visible:ring-*\` beside it \u2014 the affordance is removed, not replaced`,
        found.loc
      );
    });
  }
});

// src/tooling/lint/rules/form-scope-consistent.ts
var MEMBERS = {
  FormField: /* @__PURE__ */ new Set(["Label", "Description", "Error"]),
  CheckboxGroup: /* @__PURE__ */ new Set(["Item", "Description", "Error"]),
  RadioGroup: /* @__PURE__ */ new Set(["Item", "Description", "Error"])
};
var ROOT_TAKES_SCOPE = /* @__PURE__ */ new Set(["CheckboxGroup", "RadioGroup"]);
function scopeKey(value) {
  const stated = statedString(value);
  if (stated !== void 0) return `"${stated}"`;
  const inner = value?.type === "JSXExpressionContainer" ? value.expression : value;
  return inner?.type === "Identifier" ? inner.name : "?";
}
function attributeScope(opening) {
  const attribute = attributeNamed(opening, "scope");
  return attribute === void 0 ? null : scopeKey(attribute.value);
}
function descriptorScope(opening) {
  const value = attributeNamed(opening, "field")?.value;
  const object = value?.type === "JSXExpressionContainer" ? value.expression : void 0;
  if (object?.type !== "ObjectExpression") return void 0;
  for (const property of object.properties ?? []) {
    const key = property.key;
    if (property.type === "Property" && (key?.name ?? key?.value) === "scope") return scopeKey(property.value);
  }
  return null;
}
function openingsWithin(node, own, out = /* @__PURE__ */ new Set()) {
  for (const child of childrenOf(node)) {
    if (child === own || out.has(child)) continue;
    if (child.type === "JSXOpeningElement") {
      if (openingTag(child) in MEMBERS) continue;
      out.add(child);
    }
    const nested = child.openingElement;
    if (nested !== void 0 && openingTag(nested) in MEMBERS) continue;
    openingsWithin(child, own, out);
  }
  return out;
}
function participants(root, opening, element) {
  const found = ROOT_TAKES_SCOPE.has(root) ? [{ node: opening, label: `<${root}>`, scope: attributeScope(opening) }] : [];
  const members = MEMBERS[root] ?? /* @__PURE__ */ new Set();
  for (const inner of openingsWithin(element, opening)) {
    const tag = openingTag(inner);
    const [owner, part] = tag.split(".");
    if (owner === root && part !== void 0 && members.has(part)) found.push({ node: inner, label: `<${tag}>`, scope: attributeScope(inner) });
    else if (root === "FormField") {
      const scope = descriptorScope(inner);
      if (scope !== void 0) found.push({ node: inner, label: `<${tag}>`, scope });
    }
  }
  return found;
}
var formScopeConsistent = defineLintRule("forge-ui-form-scope-consistent", {
  meta: {
    type: "problem",
    docs: { description: "Each compound form member derives its id from its own `scope`, so every member and the control state the same one." }
  },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        const root = openingTag(node);
        const element = enclosingElement(node);
        if (!(root in MEMBERS) || element === void 0) return;
        const all = participants(root, node, element);
        const reference = all.find((participant) => participant.scope !== null);
        if (reference === void 0 || reference.scope === "?") return;
        for (const participant of all) {
          if (participant === reference || participant.scope === reference.scope || participant.scope === "?") continue;
          const stated = participant.scope === null ? "states no `scope`" : `states \`scope\` ${participant.scope}`;
          report(
            `\`${participant.label}\` ${stated}, but \`${reference.label}\` states ${reference.scope} \u2014 its id no longer matches the one the rest of the field points at.`,
            participant.node.loc
          );
        }
      }
    };
  }
});

// src/tooling/lint/rules/icon-shape-no-size.ts
var BOX_SIZING = /(?<![\w-])(?:size|p[xytrblse]?)-/;
var iconShapeNoSize = defineLintRule("forge-icon-shape-no-size", {
  meta: {
    type: "problem",
    docs: { description: 'An icon-only trigger takes `shape="icon"`, not a `size-` or padding class that fights the box it sets.' }
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const element = found.node.type === "JSXAttribute" ? found.node.parent : void 0;
      if (element?.type !== "JSXOpeningElement") return;
      if (statedString(attributeNamed(element, "shape")?.value) !== "icon" || !BOX_SIZING.test(found.text)) return;
      report(
        `\`<${openingTag(element)}>\` takes \`shape="icon"\` and a \`size-\` or padding class \u2014 drop the class, the shape sets the box`,
        found.loc
      );
    });
  }
});

// src/tooling/lint/rules/interaction-filter-collapses.ts
var COLLAPSING = /* @__PURE__ */ new Set(["hidden", "invisible", "collapse", "[display:none]", "[visibility:hidden]", "[visibility:collapse]"]);
var ZERO_EXTENT = /^(?:(?:max-)?[hw]|size)-(?:0|\[0(?:px|rem|em|%)?\])$/;
var FILTER_ITEM = "Filter.Item";
function utilityOf(token) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const char = token[index];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth = Math.max(0, depth - 1);
    else if (char === ":" && depth === 0) start = index + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}
function collapsingUtility(text) {
  return text.split(/\s+/).find((token) => {
    if (token === "") return false;
    const utility = utilityOf(token);
    return COLLAPSING.has(utility) || ZERO_EXTENT.test(utility);
  });
}
function identifierNames(node, out = /* @__PURE__ */ new Set()) {
  if (node.type === "Identifier") out.add(node.name);
  for (const child of childrenOf(node)) identifierNames(child, out);
  return out;
}
function isStatedFalse(value) {
  if (value?.type !== "JSXExpressionContainer") return false;
  const expression = value.expression;
  return expression?.type === "Literal" && expression.value === false;
}
var classMessage = (token) => `\`${token}\` on a \`<Filter.Item>\` collapses the chip by hand \u2014 \`Filter\` already clips the unchosen chips and keeps them in the radio group`;
var interactionFilterCollapses = defineLintRule("forge-ui-interaction-filter-collapses", {
  meta: {
    type: "problem",
    docs: {
      description: "`Filter` clips its unchosen chips itself, so a chip's own class or attribute never collapses one out of the radio group."
    }
  },
  create(_context, report) {
    const constantText = /* @__PURE__ */ new Map();
    const references = [];
    const visitor = classExpressionVisitor((found) => {
      if (found.node.type === "VariableDeclarator") {
        const id = found.node.id;
        if (id?.type === "Identifier") constantText.set(id.name, found.text);
        return;
      }
      if (found.node.type !== "JSXAttribute" || found.node.parent == null) return;
      if (openingTag(found.node.parent) !== FILTER_ITEM) return;
      const token = collapsingUtility(found.text);
      if (token !== void 0) report(classMessage(token), found.loc);
    });
    return {
      ...visitor,
      JSXOpeningElement(node) {
        if (openingTag(node) !== FILTER_ITEM) return;
        for (const name of ["class", "className"]) {
          const attribute = attributeNamed(node, name);
          if (attribute?.value == null) continue;
          for (const referenced of identifierNames(attribute.value)) references.push({ name: referenced, loc: attribute.loc });
        }
        const hidden = attributeNamed(node, "hidden");
        if (hidden === void 0 || isStatedFalse(hidden.value)) return;
        report(
          "`hidden` on a `<Filter.Item>` lands on its radio and drops it from the group \u2014 `Filter` already clips the unchosen chips and keeps them in the radio group",
          hidden.loc
        );
      },
      "Program:exit"() {
        for (const { name, loc } of references) {
          const text = constantText.get(name);
          const token = text === void 0 ? void 0 : collapsingUtility(text);
          if (token !== void 0) report(classMessage(token), loc);
        }
      }
    };
  }
});

// src/tooling/lint/rules/interaction-filter-group-required.ts
function enclosingFilterTag(node) {
  for (let current = node.parent ?? void 0; current !== void 0; current = current.parent ?? void 0) {
    if (current.type !== "JSXElement") continue;
    const tag = openingTag(current.openingElement);
    if (tag === "Filter" || tag === "Filter.Group") return tag;
  }
  return void 0;
}
var interactionFilterGroupRequired = defineLintRule("forge-ui-interaction-filter-group-required", {
  meta: {
    type: "problem",
    docs: { description: "A filter chip sits in a `Filter.Group`, which is the element carrying the radiogroup and its name." }
  },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        if (openingTag(node) !== "Filter.Item") return;
        if (enclosingFilterTag(node) !== "Filter") return;
        report("`<Filter.Item>` outside a `<Filter.Group>` \u2014 the chips are loose radios named by nothing", node.loc);
      }
    };
  }
});

// src/tooling/lint/rules/interaction-focus-visible.ts
var BARE_FOCUS = /(?<![\w-])focus:(?=[a-z[])[a-z0-9#%[\]/.-]+/g;
var interactionFocusVisible = defineLintRule("forge-ui-interaction-focus-visible", {
  meta: {
    type: "problem",
    docs: { description: "Focus styling is written with `focus-visible:`, so a pointer press does not paint a focus ring." }
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const hits = /* @__PURE__ */ new Set();
      for (const match of found.text.matchAll(BARE_FOCUS)) hits.add(match[0]);
      for (const hit of hits) report(`\`${hit}\` styles every focus including pointer focus \u2014 use \`focus-visible:\``, found.loc);
    });
  }
});

// src/tooling/lint/rules/loader-no-header-mutation.ts
var MUTATORS = /* @__PURE__ */ new Set(["set", "append", "delete"]);
var FUNCTION = /* @__PURE__ */ new Set(["FunctionExpression", "ArrowFunctionExpression"]);
var isHeadersMember = (node) => node?.type === "MemberExpression" && node.property?.name === "headers";
function headerMutation(call, aliases) {
  const callee = call.callee;
  if (callee.type !== "MemberExpression" || !MUTATORS.has(callee.property?.name ?? "")) return void 0;
  const owner = callee.object;
  const aliased = owner?.type === "Identifier" && aliases.has(owner.name ?? "");
  return isHeadersMember(owner) || aliased ? callee.property?.name : void 0;
}
function headersAliases(id, init) {
  if (id?.type === "Identifier") return isHeadersMember(init) && id.name !== void 0 ? [id.name] : [];
  if (id?.type !== "ObjectPattern") return [];
  return (id.properties ?? []).flatMap(
    (property) => keyName2(property) === "headers" && property.value?.type === "Identifier" && property.value.name !== void 0 ? [property.value.name] : []
  );
}
function keyName2(property) {
  const key = property?.key;
  if (key?.type === "Identifier") return key.name;
  return key?.type === "Literal" && typeof key.value === "string" ? key.value : void 0;
}
function isDefinePage(call) {
  if (call?.type !== "CallExpression") return false;
  const callee = call.callee;
  return callee.type === "Identifier" ? callee.name === "definePage" : callee.property?.name === "definePage";
}
function isDefinitionLoader(property) {
  const definition = property.parent;
  return keyName2(property) === "loader" && definition?.type === "ObjectExpression" && isDefinePage(definition.parent);
}
function boundName(fn) {
  const own = fn.id?.name;
  if (fn.type === "FunctionDeclaration") return own;
  const declarator = fn.parent;
  return declarator?.type === "VariableDeclarator" && declarator.init === fn && declarator.id?.type === "Identifier" ? declarator.id.name : void 0;
}
function insideLoader(node, named2) {
  for (let child = node, current = node.parent; current != null; child = current, current = current.parent) {
    if (FUNCTION.has(child.type) || child.type === "FunctionDeclaration") {
      const name = boundName(child);
      if (name !== void 0 && named2.has(name)) return true;
    }
    if (current.type !== "Property" || !FUNCTION.has(child.type)) continue;
    const property = current;
    if (property.value === child && isDefinitionLoader(property)) return true;
  }
  return false;
}
var loaderNoHeaderMutation = defineLintRule("forge-loader-no-header-mutation", {
  meta: {
    type: "problem",
    docs: {
      description: "A loader returns data; per-page headers belong in the definition's `headers` and `cache`, security headers in middleware."
    }
  },
  create(_context, report) {
    const aliases = /* @__PURE__ */ new Set();
    const named2 = /* @__PURE__ */ new Set();
    const calls = [];
    return {
      Property(node) {
        const property = node;
        if (property.value?.type === "Identifier" && property.value.name !== void 0 && isDefinitionLoader(property))
          named2.add(property.value.name);
      },
      VariableDeclarator(node) {
        const declarator = node;
        for (const name of headersAliases(declarator.id, declarator.init)) aliases.add(name);
      },
      CallExpression(node) {
        calls.push(node);
      },
      "Program:exit"() {
        for (const node of calls) {
          const method = headerMutation(node, aliases);
          if (method === void 0 || !insideLoader(node, named2)) continue;
          report(
            `\`.headers.${method}(\u2026)\` inside a \`definePage\` loader \u2014 declare the header in the page's \`headers\` or \`cache\`, or set it in \`app.use\` middleware.`,
            node.loc
          );
        }
      }
    };
  }
});

// src/tooling/lint/rules/no-inline-style.ts
var noInlineStyle = defineLintRule("forge-ui-no-inline-style", {
  meta: { type: "problem", docs: { description: "A visual rule is expressed as a class; the renderer drops an inline `style` attribute." } },
  create(_context, report) {
    return {
      JSXAttribute(node) {
        if (node.name?.name !== "style") return;
        report("`style=` attribute \u2014 the renderer drops it; express the rule as a class", node.loc);
      }
    };
  }
});

// src/tooling/lint/rules/no-nested-card.ts
var noNestedCard = defineLintRule("forge-ui-no-nested-card", {
  meta: { type: "problem", docs: { description: "A card is not nested inside another card's content, where the two borders compound." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node) {
        if (openingTag(node) !== "Card.Content") return;
        const element = enclosingElement(node);
        if (element === void 0 || !containsTag(element, (tag) => tag === "Card")) return;
        report("`<Card>` nested inside `<Card.Content>` \u2014 the borders compound rather than nest", node.loc);
      }
    };
  }
});

// src/tooling/lint/rules/optional-prop-undefined.ts
function admitsUndefined(annotation) {
  if (annotation === void 0) return true;
  if (annotation.type === "TSUndefinedKeyword" || annotation.type === "TSAnyKeyword" || annotation.type === "TSUnknownKeyword") return true;
  if (annotation.type !== "TSUnionType") return false;
  return (annotation.types ?? []).some((member) => admitsUndefined(member));
}
var optionalPropUndefined = defineLintRule("forge-ui-optional-prop-undefined", {
  meta: {
    type: "problem",
    docs: {
      description: "Under `exactOptionalPropertyTypes`, a bare `?:` forces a consumer into a guard-form spread that `jsx-a11y` cannot read."
    }
  },
  create(_context, report) {
    return {
      TSPropertySignature(node) {
        const property = node;
        if (property.optional !== true) return;
        if (admitsUndefined(property.typeAnnotation?.typeAnnotation)) return;
        const name = property.key?.name ?? "this property";
        report(`\`${name}?:\` omits \`| undefined\` \u2014 a consumer must then spread it conditionally, which no a11y rule can see through`, node.loc);
      }
    };
  }
});

// src/tooling/lint/rules/peer-from-sibling.ts
var JSX_CONTAINER = /* @__PURE__ */ new Set(["JSXElement", "JSXFragment"]);
var PASS_THROUGH = /* @__PURE__ */ new Set(["JSXExpressionContainer", "LogicalExpression", "ConditionalExpression"]);
var usesPeerVariant = (text) => text.split(/\s+/).some(
  (token) => token.split(":").slice(0, -1).some((variant) => variant.startsWith("peer-"))
);
var marksPeer = (text) => text.split(/\s+/).some((token) => token === "peer" || token.startsWith("peer/"));
function siblingOpenings(node, out = []) {
  if (node.type === "JSXElement") {
    const opening = node.openingElement;
    if (opening !== void 0) out.push(opening);
    return out;
  }
  if (node.type === "JSXText") return out;
  for (const child of childrenOf(node)) siblingOpenings(child, out);
  return out;
}
function placeInParent(element) {
  let self = element;
  let parent = element.parent ?? void 0;
  while (parent !== void 0 && PASS_THROUGH.has(parent.type)) {
    self = parent;
    parent = parent.parent ?? void 0;
  }
  return parent !== void 0 && JSX_CONTAINER.has(parent.type) ? { self, parent } : void 0;
}
var peerFromSibling = defineLintRule("forge-ui-peer-from-sibling", {
  meta: {
    type: "problem",
    docs: { description: "`peer-*` compiles to a general-sibling combinator, so it matches only an element whose earlier sibling carries `peer`." }
  },
  create(_context, report) {
    const classOf = /* @__PURE__ */ new Map();
    const visitor = classExpressionVisitor((found) => {
      if (found.node.type !== "JSXAttribute" || found.node.parent == null) return;
      const opening = found.node.parent;
      classOf.set(opening, `${classOf.get(opening) ?? ""} ${found.text}`);
    });
    return {
      ...visitor,
      "Program:exit"() {
        for (const [opening, text] of classOf) {
          if (!usesPeerVariant(text) || opening.parent == null) continue;
          const place = placeInParent(opening.parent);
          if (place === void 0) continue;
          const siblings = (place.parent.children ?? []).filter((child) => child !== place.parent.openingElement);
          const earlier = siblings.slice(0, Math.max(0, siblings.indexOf(place.self)));
          if (earlier.flatMap((sibling) => siblingOpenings(sibling)).some((candidate) => marksPeer(classOf.get(candidate) ?? ""))) continue;
          report(
            "`peer-*` on an element with no earlier sibling marked `peer` \u2014 it matches nothing; key off a `data-slot`-anchored selector or `group-*` instead.",
            opening.loc
          );
        }
      }
    };
  }
});

// src/tooling/lint/rules/platform-entry-motion.ts
var CLASS_LIST_METHODS = /* @__PURE__ */ new Set(["add", "remove", "toggle"]);
var nameOf2 = (node) => node?.type === "Identifier" || node?.type === "JSXIdentifier" ? node.name : void 0;
function isClassListCall(node) {
  if (node.type !== "CallExpression") return false;
  const callee = node.callee;
  if (callee.type !== "MemberExpression") return false;
  const method = nameOf2(callee.property);
  if (method === void 0 || !CLASS_LIST_METHODS.has(method)) return false;
  const owner = callee.object;
  return owner.type === "MemberExpression" && nameOf2(owner.property) === "classList";
}
var FRAME = "requestAnimationFrame";
function isFrameCall(node) {
  if (node.type !== "CallExpression") return false;
  const callee = node.callee;
  if (nameOf2(callee) === FRAME) return true;
  return callee.type === "MemberExpression" && nameOf2(callee.property) === FRAME;
}
var platformEntryMotion = defineLintRule("forge-ui-platform-entry-motion", {
  meta: {
    type: "problem",
    docs: { description: "An entry transition is declared with `@starting-style`, not started by adding a class on the next frame." }
  },
  create(_context, report) {
    const reported = /* @__PURE__ */ new Set();
    return {
      CallExpression(node) {
        if (!isClassListCall(node)) return;
        for (let current = node.parent ?? void 0; current !== void 0; current = current.parent ?? void 0) {
          if (!isFrameCall(current)) continue;
          if (reported.has(current)) return;
          reported.add(current);
          report(
            "a class added inside `requestAnimationFrame` to start an entry transition \u2014 declare it with `@starting-style` and `transition-behavior: allow-discrete`",
            node.loc
          );
          return;
        }
      }
    };
  }
});

// src/tooling/lint/rules/platform-logical-spacing.ts
var PHYSICAL_UTILITY = /(?<![\w-])(?:[a-z][a-z0-9-]*:)*-?(?:[mp][lr]-[a-z0-9./[\]()%-]+|(?:border|rounded)-[lr](?![a-z])[a-z0-9./[\]()%-]*|text-(?:left|right))(?![\w])/g;
var UTILITY_SWAP = [
  [/^ml-/, "ms-"],
  [/^mr-/, "me-"],
  [/^pl-/, "ps-"],
  [/^pr-/, "pe-"],
  [/^border-l\b/, "border-s"],
  [/^border-r\b/, "border-e"],
  [/^rounded-l\b/, "rounded-s"],
  [/^rounded-r\b/, "rounded-e"],
  [/^text-left$/, "text-start"],
  [/^text-right$/, "text-end"]
];
function logicalUtility(token) {
  const variants = token.slice(0, token.lastIndexOf(":") + 1);
  const signed = token.slice(variants.length);
  const sign = signed.startsWith("-") ? "-" : "";
  const base = signed.slice(sign.length);
  for (const [physical, logical] of UTILITY_SWAP) {
    if (physical.test(base)) return `${variants}${sign}${base.replace(physical, logical)}`;
  }
  return token;
}
var platformLogicalSpacing = defineLintRule("forge-ui-platform-logical-spacing", {
  meta: {
    type: "problem",
    docs: { description: "Inline-axis spacing is written logically, so the layout mirrors with the writing mode instead of staying left-handed." }
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const hits = /* @__PURE__ */ new Set();
      for (const match of found.text.matchAll(PHYSICAL_UTILITY)) hits.add(match[0]);
      for (const hit of hits) report(`physical utility \`${hit}\` \u2014 use \`${logicalUtility(hit)}\``, found.loc);
    });
  }
});

// src/tooling/lint/rules/platform-text-balance.ts
var HEADING_SIZE = /(?<![\w-])text-[2-9]xl(?![\w-])/;
var BALANCED = /(?<![\w-])text-balance(?![\w-])/;
var platformTextBalance = defineLintRule("forge-ui-platform-text-balance", {
  meta: {
    type: "problem",
    docs: {
      description: "A display-sized heading balances its line breaks with `text-wrap: balance` rather than breaking wherever the width lands."
    }
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const heading = HEADING_SIZE.exec(found.text);
      if (heading === null || BALANCED.test(found.text)) return;
      report(`\`${heading[0]}\` heading with no \`text-balance\` \u2014 balance the line breaks with \`text-wrap: balance\``, found.loc);
    });
  }
});

// src/tooling/lint/rules/platform-text-pretty.ts
var PROSE_CLASS = /(?<![\w-])(?:prose|max-w-prose|leading-relaxed)(?![\w-])/;
var PRETTY = /(?<![\w-])text-pretty(?![\w-])/;
var platformTextPretty = defineLintRule("forge-ui-platform-text-pretty", {
  meta: {
    type: "problem",
    docs: { description: "A run of prose avoids the orphan with `text-wrap: pretty` rather than leaving the last line to the browser." }
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const prose = PROSE_CLASS.exec(found.text);
      if (prose === null || PRETTY.test(found.text) || HEADING_SIZE.test(found.text) || BALANCED.test(found.text)) return;
      report(`\`${prose[0]}\` prose with no \`text-pretty\` \u2014 avoid the orphan with \`text-wrap: pretty\``, found.loc);
    });
  }
});

// src/tooling/lint/rules/reduced-motion.ts
var SETTLED = /* @__PURE__ */ new Set(["animate-none", "transition-none"]);
var GATED = /(?<![\w-])motion-(?:safe|reduce):/;
function readUtility(token) {
  return token.slice(token.lastIndexOf(":") + 1);
}
function readMotionFamily(utility) {
  if (utility.startsWith("animate-")) return "animate";
  return utility.startsWith("transition") ? "transition" : void 0;
}
var reducedMotion = defineLintRule("forge-ui-reduced-motion", {
  meta: {
    type: "problem",
    docs: { description: "Authored motion is written inside `motion-safe:`, with `motion-reduce:` given the settled state or an opacity fade." }
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const tokens = found.text.split(/\s+/);
      const gates = tokens.filter((token) => GATED.test(token));
      const gated = { transition: gates.length > 0, animate: gates.some((token) => readMotionFamily(readUtility(token)) === "animate") };
      const hits = /* @__PURE__ */ new Set();
      for (const token of tokens) {
        const utility = readUtility(token);
        const family = readMotionFamily(utility);
        if (family !== void 0 && !SETTLED.has(utility) && !gated[family]) hits.add(token);
      }
      for (const hit of hits) {
        report(
          `\`${hit}\` runs whatever the reader has asked for \u2014 author it inside \`motion-safe:\` and give \`motion-reduce:\` either the settled state or an opacity fade`,
          found.loc
        );
      }
    });
  }
});

// src/tooling/lint/rules/spacing-scale-only.ts
var ROOTS2 = new Set(SPACING_ROOTS);
var ARBITRARY = /(?<![\w-])(?:[a-z][a-z0-9-]*:)*(-?)([a-z][a-z0-9-]*)-\[([^\]\s]+)\]/g;
var LENGTH = /^(-?\d+(?:\.\d+)?)(px|rem)$/;
var PIXELS_PER_REM = 16;
var unitPx = (() => {
  const unit = LENGTH.exec(SPACING_UNIT);
  if (unit === null) return Number.NaN;
  return Number(unit[1]) * (unit[2] === "rem" ? PIXELS_PER_REM : 1);
})();
var STEPS = new Set(SPACING_STEPS);
function stepFor(value) {
  const length = LENGTH.exec(value);
  if (length === null || Number.isNaN(unitPx)) return void 0;
  const pixels = Number(length[1]) * (length[2] === "rem" ? PIXELS_PER_REM : 1);
  if (pixels === 0) return { step: "0", negative: false };
  if (Math.abs(pixels) === 1) return { step: "px", negative: pixels < 0 };
  const multiple = Math.abs(pixels) / unitPx;
  return STEPS.has(String(multiple)) ? { step: String(multiple), negative: pixels < 0 } : void 0;
}
var spacingScaleOnly = defineLintRule("forge-ui-spacing-scale-only", {
  meta: {
    type: "problem",
    docs: { description: "Spacing comes from the scale the design system declares, so one edit to `--spacing` moves the whole layout." }
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const hits = /* @__PURE__ */ new Set();
      for (const match of found.text.matchAll(ARBITRARY)) {
        const [, sign = "", root = "", value = ""] = match;
        if (!ROOTS2.has(root)) continue;
        const matched = stepFor(value);
        if (matched === void 0) continue;
        const negative = sign === "-" !== matched.negative;
        hits.add(`${sign}${root}-[${value}]|${negative ? "-" : ""}${root}-${matched.step}`);
      }
      for (const hit of hits) {
        const [written = "", scale = ""] = hit.split("|");
        report(`arbitrary value \`${written}\` where the scale states \`${scale}\``, found.loc);
      }
    });
  }
});

// src/tooling/lint/rules/sql-text.ts
var LEADING_NOISE = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/;
var isBareSql = (tag) => tag?.type === "Identifier" && tag.name === "sql";
function trackSqlTag() {
  const aliases = /* @__PURE__ */ new Set(["sql"]);
  const namespaces = /* @__PURE__ */ new Set();
  const isSqlTag = (tag) => {
    if (tag?.type === "Identifier") return aliases.has(tag.name ?? "");
    const member = tag;
    if (tag?.type !== "MemberExpression" || member?.computed === true || member?.property?.name !== "sql") return false;
    return member.object?.type === "Identifier" && namespaces.has(member.object.name ?? "");
  };
  return {
    ImportDeclaration(node) {
      for (const specifier of node.specifiers ?? []) {
        const local = specifier.local?.name;
        if (local === void 0) continue;
        const imported = specifier.imported?.name ?? specifier.imported?.value;
        if (specifier.type === "ImportSpecifier" && imported === "sql") aliases.add(local);
        if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(local);
      }
    },
    VariableDeclarator(node) {
      const { id, init } = node;
      if (id?.type === "Identifier" && id.name !== void 0 && isSqlTag(init)) aliases.add(id.name);
    },
    isSqlTag
  };
}
function sqlTemplateText(node, isSqlTag = isBareSql) {
  const tagged = node;
  if (!isSqlTag(tagged.tag)) return void 0;
  return tagged.quasi.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("?").replace(LEADING_NOISE, "");
}
var STATEMENT_KEYWORD = /^(SELECT|INSERT|REPLACE|UPDATE|DELETE|VALUES)\b/i;
var PROSE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
var TRIGGER_OPEN = /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i;
function sqlStatements(sql) {
  const blanked = sql.replace(PROSE, (match) => " ".repeat(match.length));
  const statements = [];
  let statementStart = 0;
  let pieceStart = 0;
  let trigger = false;
  for (let at = 0; at <= blanked.length; at += 1) {
    if (at < blanked.length && blanked[at] !== ";") continue;
    if (!trigger && pieceStart === statementStart) trigger = TRIGGER_OPEN.test(blanked.slice(statementStart, at));
    const closesTrigger = /^\s*END\s*$/i.test(blanked.slice(pieceStart, at));
    pieceStart = at + 1;
    if (trigger && !closesTrigger && at < blanked.length) continue;
    trigger = false;
    const statement = sql.slice(statementStart, at).replace(LEADING_NOISE, "");
    if (statement.trim() !== "") statements.push(statement);
    statementStart = pieceStart;
  }
  return statements;
}
var AFTER_CTE_PART = /^\s*(,|AS\b)/i;
function sqlStatementVerb(sql) {
  const text = sql.replace(PROSE, (match) => " ".repeat(match.length));
  if (!/^WITH\b/i.test(text)) return /^(\w+)/.exec(text)?.[1]?.toUpperCase();
  let depth = 0;
  for (let i = 4; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    if (text[i] !== ")") continue;
    depth -= 1;
    if (depth > 0) continue;
    const rest = text.slice(i + 1);
    if (!AFTER_CTE_PART.test(rest)) return STATEMENT_KEYWORD.exec(rest.trimStart())?.[1]?.toUpperCase();
  }
  return void 0;
}

// src/tooling/lint/rules/sql-delete-authorized.ts
var AUTHORIZATION = /^\s*row-removal-authorized-by:\s*\S/;
var sqlDeleteAuthorized = defineLintRule("forge-sql-delete-authorised", {
  meta: {
    type: "problem",
    docs: {
      description: "An application DELETE removes rows for good, so each one names who authorized it on the line before the `sql` fragment that runs it."
    }
  },
  create(context, report) {
    const authorizedLines = new Set(
      (context.sourceCode.getAllComments?.() ?? []).filter((comment) => comment.type === "Line" && AUTHORIZATION.test(comment.value)).map((comment) => comment.loc.end.line)
    );
    const tag = trackSqlTag();
    return {
      ImportDeclaration: tag.ImportDeclaration,
      VariableDeclarator: tag.VariableDeclarator,
      TaggedTemplateExpression(node) {
        const text = sqlTemplateText(node, tag.isSqlTag);
        if (text === void 0 || !sqlStatements(text).some((statement) => sqlStatementVerb(statement) === "DELETE")) return;
        if (authorizedLines.has(node.loc.start.line - 1)) return;
        report(
          "a `sql` DELETE removes rows for good \u2014 say who authorized it in a `// row-removal-authorized-by: <who or why>` comment on the line before the fragment.",
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/sql-explicit-transaction.ts
var TRANSACTION_KEYWORD = /^(BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/i;
var sqlExplicitTransaction = defineLintRule("forge-sql-explicit-transaction", {
  meta: {
    type: "problem",
    docs: {
      description: "D1 runs every statement inside an implicit transaction and refuses a nested one, so a runtime `sql` fragment never opens or closes a transaction \u2014 `batch()` is the boundary."
    }
  },
  create(_context, report) {
    const tag = trackSqlTag();
    return {
      ImportDeclaration: tag.ImportDeclaration,
      VariableDeclarator: tag.VariableDeclarator,
      TaggedTemplateExpression(node) {
        const text = sqlTemplateText(node, tag.isSqlTag);
        const keyword = sqlStatements(text ?? "").map((statement) => TRANSACTION_KEYWORD.exec(statement)?.[1]?.toUpperCase()).find((found) => found !== void 0);
        if (keyword === void 0) return;
        report(
          `\`sql\`${keyword} \u2026\`\` opens an explicit transaction, which D1 refuses inside the implicit one it already holds \u2014 put the statements in one \`batch()\` instead.`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/sql-in-loop.ts
var D1_CALL = /* @__PURE__ */ new Set(["query", "queryOne", "execute", "batch"]);
var LOOP = /* @__PURE__ */ new Set(["ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "DoWhileStatement"]);
var FUNCTION2 = /* @__PURE__ */ new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
var PER_ITEM = /* @__PURE__ */ new Set([
  "map",
  "flatMap",
  "forEach",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "reduce",
  "reduceRight"
]);
function methodOf(call) {
  const callee = call.callee;
  return callee?.type === "MemberExpression" ? callee.property?.name : void 0;
}
function isPerItemCallback(host, fn) {
  if (host?.type !== "CallExpression" || host.callee === fn) return false;
  const method = methodOf(host);
  if (PER_ITEM.has(method ?? "")) return true;
  const owner = host.callee.object;
  return method === "from" && owner?.name === "Array" && host.arguments[1] === fn;
}
function repeatingScope(call) {
  for (let child = call, current = call.parent; current != null; child = current, current = current.parent) {
    if (LOOP.has(current.type)) {
      const once = child === current.init || child === current.right;
      return once ? void 0 : "loop";
    }
    if (!FUNCTION2.has(current.type)) continue;
    return isPerItemCallback(current.parent, current) ? "callback" : void 0;
  }
  return void 0;
}
var sqlInLoop = defineLintRule("forge-sql-in-loop", {
  meta: {
    type: "problem",
    docs: {
      description: "A D1 call per item is the N+1 shape: each one is a round trip and counts toward the invocation's query cap, so the items' keys go to one `json_each` statement or a `createRowLoader` instead."
    }
  },
  create(_context, report) {
    return {
      CallExpression(node) {
        const method = methodOf(node);
        if (method === void 0 || !D1_CALL.has(method)) return;
        const scope = repeatingScope(node);
        if (scope === void 0) return;
        report(
          `\`.${method}(\u2026)\` runs once per item ${scope === "loop" ? "of a loop" : "of a per-item callback"} \u2014 read every key in one statement through \`json_each\`, or load them through \`createRowLoader\`.`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/sql-tag-called-directly.ts
var INVOKERS = /* @__PURE__ */ new Set(["call", "apply", "bind"]);
function invokedTag(callee) {
  const member = callee;
  if (callee.type !== "MemberExpression" || member.computed === true || !INVOKERS.has(member.property?.name ?? "")) return void 0;
  return member.object;
}
var sqlTagCalledDirectly = defineLintRule("forge-sql-tag-called-directly", {
  meta: {
    type: "problem",
    docs: {
      description: "`sql` called as a function takes its statement text from the caller rather than from a template literal, so every downstream call site trusts text nothing bound \u2014 map a choice onto fixed fragments instead."
    }
  },
  create(_context, report) {
    const tag = trackSqlTag();
    return {
      ImportDeclaration: tag.ImportDeclaration,
      VariableDeclarator: tag.VariableDeclarator,
      CallExpression(node) {
        const { callee } = node;
        if (!tag.isSqlTag(callee) && !tag.isSqlTag(invokedTag(callee))) return;
        report(
          "`sql(\u2026)` called as a function builds a fragment from caller text that no `?` binds \u2014 write the statement as a `sql`\u2026`` template, and map a column or direction onto fixed fragments.",
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/suite-nesting.ts
var MAX_DEPTH = 2;
function calleePath(callee) {
  const path = [];
  let current = callee;
  while (current !== void 0) {
    if (current.type === "CallExpression") current = current.callee;
    else if (current.type === "MemberExpression") {
      path.unshift(current.property?.name ?? "");
      current = current.object;
    } else {
      if (current.type === "Identifier") path.unshift(current.name ?? "");
      return path;
    }
  }
  return path;
}
function opensSuite(node) {
  if (node.type !== "CallExpression") return false;
  if (node.parent?.type === "CallExpression" && node.parent.callee === node) return false;
  const [root, member] = calleePath(node.callee);
  return root === "describe" || root === "test" && member === "describe";
}
var suiteNesting = defineLintRule("libs-testing-suite-nesting", {
  meta: {
    type: "suggestion",
    docs: { description: "A suite nests at most two levels deep, since deeper nesting costs more readability than the grouping buys." }
  },
  create(_context, report) {
    return {
      CallExpression(node) {
        if (!opensSuite(node)) return;
        let depth = 1;
        for (let current = node.parent; current != null; current = current.parent) if (opensSuite(current)) depth += 1;
        if (depth <= MAX_DEPTH) return;
        report(
          `\`describe\` nested ${depth} levels deep \u2014 lift the inner group to its own top-level \`describe\`, or fold its name into the cases.`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/suppression-needs-reason.ts
var named = (directive) => directive.value === "" ? "every rule" : `\`${directive.value}\``;
var suppresses = (directive) => directive.type.startsWith("disable");
var suppressionNeedsReason = defineLintRule("forge-suppression-needs-reason", {
  meta: {
    type: "problem",
    docs: {
      description: "Every `oxlint-disable` directive names the rules it suppresses and states why, so a suppression can be judged rather than only counted."
    }
  },
  create(context, report) {
    return {
      Program() {
        for (const directive of context.sourceCode.getDisableDirectives().directives) {
          if (suppresses(directive) && directive.value.trim() === "") {
            report(
              `\`oxlint-${directive.type}\` names no rule, so it suppresses every rule \u2014 name the rules it is for, so nothing else is silenced with them.`,
              { node: directive.node }
            );
          }
          if (directive.justification.trim() !== "") continue;
          report(
            `\`oxlint-${directive.type}\` for ${named(directive)} with no reason \u2014 append \` -- <why>\`, so the next reader can judge the suppression rather than only count it.`,
            { node: directive.node }
          );
        }
      }
    };
  }
});

// src/tooling/lint/rules/type-import-external.ts
var DECLARED = /* @__PURE__ */ new Set(["TSInterfaceDeclaration", "TSTypeAliasDeclaration"]);
var kindOf = (type) => type === "TSInterfaceDeclaration" ? "interface" : "type";
var typeImportExternal = defineLintRule("forge-type-import-external", {
  meta: {
    type: "problem",
    docs: {
      description: "A namespace's exported types are declared in one `types.ts` per directory, so a shape can be found from its name rather than from the file that happens to use it."
    }
  },
  create(_context, report) {
    const declaredTypes = /* @__PURE__ */ new Map();
    const listed = [];
    const refuse = (type, name, loc) => report(
      `\`export ${kindOf(type)} ${name}\` is declared outside \`types.ts\` \u2014 move it to the \`types.ts\` beside this file and import it with its own \`import type\` line.`,
      loc
    );
    const recordDeclared = (node) => {
      const name = node.id?.name;
      if (name !== void 0 && node.parent?.type !== "ExportNamedDeclaration") declaredTypes.set(name, node.type);
    };
    return {
      TSInterfaceDeclaration: recordDeclared,
      TSTypeAliasDeclaration: recordDeclared,
      ExportNamedDeclaration(node) {
        const exported = node;
        const declaration = exported.declaration;
        if (declaration !== void 0 && declaration !== null) {
          if (DECLARED.has(declaration.type)) refuse(declaration.type, declaration.id?.name ?? "this type", node.loc);
          return;
        }
        if (exported.source != null) return;
        for (const specifier of exported.specifiers ?? []) {
          const name = specifier.local?.name;
          if (name !== void 0) listed.push({ name, loc: node.loc });
        }
      },
      "Program:exit"() {
        for (const { name, loc } of listed) {
          const type = declaredTypes.get(name);
          if (type !== void 0) refuse(type, name, loc);
        }
      }
    };
  }
});

// src/tooling/lint/rules/type-import-separation.ts
var typeImportSeparation = defineLintRule("forge-type-import-separation", {
  meta: {
    type: "problem",
    docs: {
      description: "A type is imported on its own `import type` line, so what a file needs at runtime is legible from the import block alone."
    }
  },
  create(_context, report) {
    return {
      ImportDeclaration(node) {
        const statement = node;
        if (statement.importKind === "type") return;
        const inline = (statement.specifiers ?? []).filter((specifier) => specifier.importKind === "type");
        if (inline.length === 0) return;
        const named2 = inline.map((specifier) => `\`${specifier.local?.name ?? "?"}\``).join(", ");
        report(
          `${named2} rides in on a value import as an inline \`type\` specifier \u2014 give the type its own \`import type { \u2026 }\` line, so what this file needs at runtime is legible from the import block alone.`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/rules/vouched-message-env-key.ts
var ENV_KEY = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;
function literalText(node) {
  if (node?.type === "Literal") {
    const { value } = node;
    return typeof value === "string" ? value : void 0;
  }
  if (node?.type === "TemplateLiteral") return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(" ");
  return void 0;
}
var CHECK = "createVouchedCheck";
var vouchedMessageEnvKey = defineLintRule("forge-vouched-message-env-key", {
  meta: {
    type: "problem",
    docs: {
      description: "A `createVouchedCheck` message names the requirement, not the env key that supplies the value: which key that is belongs to the consuming app, and the `<field>:` prefix already locates it."
    }
  },
  create(_context, report) {
    const names = /* @__PURE__ */ new Set([CHECK]);
    const namespaces = /* @__PURE__ */ new Set();
    const namesCheck = (callee) => {
      if (callee?.type === "Identifier") return names.has(callee.name ?? "");
      const member = callee;
      if (member?.type !== "MemberExpression" || member.computed === true || member.property?.name !== CHECK) return false;
      return member.object?.type === "Identifier" && namespaces.has(member.object.name ?? "");
    };
    return {
      ImportDeclaration(node) {
        for (const specifier of node.specifiers ?? []) {
          const local = specifier.local?.name;
          if (local === void 0) continue;
          const imported = specifier.imported?.name ?? specifier.imported?.value;
          if (specifier.type === "ImportSpecifier" && imported === CHECK) names.add(local);
          if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(local);
        }
      },
      CallExpression(node) {
        const { callee, arguments: args } = node;
        if (!namesCheck(callee)) return;
        const key = ENV_KEY.exec(literalText(args?.[1]) ?? "")?.[0];
        if (key === void 0) return;
        report(
          `\`createVouchedCheck\` message names \`${key}\`, an env key \u2014 name the requirement, since the consuming app picks the key and the \`<field>:\` prefix already locates it`,
          node.loc
        );
      }
    };
  }
});

// src/tooling/lint/plugin.ts
var lintPlugin = {
  meta: { name: "forge" },
  rules: {
    "a11y-aria-beside-data": a11yAriaBesideData,
    "a11y-heading-size-by-class": a11yHeadingSizeByClass,
    "a11y-label-association": a11yLabelAssociation,
    "a11y-live-politeness": a11yLivePoliteness,
    "a11y-no-aria-readonly-on-button": a11yNoAriaReadonlyOnButton,
    "a11y-one-live-region": a11yOneLiveRegion,
    "a11y-state-attrs-source": a11yStateAttrsSource,
    "catalog-wrong-raw-input": catalogWrongRawInput,
    "catalog-wrong-unbound-input": catalogWrongUnboundInput,
    "color-theme-no-raw-utility": colorThemeNoRawUtility,
    "color-token-only": colorTokenOnly,
    "control-one-barrel": controlOneBarrel,
    "data-slot-before-spread": dataSlotBeforeSpread,
    "exact-markup-assertion": exactMarkupAssertion,
    "focus-ring": focusRing,
    "form-scope-consistent": formScopeConsistent,
    "icon-shape-no-size": iconShapeNoSize,
    "interaction-filter-collapses": interactionFilterCollapses,
    "interaction-filter-group-required": interactionFilterGroupRequired,
    "interaction-focus-visible": interactionFocusVisible,
    "loader-no-header-mutation": loaderNoHeaderMutation,
    "no-inline-style": noInlineStyle,
    "no-nested-card": noNestedCard,
    "optional-prop-undefined": optionalPropUndefined,
    "peer-from-sibling": peerFromSibling,
    "platform-entry-motion": platformEntryMotion,
    "platform-logical-spacing": platformLogicalSpacing,
    "platform-text-balance": platformTextBalance,
    "platform-text-pretty": platformTextPretty,
    "reduced-motion": reducedMotion,
    "spacing-scale-only": spacingScaleOnly,
    "sql-delete-authorized": sqlDeleteAuthorized,
    "sql-explicit-transaction": sqlExplicitTransaction,
    "sql-in-loop": sqlInLoop,
    "sql-tag-called-directly": sqlTagCalledDirectly,
    "suite-nesting": suiteNesting,
    "suppression-needs-reason": suppressionNeedsReason,
    "type-import-external": typeImportExternal,
    "type-import-separation": typeImportSeparation,
    "vouched-message-env-key": vouchedMessageEnvKey
  }
};
var plugin_default = lintPlugin;
export {
  MODERN_CSS_CITED_RULES,
  MODERN_CSS_RULES,
  plugin_default as default,
  getModernCssRule,
  lintPlugin
};
