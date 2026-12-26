import { ISLAND_STATE_ATTR, islandStateKey } from "../contracts/island-contract";
import { SCOPE_EVENTS } from "../contracts/scope-events";
import { isDisabled } from "./composite";
import { convertToElement, findClosestAcross, hasDescendant, readEventTarget, readOwnerDocument, queryTrees, findShadowTrees } from "./dom";
import { createSignal, withOwner } from "./signal";
import type { Signal } from "./types";
import type { ScopeDefinition } from "./types";

const scopes = new Map<string, ScopeDefinition>();
const resumed = new WeakMap<HTMLElement, Record<string, Signal<unknown>>>();

interface ActiveScope {
  name: string;
  followed: Map<Element, boolean>;
  dispose: () => void;
}

const active = new Map<HTMLElement, ActiveScope>();

/** Registers a scope's setup and action handlers, keyed to a `data-scope` name, and returns a remover that unregisters this definition unless a later one replaced it. @public */
export function registerScope<A extends string = string>(name: string, def: ScopeDefinition<A>): () => void {
  const registered = { ...def, on: def.on ?? {} } as ScopeDefinition;
  scopes.set(name, registered);
  return () => {
    if (scopes.get(name) === registered) scopes.delete(name);
  };
}

type ScopeTree = Element | Document | DocumentFragment;

interface Delegation {
  remove: () => void;
  listenIn: (trees: readonly ScopeTree[]) => void;
  holders: number;
}

const delegated = new WeakMap<Document, Delegation>();

function delegate(doc: Document): Delegation {
  const existing = delegated.get(doc);
  if (existing) {
    existing.holders += 1;
    return existing;
  }
  const handlers: Array<[string, EventListener, boolean]> = [];
  for (const type of SCOPE_EVENTS) {
    const handler: EventListener = (event) => dispatch(type, event);
    doc.addEventListener(type, handler);
    handlers.push([type, handler, false]);
  }
  const commanded = new WeakSet<Event>();
  // Chromium flags a shadow-tree `command` composed yet never delivers it to the document, so only
  // the event's identity can say whether another listener already ran it.
  const commandHandler: EventListener = (event) => {
    if (commanded.has(event)) return;
    commanded.add(event);
    dispatchCommand(event);
  };
  // The platform dispatches `command` with `bubbles:false`, so this must listen in the capture
  // phase — a bubble-phase delegated listener never sees it and every custom action goes dead.
  doc.addEventListener("command", commandHandler, { capture: true });
  handlers.push(["command", commandHandler, true]);
  // `aria-disabled` is advisory: the platform still submits, navigates and fires `command` on click,
  // and Enter or Space reach the same click, so it is canceled before any of them sees it.
  const inertGuard: EventListener = (event) => cancelInertClick(event);
  doc.addEventListener("click", inertGuard, { capture: true });
  handlers.push(["click", inertGuard, true]);

  const lifetime = new AbortController();
  const listened = new WeakSet<ScopeTree>();
  const listenIn = (trees: readonly ScopeTree[]) => {
    for (const tree of trees) {
      if (tree.nodeType !== 11 || listened.has(tree)) continue;
      listened.add(tree);
      for (const type of SCOPE_EVENTS) {
        tree.addEventListener(
          type,
          (event) => {
            if (!event.composed) dispatch(type, event);
          },
          { signal: lifetime.signal },
        );
      }
      tree.addEventListener("command", commandHandler, { capture: true, signal: lifetime.signal });
    }
  };

  const installed: Delegation = {
    holders: 1,
    listenIn,
    remove: () => {
      for (const [type, handler, capture] of handlers) doc.removeEventListener(type, handler, capture);
      lifetime.abort();
      delegated.delete(doc);
    },
  };
  delegated.set(doc, installed);
  return installed;
}

/** Resumes every eager scope at or below `within`, or in the whole document when it is omitted, and returns a disposer for the scopes this call resumed. @public */
export function resume(within?: Node): () => void {
  const doc = readOwnerDocument(within);
  const delegation = delegate(doc);

  const mine: HTMLElement[] = [];
  const warnedUnknown = new Set<string>();
  const walkRoot = scanRoot(within, doc);
  const trees = findShadowTrees(walkRoot as ScopeTree);
  delegation.listenIn(trees);
  sweepStaleScopes();
  for (const el of findScopes(walkRoot, trees)) {
    const name = el.dataset.scope ?? "";
    const def = scopes.get(name);
    if (!def) {
      if (!warnedUnknown.has(name)) {
        warnedUnknown.add(name);
        console.warn(
          `[resume] no scope registered for data-scope="${name}" — side-effect-import the client module that registers it (e.g. "ui/core/client") before calling resume().`,
        );
      }
      continue;
    }
    if (!def.eager) continue;
    if (!resumed.has(el)) mine.push(el);
    setUpReporting(el, name, def);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const root of mine) disposeScope(root);
    delegation.holders -= 1;
    if (delegation.holders > 0) return;
    for (const root of [...active.keys()]) {
      if (readOwnerDocument(root) === doc) disposeScope(root);
    }
    delegation.remove();
  };
}

/** Runs `setup` for every registered eager scope at or below `root`, reporting a throw and going on to the next. @internal */
export function resumeEagerScopesIn(root: HTMLElement): void {
  for (const el of findScopes(root as unknown as ParentNode)) {
    const name = el.dataset.scope ?? "";
    const def = scopes.get(name);
    if (def?.eager) setUpReporting(el, name, def);
  }
}

function setUpReporting(el: HTMLElement, name: string, def: ScopeDefinition): void {
  try {
    ensureResumed(el, def);
  } catch (error) {
    console.error(`[resume] scope "${name}" failed to set up; the rest of the page continues`, error);
  }
}

/** The tree the eager pass scans: an element, document fragment or document is honored as the walk root, and any other `within`, or none, scans the whole of `doc`. @internal */
export function scanRoot(within: Node | undefined, doc: Document): ParentNode {
  const nodeType = within?.nodeType;
  return nodeType === 1 || nodeType === 11 || nodeType === 9 ? (within as unknown as ParentNode) : doc;
}

/** Every `[data-scope]` at or below `root`, descending into open shadow roots. @internal */
export function findScopes(root: ParentNode, trees: readonly ScopeTree[] = findShadowTrees(root as ScopeTree)): HTMLElement[] {
  const self = (root as Partial<HTMLElement>).dataset?.scope !== undefined ? [root as HTMLElement] : [];
  return [...self, ...queryTrees<HTMLElement>(trees, "[data-scope]")];
}

function stopController(root: HTMLElement): void {
  try {
    active.get(root)?.dispose();
  } catch (error) {
    console.error("[resume] scope disposer threw", error);
  }
  active.delete(root);
}

function disposeScope(root: HTMLElement): void {
  stopController(root);
  resumed.delete(root);
}

function lostFollowed(root: HTMLElement, { followed }: ActiveScope): boolean {
  for (const [el, wasInside] of followed) if (!el.isConnected || (wasInside && !hasDescendant(root, el))) return true;
  return false;
}

function restartController(root: HTMLElement, name: string): void {
  const def = scopes.get(name);
  const state = resumed.get(root);
  if (!def || !state) {
    disposeScope(root);
    return;
  }
  stopController(root);
  try {
    startController(root, def, state);
  } catch (error) {
    console.error(`[resume] scope "${name}" failed to set up again after a swap; the rest of the page continues`, error);
  }
}

function isRenamed(root: HTMLElement): boolean {
  const held = active.get(root);
  // A morph can reuse a root's node for other markup, so a connected root may no longer be the scope it was resumed as.
  return held !== undefined && held.name !== root.dataset.scope;
}

/** Disposes every scope whose root has left its document or no longer names the scope it was resumed under, and sets up again, over its signals, each one that lost an element it follows. @internal */
export function sweepStaleScopes(): void {
  for (const [root, held] of [...active]) {
    if (!root.isConnected || isRenamed(root)) disposeScope(root);
    else if (lostFollowed(root, held)) restartController(root, held.name);
  }
}

/** Disposes the scope at `el` and every scope below it, before the DOM removes them. @public */
export function disposeScopesIn(el: HTMLElement): void {
  // Matched by position, not by `[data-scope]`: a morph can take the attribute off a root whose controller is still running.
  for (const root of [...active.keys()]) {
    if (hasDescendant(el, root)) disposeScope(root);
  }
}

function startController(root: HTMLElement, def: ScopeDefinition, state: Record<string, Signal<unknown>>): void {
  const lifetime = new AbortController();
  const followed = new Map<Element, boolean>();
  const follow = (el: Element | null) => {
    if (el) followed.set(el, hasDescendant(root, el));
  };
  try {
    const owned = withOwner(() => def.setup?.({ root, state, signal: lifetime.signal, follow }));
    const setupDispose = typeof owned.result === "function" ? owned.result : null;
    active.set(root, {
      name: root.dataset.scope ?? "",
      followed,
      dispose: () => {
        owned.dispose();
        lifetime.abort();
        setupDispose?.();
      },
    });
  } catch (error) {
    lifetime.abort();
    resumed.delete(root);
    throw error;
  }
}

function ensureResumed(root: HTMLElement, def: ScopeDefinition): Record<string, Signal<unknown>> {
  if (isRenamed(root)) disposeScope(root);
  const held = resumed.get(root);
  if (held) return held;
  const state = hydrateState(root.dataset[islandStateKey]);
  resumed.set(root, state);
  startController(root, def, state);
  return state;
}

/** Resumes a single scope now and returns its signal state, or `undefined` when its `data-scope` names no registered scope. @public */
export function resumeScope(root: HTMLElement): Record<string, Signal<unknown>> | undefined {
  const def = scopes.get(root.dataset.scope ?? "");
  return def ? resumeOnDemand(root, def) : undefined;
}

function resumeOnDemand(root: HTMLElement, def: ScopeDefinition): Record<string, Signal<unknown>> {
  if (!resumed.has(root)) sweepStaleScopes();
  return ensureResumed(root, def);
}

function runAction(action: string, el: HTMLElement, event: Event, from: Node | null = el): void {
  if (isDisabled(el)) return;
  // `findClosestAcross`, not `closest`: a trigger inside a shadow root would otherwise never find the
  // scope root that encloses its host.
  let scopeEl = findClosestAcross<HTMLElement>(from, "[data-scope]");
  while (scopeEl) {
    const def = scopes.get(scopeEl.dataset.scope ?? "");
    if (def) {
      const state = resumeOnDemand(scopeEl, def);
      const handler = def.on !== undefined && Object.hasOwn(def.on, action) ? def.on[action] : undefined;
      if (handler) {
        handler({ root: scopeEl, el, state }, event);
        return;
      }
    }
    scopeEl = findClosestAcross<HTMLElement>(scopeEl.parentNode, "[data-scope]");
  }
}

function cancelInertClick(event: Event): void {
  if (!findClosestAcross(readEventTarget(event) as Node | null, '[aria-disabled="true"]')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function dispatch(type: string, event: Event): void {
  // `readEventTarget`, not `event.target`: an event that crossed a shadow boundary reports the host.
  const el = findClosestAcross<HTMLElement>(readEventTarget(event) as Node | null, `[data-on-${type}]`);
  if (!el) return;
  const action = el.getAttribute(`data-on-${type}`);
  if (!action) return;
  runAction(action, el, event);
}

function dispatchCommand(event: Event): void {
  const command = (event as CommandEvent).command;
  if (command?.slice(0, 2) !== "--") return;
  const source = (event as CommandEvent).source as HTMLElement | null;
  if (!source) return;
  runAction(command.slice(2), source, event, convertToElement(readEventTarget(event)));
}

function describeJsonType(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

/** Rebuilds `data-island-state` into signals, throwing unless the payload is a JSON object; the error names the payload's length or type, never its content. @internal */
export function hydrateState(raw: string | undefined): Record<string, Signal<unknown>> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`[resume] ${ISLAND_STATE_ATTR} is not valid JSON (${raw.length} characters)`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`[resume] ${ISLAND_STATE_ATTR} must be a JSON object, got a JSON ${describeJsonType(parsed)}`);
  }
  return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, createSignal(v)]));
}
