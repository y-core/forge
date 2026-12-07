/** The document a node belongs to, falling back to the ambient one when there is no node to ask. @public */
export function readOwnerDocument(node?: Node | null): Document {
  if (!node) return document;
  // A Document's own `ownerDocument` is null, so identity is checked before delegating — otherwise
  // an iframe's document resolves to the top-level one.
  if (node.nodeType === 9) return node as Document;
  return node.ownerDocument ?? document;
}

/** The window a node belongs to, for timers, `matchMedia` and storage scoped to its own realm. @public */
export function readOwnerWindow(node?: Node | null): Window {
  return readOwnerDocument(node).defaultView ?? window;
}

/** Runs `fn` once every transition on `el` settles, and at once when none is running; the returned call runs it now if it has not run. @public */
export function registerAfterTransitions(el: Element, fn: () => void): () => void {
  let pending = true;
  const settle = () => {
    if (!pending) return;
    pending = false;
    fn();
  };
  // Transitions only: a consumer's infinite `animate-*` never finishes, and would hold `fn` back forever.
  const running = typeof el.getAnimations === "function" ? el.getAnimations().filter((animation) => "transitionProperty" in animation) : [];
  if (running.length === 0) settle();
  else void Promise.allSettled(running.map((animation) => animation.finished)).then(settle);
  return settle;
}

/** Whether an element resolves to right-to-left writing direction. @public */
export function isRtl(el: Element): boolean {
  return readOwnerWindow(el).getComputedStyle(el).direction === "rtl";
}

/** The deeply focused element, descending through open shadow roots that report an active element. @public */
export function readActiveElement(node?: Node | null): Element | null {
  let active = readOwnerDocument(node).activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

/** The element an event originated from, before shadow retargeting rewrote it. @public */
export function readEventTarget(event: Event): EventTarget | null {
  return event.composedPath()[0] ?? event.target;
}

/** Narrows an event target to an element without `instanceof`, so a cross-realm element is accepted. @public */
export function convertToElement(target: EventTarget | null | undefined): HTMLElement | null {
  return (target as Node | null)?.nodeType === 1 ? (target as HTMLElement) : null;
}

/** The shadow host of `node`, or `null` when `node` is not a shadow root. */
function shadowHost(node: Node | null | undefined): Node | null {
  // The nodeType test keeps `HTMLAnchorElement.host` — the URL's host *string* — out of a climb: in
  // a detached subtree `getRootNode()` returns the topmost element, which can be an anchor.
  if (node?.nodeType !== 11) return null;
  return ((node as Partial<ShadowRoot>).host as Node | undefined) ?? null;
}

/** Shadow-safe `closest`, searching each tree in turn and stepping over the boundary to the host. @public */
export function findClosestAcross<E extends Element = HTMLElement>(node: Node | null | undefined, selector: string): E | null {
  let current: Node | null | undefined = node;
  while (current) {
    if (current.nodeType === 1) {
      const hit = (current as Element).closest(selector);
      if (hit) return hit as E;
    }
    current = shadowHost(current) ?? shadowHost(current.getRootNode());
  }
  return null;
}

/** Shadow-safe containment, climbing each `host` in turn where `Node.contains` stops at the boundary. @public */
export function hasDescendant(parent?: Node | null, child?: Node | null): boolean {
  if (!parent || !child) return false;
  let node: Node | null = child;
  while (node) {
    if (parent.contains(node)) return true;
    const host = shadowHost(node.getRootNode());
    if (!host) return false;
    node = host;
  }
  return false;
}

// Split out because discovery costs a `querySelectorAll("*")` per tree while the query itself is one
// native call, so a caller on a per-frame path can hold the list between paints.
/** `root` and every open shadow root at or below it — the expensive half of {@link queryAcross}. @public */
export function findShadowTrees(root: Element | Document | DocumentFragment): Array<Element | Document | DocumentFragment> {
  // Breadth-first over a growing list rather than recursion — a shadow root nested inside a shadow
  // root is just another tree to visit, at any depth.
  const trees: Array<Element | Document | DocumentFragment> = [root];
  for (let i = 0; i < trees.length; i += 1) {
    const tree = trees[i];
    if (!tree) continue;
    for (const el of tree.querySelectorAll<HTMLElement>("*")) {
      if (el.shadowRoot) trees.push(el.shadowRoot);
    }
  }
  return trees;
}

/** Every element matching `selector` across trees a caller already discovered. @public */
export function queryTrees<E extends Element>(trees: readonly (Element | Document | DocumentFragment)[], selector: string): E[] {
  const found: E[] = [];
  // One native query per tree rather than an `el.matches()` per element.
  for (const tree of trees) for (const el of tree.querySelectorAll<E>(selector)) found.push(el);
  return found;
}

/** Every element matching `selector` at or below `root`, descending into open shadow roots. @public */
export function queryAcross<E extends Element>(root: Element | Document | DocumentFragment, selector: string): E[] {
  return queryTrees<E>(findShadowTrees(root), selector);
}

/** An element by id, resolved in the tree `node` lives in rather than in the document. @public */
export function findElementInTree(node: Node, id: string): HTMLElement | null {
  if (!id) return null;
  const root = node.getRootNode() as Partial<Document>;
  // Duck-typed on the method: a detached subtree's root is its topmost element, which has no
  // `getElementById` at all.
  if (typeof root.getElementById === "function") return root.getElementById(id);
  return readOwnerDocument(node).getElementById(id);
}

/** The `localStorage` of `win`'s realm, or `null` when reading it is not allowed. @public */
// Probed by a real access: in Safari's private mode, and on any opaque origin, the property is
// present and every `getItem` throws `SecurityError`.
export function readLocalStorage(win: Window): Storage | null {
  try {
    const storage = win.localStorage;
    storage.getItem("");
    return storage;
  } catch (error) {
    console.warn("[dom] localStorage is unavailable in this realm; preferences will not persist", error);
    return null;
  }
}
