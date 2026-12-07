import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { installCssEscape } from "./dom.fixture";
import { registerLazyImport } from "./lazy";

installCssEscape();

/** The platform's own timer functions, captured before any block stubs them. */
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/** Drain the microtask queue so every promise chain that can settle has settled. */
function flush(): Promise<void> {
  return new Promise<void>((resolve) => realSetTimeout(resolve, 0));
}

interface MockObserver {
  observe: (el: Element) => void;
  disconnect: () => void;
}

type ObserverConstructor = new (callback: IntersectionObserverCallback, options?: IntersectionObserverInit) => MockObserver;

interface LazyGlobalMock {
  document: { querySelector: (selector: string) => Element | null; defaultView: typeof globalThis };
  IntersectionObserver: ObserverConstructor;
}

const lg = globalThis as unknown as LazyGlobalMock;

/** The delay `registerLazyImport` schedules its retry on, spelled out because the module constant is not exported. */
const RETRY_DELAY_MS = 500;

describe("lazy", () => {
  let mockElement: Element;
  let capturedCallback: IntersectionObserverCallback;
  let capturedOptions: IntersectionObserverInit | undefined;
  let observedElements: Element[];
  let disconnectCount: number;
  let observing: boolean;
  let capturedTimer: { fn: () => void; ms: number } | undefined;

  beforeEach(() => {
    mockElement = {} as Element;
    observedElements = [];
    disconnectCount = 0;
    observing = false;
    capturedOptions = undefined;
    capturedTimer = undefined;

    // `defaultView` is what makes the stubbed clock reachable: `readOwnerWindow` resolves through the
    // owner document, and the bare `window` fallback does not exist in the Bun test runtime.
    lg.document = { querySelector: (selector: string) => (selector === "[data-ref='target']" ? mockElement : null), defaultView: globalThis };

    // @ts-expect-error — intentionally replacing the global timer for test isolation
    globalThis.setTimeout = (fn: () => void, ms: number) => {
      timers.scheduled += 1;
      capturedTimer = { fn, ms };
      return timers.scheduled;
    };

    // Recorded, not merely restored: `clearTimeout` was left unstubbed, so the disposer's clear was
    // unobservable by construction and deleting it failed nothing.
    // @ts-expect-error — intentionally replacing the global timer for test isolation
    globalThis.clearTimeout = (id: number) => {
      if (id !== 0) timers.cleared += 1;
    };

    timers.scheduled = 0;
    timers.cleared = 0;

    lg.IntersectionObserver = function (callback: IntersectionObserverCallback, options?: IntersectionObserverInit): MockObserver {
      capturedCallback = callback;
      capturedOptions = options;
      return {
        observe: (el: Element) => {
          observing = true;
          observedElements.push(el);
        },
        disconnect: () => {
          observing = false;
          disconnectCount++;
        },
      };
    } as unknown as ObserverConstructor;
  });

  afterEach(() => {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    Reflect.deleteProperty(globalThis, "document");
  });

  /** What the mount armed and what it gave back, so a deleted `clearTimeout` has somewhere to show. */
  const timers = { scheduled: 0, cleared: 0 };

  function makeEntry(isIntersecting: boolean): IntersectionObserverEntry {
    return { isIntersecting } as IntersectionObserverEntry;
  }

  /** Run the pending retry timer, as the platform would once the delay elapsed. */
  function elapseRetryDelay(): void {
    const timer = capturedTimer;
    capturedTimer = undefined;
    timer?.fn();
  }

  /** An intersection the platform would actually deliver: only for an element currently observed. */
  function intersect(): void {
    if (observing) capturedCallback([makeEntry(true)], {} as IntersectionObserver);
  }

  it("observes the element matching the data-ref", () => {
    registerLazyImport({ ref: "target", load: () => Promise.resolve({}), init: () => {} });
    expect(observedElements).toHaveLength(1);
    expect(observedElements[0]).toBe(mockElement);
  });

  it("calls load and then init when the element intersects", async () => {
    const mod = { doThing: () => {} };
    let initMod: unknown = null;
    let initEl: unknown = null;

    registerLazyImport({
      ref: "target",
      load: () => Promise.resolve(mod),
      init: (m, el) => {
        initMod = m;
        initEl = el;
      },
    });

    capturedCallback([makeEntry(true)], {} as IntersectionObserver);
    await Promise.resolve();

    expect(initMod).toBe(mod);
    expect(initEl).toBe(mockElement);
  });

  it("passes the trigger element to init", async () => {
    let receivedEl: Element | null = null;
    registerLazyImport({
      ref: "target",
      load: () => Promise.resolve({}),
      init: (_m, el) => {
        receivedEl = el;
      },
    });
    capturedCallback([makeEntry(true)], {} as IntersectionObserver);
    await Promise.resolve();
    expect(receivedEl).toBe(mockElement);
  });

  it("disconnects after the first intersection", () => {
    registerLazyImport({ ref: "target", load: () => Promise.resolve({}), init: () => {} });
    expect(disconnectCount).toBe(0);
    capturedCallback([makeEntry(true)], {} as IntersectionObserver);
    expect(disconnectCount).toBe(1);
  });

  it("returns a noop dispose function when element is not found", () => {
    lg.document.querySelector = () => null;
    const dispose = registerLazyImport({ ref: "missing", load: () => Promise.resolve({}), init: () => {} });
    expect(observedElements).toHaveLength(0);
    expect(() => dispose()).not.toThrow();
  });

  it("passes rootMargin to the IntersectionObserver constructor", () => {
    registerLazyImport({ ref: "target", rootMargin: "200px", load: () => Promise.resolve({}), init: () => {} });
    expect(capturedOptions?.rootMargin).toBe("200px");
  });

  it("passes threshold to the IntersectionObserver constructor", () => {
    registerLazyImport({ ref: "target", threshold: 0.5, load: () => Promise.resolve({}), init: () => {} });
    expect(capturedOptions?.threshold).toBe(0.5);
  });

  it("dispose disconnects the observer before intersection occurs", () => {
    const dispose = registerLazyImport({ ref: "target", load: () => Promise.resolve({}), init: () => {} });
    dispose();
    expect(disconnectCount).toBe(1);
  });

  it("does not call init when entry is not intersecting", async () => {
    let initCalled = false;
    registerLazyImport({
      ref: "target",
      load: () => Promise.resolve({}),
      init: () => {
        initCalled = true;
      },
    });
    capturedCallback([makeEntry(false)], {} as IntersectionObserver);
    await Promise.resolve();
    expect(initCalled).toBe(false);
  });

  it("routes a load rejection to onError rather than leaking an unhandled rejection", async () => {
    const failure = new Error("chunk fetch failed");
    const errors: unknown[] = [];
    let initCalled = false;

    registerLazyImport({
      ref: "target",
      load: () => Promise.reject(failure),
      init: () => {
        initCalled = true;
      },
      onError: (error) => errors.push(error),
    });
    intersect();
    await flush();

    expect(errors).toStrictEqual([failure]);
    expect(initCalled).toBe(false);
  });

  it("reports a load rejection when no onError is supplied, rather than dropping it", async () => {
    const seen: unknown[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      seen.push(args[1]);
    });
    try {
      const dispose = registerLazyImport({ ref: "target", load: () => Promise.reject(new Error("chunk fetch failed")), init: () => {} });
      intersect();
      await flush();
      expect(() => dispose()).not.toThrow();
    } finally {
      spy.mockRestore();
    }

    expect(seen.map((error) => (error as Error).message)).toContain("chunk fetch failed");
  });

  it("re-observes the element after a failed load so a later intersection retries", async () => {
    registerLazyImport({ ref: "target", load: () => Promise.reject(new Error("boom")), init: () => {}, onError: () => {} });
    expect(observedElements).toHaveLength(1);

    intersect();
    await flush();
    elapseRetryDelay();

    expect(observedElements).toStrictEqual([mockElement, mockElement]);
  });

  it("waits out the retry delay before re-observing", async () => {
    registerLazyImport({ ref: "target", load: () => Promise.reject(new Error("boom")), init: () => {}, onError: () => {} });

    intersect();
    await flush();

    expect(observedElements).toStrictEqual([mockElement]);
    expect(capturedTimer?.ms).toBe(RETRY_DELAY_MS);

    elapseRetryDelay();
    expect(observedElements).toStrictEqual([mockElement, mockElement]);
  });

  it("stops retrying at the attempt cap", async () => {
    let attempts = 0;
    registerLazyImport({
      ref: "target",
      load: () => {
        attempts += 1;
        return Promise.reject(new Error("boom"));
      },
      init: () => {},
      onError: () => {},
    });

    for (let i = 0; i < 5; i++) {
      intersect();
      await flush();
      elapseRetryDelay();
    }

    expect(attempts).toBe(3);
    expect(observedElements).toHaveLength(3);
  });

  it("succeeds on a retry after a transient failure", async () => {
    const mod = { doThing: () => {} };
    let calls = 0;
    let initMod: unknown = null;

    registerLazyImport({
      ref: "target",
      load: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error("transient")) : Promise.resolve(mod);
      },
      init: (m) => {
        initMod = m;
      },
      onError: () => {},
    });

    intersect();
    await flush();
    expect(initMod).toBeNull();

    elapseRetryDelay();
    intersect();
    await flush();
    expect(initMod).toBe(mod);
  });

  it("reports an init throw to onError without retrying it", async () => {
    const failure = new Error("init exploded");
    const errors: unknown[] = [];
    let loads = 0;

    registerLazyImport({
      ref: "target",
      load: () => {
        loads += 1;
        return Promise.resolve({});
      },
      init: () => {
        throw failure;
      },
      onError: (error) => errors.push(error),
    });

    intersect();
    await flush();

    expect(errors).toStrictEqual([failure]);
    expect(loads).toBe(1);
    expect(capturedTimer).toBeUndefined();
    expect(observedElements).toStrictEqual([mockElement]);
  });

  it("does not re-observe when disposed while the retry timer is pending", async () => {
    const dispose = registerLazyImport({ ref: "target", load: () => Promise.reject(new Error("boom")), init: () => {}, onError: () => {} });

    intersect();
    await flush();
    expect(capturedTimer?.ms).toBe(RETRY_DELAY_MS);

    dispose();
    elapseRetryDelay();

    expect(observedElements).toStrictEqual([mockElement]);
  });

  it("clears the armed retry on dispose rather than leaving one timer per disposed mount", async () => {
    const dispose = registerLazyImport({ ref: "target", load: () => Promise.reject(new Error("boom")), init: () => {}, onError: () => {} });

    intersect();
    await flush();
    dispose();

    expect(timers).toEqual({ scheduled: 1, cleared: 1 });
  });

  it("does not re-observe when disposed while the load is in flight", async () => {
    let failLoad: (error: unknown) => void = () => {};
    const dispose = registerLazyImport({
      ref: "target",
      load: () =>
        new Promise<unknown>((_resolve, reject) => {
          failLoad = reject;
        }),
      init: () => {},
      onError: () => {},
    });

    intersect();
    dispose();
    failLoad(new Error("boom"));
    await flush();

    expect(observedElements).toStrictEqual([mockElement]);
  });

  it("does not run init when disposed while the load resolves in flight", async () => {
    let settleLoad: (mod: unknown) => void = () => {};
    let initCalls = 0;
    const errors: unknown[] = [];

    const dispose = registerLazyImport({
      ref: "target",
      load: () =>
        new Promise<unknown>((resolve) => {
          settleLoad = resolve;
        }),
      init: () => {
        initCalls += 1;
      },
      onError: (error) => errors.push(error),
    });

    intersect();
    dispose();
    settleLoad({ doThing: () => {} });
    await flush();

    expect(initCalls).toBe(0);
    expect(errors).toStrictEqual([]);
  });

  it("escapes a ref containing a quote so the selector cannot be broken out of", () => {
    let capturedSelector = "";
    lg.document.querySelector = (selector: string) => {
      capturedSelector = selector;
      return null;
    };
    registerLazyImport({ ref: "a'b", load: () => Promise.resolve({}), init: () => {} });
    expect(capturedSelector).toBe("[data-ref='a\\'b']");
  });
});
