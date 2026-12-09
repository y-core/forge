/** A `MediaQueryList` a test flips by hand with `set`. */
export interface FakeMediaQueryList {
  readonly media: string;
  readonly listeners: Set<() => void>;
  matches: boolean;
  addEventListener(type: string, listener: () => void, options?: { signal?: AbortSignal }): void;
  removeEventListener(type: string, listener: () => void): void;
  set(matches: boolean): void;
}

/** Creates a media query list answering `matches` for `media`, whose `set` notifies every live listener. */
export function createFakeMediaQueryList(matches: boolean, media = ""): FakeMediaQueryList {
  const listeners = new Set<() => void>();
  return {
    media,
    listeners,
    matches,
    addEventListener(_type, listener, options) {
      const signal = options?.signal;
      if (signal?.aborted) return;
      listeners.add(listener);
      signal?.addEventListener("abort", () => listeners.delete(listener), { once: true });
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    set(next) {
      this.matches = next;
      for (const listener of listeners) listener();
    },
  };
}

/** One record a {@link FakeIntersectionObserver} hands its callback. */
export interface FakeIntersectionRecord {
  target: object;
  isIntersecting: boolean;
}

/** An `IntersectionObserver` a test fires by hand with `emit`, which delivers nothing while disconnected. */
export interface FakeIntersectionObserver {
  readonly observed: object[];
  readonly init: IntersectionObserverInit | undefined;
  connected: boolean;
  disconnects: number;
  observe(target: object): void;
  disconnect(): void;
  emit(records: FakeIntersectionRecord[]): void;
}

/** The `IntersectionObserver` constructor a fake realm exposes. */
export type FakeIntersectionObserverType = new (
  callback: (records: FakeIntersectionRecord[]) => void,
  init?: IntersectionObserverInit,
) => FakeIntersectionObserver;

/** Creates an `IntersectionObserver` constructor whose every instance lands in `observers`, in construction order. */
export function createFakeIntersectionObserverType(): {
  IntersectionObserver: FakeIntersectionObserverType;
  observers: FakeIntersectionObserver[];
} {
  const observers: FakeIntersectionObserver[] = [];
  function IntersectionObserver(callback: (records: FakeIntersectionRecord[]) => void, init?: IntersectionObserverInit): FakeIntersectionObserver {
    const observer: FakeIntersectionObserver = {
      observed: [],
      init,
      connected: false,
      disconnects: 0,
      observe(target) {
        this.observed.push(target);
        this.connected = true;
      },
      disconnect() {
        this.connected = false;
        this.disconnects += 1;
      },
      emit(records) {
        if (this.connected) callback(records);
      },
    };
    observers.push(observer);
    return observer;
  }
  return { IntersectionObserver: IntersectionObserver as unknown as FakeIntersectionObserverType, observers };
}

/** An element placed in document order by `order`, as the fragment controllers compare it. */
export interface FakePositionedElement {
  readonly nodeType: 1;
  readonly ownerDocument: FakeFragmentDocument;
  readonly order: number;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getRootNode(): FakeFragmentDocument;
  compareDocumentPosition(other: FakePositionedElement): number;
}

/** A document resolving fragment ids through `ids`, whose realm's `IntersectionObserver` a test may delete. */
export interface FakeFragmentDocument {
  readonly nodeType: 9;
  readonly ids: Map<string, FakePositionedElement>;
  documentElement: FakePositionedElement & { clientHeight: number };
  scrollingElement: FakePositionedElement;
  readonly defaultView: {
    IntersectionObserver?: FakeIntersectionObserverType | undefined;
    getComputedStyle: () => { scrollPaddingTop: string; scrollMarginTop: string };
  };
  getElementById(id: string): FakePositionedElement | null;
}

/** A fragment page: its document, the observers its realm built, and a maker for elements at a document position. */
export interface FakeFragmentPage {
  doc: FakeFragmentDocument;
  observers: FakeIntersectionObserver[];
  element(order?: number): FakePositionedElement;
}

/** Creates an empty fragment page whose realm has an `IntersectionObserver`. */
export function createFakeFragmentPage(): FakeFragmentPage {
  const { IntersectionObserver, observers } = createFakeIntersectionObserverType();
  const ids = new Map<string, FakePositionedElement>();
  const doc = {
    nodeType: 9,
    ids,
    defaultView: { IntersectionObserver, getComputedStyle: () => ({ scrollPaddingTop: "auto", scrollMarginTop: "0px" }) },
    getElementById: (id: string) => ids.get(id) ?? null,
  } as unknown as FakeFragmentDocument;
  const element = (order = 0): FakePositionedElement => {
    const attrs = new Map<string, string>();
    return {
      nodeType: 1,
      ownerDocument: doc,
      order,
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute: (name, value) => void attrs.set(name, value),
      removeAttribute: (name) => void attrs.delete(name),
      getRootNode: () => doc,
      compareDocumentPosition: (other) => (other.order > order ? 4 : 2),
    };
  };
  const documentElement = Object.assign(element(0), { clientHeight: 0 });
  doc.documentElement = documentElement;
  doc.scrollingElement = documentElement;
  return { doc, observers, element };
}
