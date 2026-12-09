import { describe, expect, it, spyOn } from "bun:test";

import { installCssEscape, createFakeTree } from "./dom.fixture";
import type { FakeDocument, FakeElement, FakeWindow } from "./dom.fixture";
import { registerLazyImport } from "./lazy";
import type { LazyImportOptions } from "./types";
import { createFakeIntersectionObserverType } from "./viewport.fixture";
import type { FakeIntersectionObserver } from "./viewport.fixture";

installCssEscape();

const RETRY_DELAY_MS = 500;

function flush(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Page {
  doc: FakeDocument;
  win: FakeWindow;
  target: FakeElement;
  observers: FakeIntersectionObserver[];
  register: <T>(options: Omit<LazyImportOptions<T>, "ref" | "within"> & { ref?: string }) => () => void;
  observer: () => FakeIntersectionObserver;
  intersect: () => void;
}

function page(): Page {
  const { doc, el } = createFakeTree();
  const target = el("DIV", { "data-ref": "target" });
  doc.root.append(target);
  const { IntersectionObserver, observers } = createFakeIntersectionObserverType();
  Object.assign(doc.defaultView, { IntersectionObserver });
  const observer = () => observers.at(-1) as FakeIntersectionObserver;
  return {
    doc,
    win: doc.defaultView,
    target,
    observers,
    register: (options) => registerLazyImport({ ref: "target", ...options, within: doc as unknown as Node }),
    observer,
    intersect: () => observer().emit([{ target, isIntersecting: true }]),
  };
}

function observedCount(p: Page): number {
  return p.observers.reduce((total, observer) => total + observer.observed.length, 0);
}

describe("registerLazyImport", () => {
  it("observes the element matching the data-ref", () => {
    const p = page();
    p.register({ load: () => Promise.resolve({}), init: () => {} });
    expect(p.observer().observed).toEqual([p.target]);
  });

  it("hands init the loaded module and the trigger element once the element intersects", async () => {
    const p = page();
    const mod = { doThing: () => {} };
    const seen: unknown[] = [];
    p.register({ load: () => Promise.resolve(mod), init: (m, el) => seen.push(m, el) });

    p.intersect();
    await flush();

    expect(seen).toEqual([mod, p.target]);
  });

  it("loads when a batch delivers a stale not-intersecting entry before an intersecting one", async () => {
    const p = page();
    let loads = 0;
    p.register({
      load: () => {
        loads += 1;
        return Promise.resolve({});
      },
      init: () => {},
    });

    p.observer().emit([
      { target: p.target, isIntersecting: false },
      { target: p.target, isIntersecting: true },
    ]);
    await flush();

    expect(loads).toBe(1);
  });

  it("disconnects after the first intersection", () => {
    const p = page();
    p.register({ load: () => Promise.resolve({}), init: () => {} });
    expect(p.observer().disconnects).toBe(0);
    p.intersect();
    expect(p.observer().disconnects).toBe(1);
  });

  it("returns the first registration's disposer for the same element, and runs init once", async () => {
    const p = page();
    let inits = 0;
    const options = {
      load: () => Promise.resolve({}),
      init: () => {
        inits += 1;
      },
    };

    const first = p.register(options);
    const second = p.register(options);
    for (const observer of p.observers) observer.emit([{ target: p.target, isIntersecting: true }]);
    await flush();

    expect({ same: second === first, observers: p.observers.length, inits }).toEqual({ same: true, observers: 1, inits: 1 });
  });

  it("registers the element afresh once the first registration is disposed", () => {
    const p = page();
    const first = p.register({ load: () => Promise.resolve({}), init: () => {} });
    first();

    const second = p.register({ load: () => Promise.resolve({}), init: () => {} });

    expect({ same: second === first, observers: p.observers.length }).toEqual({ same: false, observers: 2 });
  });

  it("warns and returns a working no-op when no element carries the data-ref", () => {
    const p = page();
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const dispose = p.register({ ref: "missing", load: () => Promise.resolve({}), init: () => {} });
      expect(() => dispose()).not.toThrow();
      expect(spy.mock.calls[0]?.[0]).toBe('[lazy] no [data-ref="missing"] in this document; "missing" will never load');
    } finally {
      spy.mockRestore();
    }
    expect(p.observers).toEqual([]);
  });

  it("passes rootMargin and threshold to the IntersectionObserver constructor", () => {
    const p = page();
    p.register({ rootMargin: "200px", threshold: 0.5, load: () => Promise.resolve({}), init: () => {} });
    expect(p.observer().init).toEqual({ rootMargin: "200px", threshold: 0.5 });
  });

  it("dispose disconnects the observer before intersection occurs", () => {
    const p = page();
    const dispose = p.register({ load: () => Promise.resolve({}), init: () => {} });
    dispose();
    expect(p.observer().disconnects).toBe(1);
  });

  it("does not call init when the entry is not intersecting", async () => {
    const p = page();
    let initCalled = false;
    p.register({
      load: () => Promise.resolve({}),
      init: () => {
        initCalled = true;
      },
    });
    p.observer().emit([{ target: p.target, isIntersecting: false }]);
    await flush();
    expect(initCalled).toBe(false);
  });

  it("routes a load rejection to onError rather than leaking an unhandled rejection", async () => {
    const p = page();
    const failure = new Error("chunk fetch failed");
    const errors: unknown[] = [];
    let initCalled = false;

    p.register({
      load: () => Promise.reject(failure),
      init: () => {
        initCalled = true;
      },
      onError: (error) => errors.push(error),
    });
    p.intersect();
    await flush();

    expect(errors).toStrictEqual([failure]);
    expect(initCalled).toBe(false);
  });

  it("routes a load that throws synchronously to onError and retries it, as it does a rejection", async () => {
    const p = page();
    const failure = new Error("import map missing");
    const errors: unknown[] = [];

    p.register({
      load: () => {
        throw failure;
      },
      init: () => {},
      onError: (error) => errors.push(error),
    });
    expect(() => p.intersect()).not.toThrow();
    await flush();
    p.win.advance(RETRY_DELAY_MS);

    expect({ errors, observed: p.observer().observed }).toStrictEqual({ errors: [failure], observed: [p.target, p.target] });
  });

  it("reports a load rejection when no onError is supplied, rather than dropping it", async () => {
    const p = page();
    const seen: unknown[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      seen.push(args[1]);
    });
    try {
      const dispose = p.register({ load: () => Promise.reject(new Error("chunk fetch failed")), init: () => {} });
      p.intersect();
      await flush();
      expect(() => dispose()).not.toThrow();
    } finally {
      spy.mockRestore();
    }

    expect(seen.map((error) => (error as Error).message)).toEqual(["chunk fetch failed"]);
  });

  it("waits out the retry delay before re-observing", async () => {
    const p = page();
    p.register({ load: () => Promise.reject(new Error("boom")), init: () => {}, onError: () => {} });

    p.intersect();
    await flush();

    expect({ observed: observedCount(p), delays: [...p.win.delays.values()] }).toEqual({ observed: 1, delays: [RETRY_DELAY_MS] });

    p.win.advance(RETRY_DELAY_MS - 1);
    expect(observedCount(p)).toBe(1);
    p.win.advance(1);
    expect(observedCount(p)).toBe(2);
  });

  it("stops retrying at the attempt cap", async () => {
    const p = page();
    let attempts = 0;
    p.register({
      load: () => {
        attempts += 1;
        return Promise.reject(new Error("boom"));
      },
      init: () => {},
      onError: () => {},
    });

    for (let i = 0; i < 5; i++) {
      p.intersect();
      await flush();
      p.win.advance(RETRY_DELAY_MS);
    }

    expect({ attempts, observed: observedCount(p) }).toEqual({ attempts: 3, observed: 3 });
  });

  it("succeeds on a retry after a transient failure", async () => {
    const p = page();
    const mod = { doThing: () => {} };
    let calls = 0;
    let initMod: unknown = null;

    p.register({
      load: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error("transient")) : Promise.resolve(mod);
      },
      init: (m) => {
        initMod = m;
      },
      onError: () => {},
    });

    p.intersect();
    await flush();
    expect(initMod).toBeNull();

    p.win.advance(RETRY_DELAY_MS);
    p.intersect();
    await flush();
    expect(initMod).toBe(mod);
  });

  it("reports an init throw to onError without retrying it", async () => {
    const p = page();
    const failure = new Error("init exploded");
    const errors: unknown[] = [];
    let loads = 0;

    p.register({
      load: () => {
        loads += 1;
        return Promise.resolve({});
      },
      init: () => {
        throw failure;
      },
      onError: (error) => errors.push(error),
    });

    p.intersect();
    await flush();

    expect({ errors, loads, timers: p.win.timers.size, observed: observedCount(p) }).toStrictEqual({
      errors: [failure],
      loads: 1,
      timers: 0,
      observed: 1,
    });
  });

  it("clears the armed retry on dispose, so it neither fires nor re-observes", async () => {
    const p = page();
    const dispose = p.register({ load: () => Promise.reject(new Error("boom")), init: () => {}, onError: () => {} });

    p.intersect();
    await flush();
    expect(p.win.timers.size).toBe(1);

    dispose();
    const pendingAfterDispose = p.win.timers.size;
    p.win.flush();

    expect({ pendingAfterDispose, observed: observedCount(p) }).toEqual({ pendingAfterDispose: 0, observed: 1 });
  });

  it("does not re-observe when disposed while the load is in flight", async () => {
    const p = page();
    let failLoad: (error: unknown) => void = () => {};
    const dispose = p.register({
      load: () =>
        new Promise<unknown>((_resolve, reject) => {
          failLoad = reject;
        }),
      init: () => {},
      onError: () => {},
    });

    p.intersect();
    dispose();
    failLoad(new Error("boom"));
    await flush();

    expect({ timers: p.win.timers.size, observed: observedCount(p) }).toEqual({ timers: 0, observed: 1 });
  });

  it("does not run init when disposed while the load resolves in flight", async () => {
    const p = page();
    let settleLoad: (mod: unknown) => void = () => {};
    let initCalls = 0;
    const errors: unknown[] = [];

    const dispose = p.register({
      load: () =>
        new Promise<unknown>((resolve) => {
          settleLoad = resolve;
        }),
      init: () => {
        initCalls += 1;
      },
      onError: (error) => errors.push(error),
    });

    p.intersect();
    dispose();
    settleLoad({ doThing: () => {} });
    await flush();

    expect({ initCalls, errors }).toStrictEqual({ initCalls: 0, errors: [] });
  });

  it("escapes a ref containing a quote so the selector cannot be broken out of", () => {
    const p = page();
    const selectors: string[] = [];
    p.doc.querySelector = (selector: string) => {
      selectors.push(selector);
      return null;
    };
    const spy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      p.register({ ref: "a'b", load: () => Promise.resolve({}), init: () => {} });
    } finally {
      spy.mockRestore();
    }
    expect(selectors).toEqual(["[data-ref='a\\'b']"]);
  });
});
