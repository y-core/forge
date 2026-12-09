import {
  BIND_ATTR_ATTR,
  BIND_TEXT_ATTR,
  ENUMERATED_BOUND_ATTRS,
  isBindAttrRefused,
  isBoundScriptUrl,
  parseBindAttr,
  sanitizeBindAttrValue,
} from "../contracts/bind-contract";
import { spellBoundValue } from "./bind";
import { queryAcross } from "./dom";
import { createEffect } from "./signal";
import type { SignalRecord } from "./types";
import type { BindTextOptions } from "./types";

function resolve<T extends Record<string, unknown>>(signals: SignalRecord<T>, field: string, attr: string) {
  const signal = Object.hasOwn(signals, field) ? signals[field as keyof T] : undefined;
  if (signal === undefined) console.warn(`[${attr}] "${field}" names no signal in this scope`);
  return signal;
}

function bindEach(root: HTMLElement, attr: string, bind: (el: HTMLElement, value: string) => (() => void) | undefined): () => void {
  const disposers: Array<() => void> = [];
  for (const el of queryAcross<HTMLElement>(root, `[${attr}]`)) {
    const dispose = bind(el, el.getAttribute(attr) ?? "");
    if (dispose) disposers.push(dispose);
  }
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Binds every `[data-bind-text]` under `root` to the signal it names, and returns a disposer. @public */
export function bindText<T extends Record<string, unknown>>(
  root: HTMLElement,
  signals: SignalRecord<T>,
  options: BindTextOptions = {},
): () => void {
  const format = options.format ?? spellBoundValue;
  return bindEach(root, BIND_TEXT_ATTR, (el, field) => {
    const signal = resolve(signals, field, BIND_TEXT_ATTR);
    if (signal === undefined) return undefined;
    return createEffect(() => {
      const next = format(signal.value);
      // Guarded rather than assigned unconditionally: writing `textContent` replaces the node even
      // when the string is identical, which collapses any selection the reader had inside it.
      if (el.textContent !== next) el.textContent = next;
    });
  });
}

function spellBoundBoolean(attribute: string, value: boolean): string | undefined {
  const lower = attribute.toLowerCase();
  if (lower.startsWith("aria-")) return String(value);
  const spelling = ENUMERATED_BOUND_ATTRS.get(lower);
  return spelling?.[value ? 0 : 1];
}

const ANIMATION_ELEMENTS: ReadonlySet<string> = new Set(["set", "animate"]);
const ANIMATION_VALUE_ATTRS: ReadonlySet<string> = new Set(["to", "from", "values"]);
const ANIMATED_URL_ATTRS: ReadonlySet<string> = new Set(["href", "xlink:href"]);

function isAnimationElement(el: Element): boolean {
  return ANIMATION_ELEMENTS.has(el.localName.toLowerCase());
}

function animatesUrl(el: Element): boolean {
  // The renderer's rule for `<set>`/`<animate>` (`src/render/jsx/render-to-string.ts`): a value the
  // element animates into `href` is a URL, and an element naming no target is judged as if it named one.
  const targets = el
    .getAttributeNames()
    .filter((name) => name.toLowerCase() === "attributename")
    .map((name) => (el.getAttribute(name) ?? "").trim().toLowerCase());
  return targets.length === 0 || targets.some((target) => ANIMATED_URL_ATTRS.has(target));
}

function sanitizeBoundValue(el: Element, attribute: string, value: string): string {
  const lower = attribute.toLowerCase();
  if (!isAnimationElement(el) || !ANIMATION_VALUE_ATTRS.has(lower) || !animatesUrl(el)) return sanitizeBindAttrValue(attribute, value);
  const sanitize = (part: string): string => sanitizeBindAttrValue("href", part);
  return lower === "values" ? value.split(";").map(sanitize).join(";") : sanitize(value);
}

function acceptsAttributeName(el: Element, name: string): boolean {
  try {
    // Forced to the attribute's own presence it changes nothing, and it validates the name exactly as
    // the `setAttribute` the effect would call, which throws on a name it refuses.
    el.toggleAttribute(name, el.hasAttribute(name));
    return true;
  } catch {
    return false;
  }
}

/** Binds every `[data-bind-attr]` under `root` to the signal it names, and returns a disposer. @public */
export function bindAttr<T extends Record<string, unknown>>(root: HTMLElement, signals: SignalRecord<T>): () => void {
  return bindEach(root, BIND_ATTR_ATTR, (el, spec) => {
    const parsed = parseBindAttr(spec);
    if (parsed === null) {
      console.warn(`[${BIND_ATTR_ATTR}] "${spec}" is not an "attribute:field" pair`);
      return undefined;
    }
    // The renderer judged `to`, `from` and `values` against the target it rendered; a signal that
    // retargets the animation would carry an unjudged value into `href`.
    if (isBindAttrRefused(parsed.attribute) || (isAnimationElement(el) && parsed.attribute.toLowerCase() === "attributename")) {
      console.warn(`[${BIND_ATTR_ATTR}] "${parsed.attribute}" may not be bound to a signal`);
      return undefined;
    }
    if (!acceptsAttributeName(el, parsed.attribute)) {
      console.warn(`[${BIND_ATTR_ATTR}] "${parsed.attribute}" is not an attribute name`);
      return undefined;
    }
    const signal = resolve(signals, parsed.field, BIND_ATTR_ATTR);
    if (signal === undefined) return undefined;
    let warnedScriptUrl = false;
    return createEffect(() => {
      const value = signal.value;
      if (isBoundScriptUrl(parsed.attribute, String(value))) {
        el.removeAttribute(parsed.attribute);
        if (!warnedScriptUrl) console.warn(`[${BIND_ATTR_ATTR}] "${parsed.attribute}" was removed: its bound value is a script URL`);
        warnedScriptUrl = true;
        return;
      }
      const spelled = typeof value === "boolean" ? spellBoundBoolean(parsed.attribute, value) : undefined;
      if (spelled !== undefined) el.setAttribute(parsed.attribute, spelled);
      else if (value === false || value === null || value === undefined) el.removeAttribute(parsed.attribute);
      else el.setAttribute(parsed.attribute, value === true ? "" : sanitizeBoundValue(el, parsed.attribute, String(value)));
    });
  });
}
