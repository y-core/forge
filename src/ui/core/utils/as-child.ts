import { cloneElement, Fragment, isValidElement } from "../../../render/jsx/element";
import type { JSXElement, JSXNode } from "../../../render/jsx/types";
import { createStateAttrs } from "../../contracts/state-attrs";
import { cn } from "./cn";
import { mergeIdRefs } from "./id-refs";
import type { AsChildOptions } from "./types";

const NATIVE_DISABLED_ELEMENTS: readonly string[] = ["button", "fieldset", "input", "optgroup", "option", "select", "textarea"];

const present = (node: JSXNode | undefined): boolean => node !== undefined && node !== null;

const idRefList = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

function definedEntries(candidates: Record<string, unknown>): Record<string, unknown> {
  // `cloneElement` shallow-merges: spreading `{ type: undefined }` onto `<button type="button">`
  // erases the attribute and leaves a button that submits the surrounding form.
  return Object.fromEntries(Object.entries(candidates).filter(([, value]) => value !== undefined));
}

/** Compose a compound's own `data-slot` token with one it inherited through its props, own first. */
export function slotToken(own: string, inherited?: unknown): string {
  return typeof inherited === "string" && inherited ? `${own} ${inherited}` : own;
}

/** What makes an anchor inert without making it unreachable: nowhere to navigate, still a focus stop. @internal */
// `aria-disabled` is advisory on an anchor — the platform follows `href` on Enter regardless — so the
// href is what has to go, and `role`/`tabindex` are what keep the row announced and arrowed onto.
export const INERT_ANCHOR_PROPS = { href: undefined, role: "link", tabindex: 0 } as const;

/** Whether an `asChild` child renders an anchor: an `<a>`, or a component given an `href`. @internal */
export function isAnchorChild(child: JSXElement): boolean {
  return child.type === "a" || (typeof child.type !== "string" && child.props.href !== undefined);
}

/** Merge a compound's own attributes onto a caller-supplied element child. */
export function cloneAsChild(children: JSXNode, options: AsChildOptions): JSXElement {
  // A Fragment passes `isValidElement` but carries no attributes: cloning onto one drops every prop
  // silently, so it is rejected here on behalf of every call site rather than in each of them.
  if (!isValidElement(children) || children.type === Fragment) throw new Error(options.message);

  const rawClass = children.props.class;
  const childClass = typeof rawClass === "string" ? rawClass : undefined;
  const childType = typeof children.type === "string" ? children.type : undefined;
  const isButton = childType === "button";
  const isAnchor = isAnchorChild(children);
  const isComponent = childType === undefined && !isAnchor;
  const takesDisabled = isComponent || (childType !== undefined && NATIVE_DISABLED_ELEMENTS.includes(childType));
  const childSlot = children.props["data-slot"];
  const ariaDisabled = options.props["aria-disabled"];
  const inert = options.disabled === true || ariaDisabled === true || ariaDisabled === "true";

  return cloneElement(children, {
    ...options.props,
    ...definedEntries({
      "aria-describedby": mergeIdRefs(idRefList(children.props["aria-describedby"]), [idRefList(options.props["aria-describedby"])]),
      "aria-labelledby": mergeIdRefs(idRefList(children.props["aria-labelledby"]), [idRefList(options.props["aria-labelledby"])]),
    }),
    ...(takesDisabled
      ? definedEntries({
          disabled: options.disabled,
          ...(isButton || isComponent ? { type: options.type ?? children.props.type ?? (isButton ? "button" : undefined) } : {}),
        })
      : { disabled: undefined, ...(options.disabled ? { "aria-disabled": "true", ...createStateAttrs({ disabled: true }) } : {}) }),
    ...(isAnchor && inert ? INERT_ANCHOR_PROPS : {}),
    ...(present(options.prefix) || present(options.suffix)
      ? { children: [options.prefix ?? null, children.props.children, options.suffix ?? null] }
      : {}),
    class: cn(options.class, childClass),
    "data-slot": typeof childSlot === "string" && childSlot ? slotToken(childSlot, options.slot) : options.slot,
  });
}
