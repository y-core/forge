import type { AnnouncePoliteness } from "../contracts/types";

/** Options for {@link announce}. @public */
export interface AnnounceOptions {
  /** The stream a message coalesces within: a later message on it replaces one still settling; defaults to `"default"`. */
  channel?: string | undefined;
  /** Which announcer region speaks it; `assertive` interrupts, so keep it for a failure that stops the reader's task; defaults to `"polite"`. */
  politeness?: AnnouncePoliteness | undefined;
  /** Speaks a message identical to the one this channel last spoke, which is otherwise skipped; defaults to `false`. */
  repeat?: boolean | undefined;
  /** A node in the document whose `<Announcer />` speaks, for a frame other than the ambient one. */
  within?: Node | undefined;
}

/** Options for {@link bindText}. */
export interface BindTextOptions {
  /** Renders a signal's value as the text to write; defaults to `String`. */
  format?: (value: unknown) => string;
}

export interface MountOptions {
  /** Modules to publish on `window`, keyed by global name; values are specifiers resolved from `src/`. */
  expose?: Record<string, string>;
  /** Stylesheets to load into the page, as paths resolved from `src/`, served raw with no Tailwind build. */
  css?: string[];
  /** The origin the fixture is served from. Pass `SECURE_ORIGIN` where Chromium gates an API on a secure context; defaults to `ORIGIN`. */
  origin?: string;
}

/** Options for {@link mountCarouselDots}. @public */
export interface CarouselDotsOptions {
  /** The `Carousel.Dots` nav whose anchors point at the slides. */
  root: Element;
  /** Narrows which anchors under `root` are driven; defaults to `"a[href^='#']"`. */
  dotSelector?: string;
}

/** Options for {@link mountRovingFocus}. @public */
export interface RovingFocusOptions {
  /** Selector for the composite's items, resolved **live** against `root` on every interaction. */
  items: string;
  /** Which arrows navigate. `both` claims all four; defaults to `"horizontal"`. */
  orientation?: "horizontal" | "vertical" | "both";
  /** Wrap from the last item to the first and back; defaults to `true`. */
  loop?: boolean;
  /** Jump to an item by typing the start of its text; defaults to `false`. */
  typeahead?: boolean;
  /** Idle time before the typeahead buffer resets; defaults to `500`. */
  typeaheadTimeout?: number;
}

/** Options for {@link mountNavDrawer}. @public */
export interface NavDrawerOptions {
  /** The disclosure to drive — a `<details>`. Takes precedence over {@link NavDrawerOptions.selector}. */
  element?: Element | null;
  /** Selector for the disclosure, resolved in {@link NavDrawerOptions.within}'s document. */
  selector?: string;
  /** Any node in the document to search. Omit for the top-level page. */
  within?: Node;
  /** Media query that, for as long as it matches, makes the open disclosure a modal drawer. */
  query?: string;
  /** Selector for the sliding panel; defaults to the first child that is neither the `summary` nor a `navbar-backdrop` slot and holds a focusable. */
  panelSelector?: string;
}

/** One fragment link and the element it points at. @internal */
export interface FragmentEntry {
  link: Element;
  target: Element;
}

/** What a controller does once the guards have passed: watch these boxes, this way. @internal */
export interface FragmentObserverPlan {
  init: IntersectionObserverInit;
  onRecords(records: readonly IntersectionObserverEntry[]): void;
  /** Teardown beyond disconnecting, run before the mount record is dropped. */
  cleanup?(): void;
}

/** What {@link mountFragmentObserver} needs to stand one controller up. @internal */
export interface FragmentObserverConfig {
  root: Element;
  selector: string;
  /** The mounting function's own name, for the `root` error. */
  fn: string;
  /** The log prefix. */
  label: string;
  /** What the caller should have passed as `root`. */
  requires: string;
  /** The noun a matched link must resolve to, completing "…resolve to <emptyTarget>". */
  emptyTarget: string;
  /** What is lost when the guard trips, completing "…; <degraded>". */
  degraded: string;
  mounted: WeakMap<Element, () => void>;
  /** Returns the plan, or `null` after warning about markup it cannot drive. */
  plan(entries: FragmentEntry[]): FragmentObserverPlan | null;
}

/** The pass-through htmx's `initSecurity` takes. @internal */
export interface HtmxSinkPolicy {
  createHTML(input: string): unknown;
  createScript(input: string): unknown;
}

/** The htmx instance the extension registers on. @internal */
export interface HtmxExtensionHost {
  registerExtension(
    name: string,
    extension: {
      init(api: { initSecurity(policy: HtmxSinkPolicy): void }): void;
      htmx_config_request(elt: Element, detail: { ctx?: { request?: { action?: string } } }): false | undefined;
    },
  ): unknown;
}

/** A window that may carry the Trusted Types factory. @internal */
export type TrustedTypesWindow = Window & {
  trustedTypes?: { createPolicy(name: string, rules: { createHTML(input: string): string; createScript(input: string): string }): HtmxSinkPolicy };
};

export interface LazyImportOptions<T> {
  ref: string;
  load: () => Promise<T>;
  init: (mod: T, el: Element) => void;
  rootMargin?: string;
  threshold?: number | number[];
  /** Any node in the document to search. Omit for the top-level page. */
  within?: Node;
  /** Invoked when `load()` rejects and when `init` throws. */
  onError?: (error: unknown) => void;
}

/** Options for {@link mountMenu}. */
export interface MenuOptions {
  /** Wrap from the last item to the first; defaults to `true`. */
  loop?: boolean;
}

/** Options for {@link openPopoverAt}. */
export interface OpenPopoverAtOptions {
  /** Keep this many pixels between the popup and each viewport edge; defaults to `0`. */
  margin?: number;
  /** Open away from the point on an axis where the popup would not fit, instead of clamping it back on screen; defaults to `false`. */
  flip?: boolean;
  /** Hold the show back until the pointer button currently held down is released; defaults to `false`. */
  afterPointerUp?: boolean;
}

/** Context handed to a scope's `setup` and action handlers. @public */
export interface ResumeContext {
  /** The `[data-scope]` element enclosing the interaction. */
  root: HTMLElement;
  /** The element that fired the event (carries the `data-on-<event>` action). */
  el: HTMLElement;
  /** State rebuilt from `data-island-state` into reactive signals. */
  state: Record<string, Signal<unknown>>;
}

/** A registered scope: one-time setup plus a map of named action handlers. @public */
export interface ScopeDefinition<A extends string = string> {
  /** Resume at `resume()` time instead of waiting for the first interaction. */
  eager?: boolean;
  /** Binds DOM-mutating effects once on first resume, optionally returning a disposer. */
  // oxlint-disable-next-line typescript/no-invalid-void-type -- void in union is intentional — allows implicit-return setups
  setup?: (ctx: Omit<ResumeContext, "el"> & { signal: AbortSignal }) => void | (() => void);
  /** Action handlers keyed by the `data-on-<event>` value. */
  on?: Record<A, (ctx: ResumeContext, event: Event) => void>;
}

/** Options for {@link mountScrollSpy}. @public */
export interface ScrollSpyOptions {
  /** The nav subtree holding the fragment links. */
  root: Element;
  /** Narrows which links under `root` are spied on; defaults to `"a[href^='#']"`. */
  linkSelector?: string;
  /** `rootMargin` for the observer; by default the band opens just below the offset the page declares with `scroll-padding-top` and its targets' `scroll-margin-top`. */
  rootMargin?: string;
}

/** Maps a plain state object to one signal per key. @public */
export type SignalRecord<T> = { [K in keyof T]: Signal<T[K]> };

/** A readable and writable reactive value; reading `.value` inside an effect subscribes to it. @public */
export interface Signal<T> {
  get value(): T;
  set value(v: T);
}

/** A signal exposing only its read side, as returned by `createComputed`. @public */
export interface ReadonlySignal<T> {
  get value(): T;
}

/** What `withOwner` returns: the callback's value, and a disposer for the effects and computeds it created. */
export interface OwnedRun<T> {
  result: T;
  dispose: () => void;
}

export interface TabsOptions {
  /** Select a tab as soon as focus reaches it; defaults to the root's `data-activation`. */
  activation?: "automatic" | "manual";
}

/** One recorded `fetch`, with the body already parsed back from JSON where it was JSON. */
export interface FakeRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  keepalive?: boolean;
}

export interface TooltipOptions {
  /** Defaults to `400`. */
  showDelayMs?: number;
  /** Defaults to `100`. */
  hideDelayMs?: number;
}

/** Options for {@link mountViewportCollapse}. @public */
export interface ViewportCollapseOptions {
  /** The disclosure to drive — a `<details>`. Takes precedence over {@link ViewportCollapseOptions.selector}. */
  element?: Element | null;
  /** Selector for the disclosure, resolved in {@link ViewportCollapseOptions.within}'s document. */
  selector?: string;
  /** Any node in the document to search. Omit for the top-level page. */
  within?: Node;
  /** Media query that, for as long as it matches, keeps the disclosure collapsed. */
  query?: string;
}
