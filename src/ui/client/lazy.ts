import { readOwnerDocument, readOwnerWindow } from "./dom";
import type { LazyImportOptions } from "./types";

const LAZY_MAX_ATTEMPTS = 3;

// `observe()` re-fires on the next frame, so an immediate retry burns the attempt budget.
const LAZY_RETRY_DELAY_MS = 500;

const registeredImports = new WeakMap<Element, () => void>();

const startLoad = <T>(load: () => Promise<T>): Promise<T> => {
  try {
    return load();
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Defers loading a module until its anchor element enters the viewport, retrying a failed load at most twice. @public */
export function registerLazyImport<T>(options: LazyImportOptions<T>): () => void {
  const el = readOwnerDocument(options.within).querySelector(`[data-ref='${CSS.escape(options.ref)}']`);
  if (!el) {
    console.warn(`[lazy] no [data-ref="${options.ref}"] in this document; "${options.ref}" will never load`);
    return () => {};
  }
  const existing = registeredImports.get(el);
  if (existing) return existing;

  const init: IntersectionObserverInit = {};
  if (options.rootMargin !== undefined) init.rootMargin = options.rootMargin;
  if (options.threshold !== undefined) init.threshold = options.threshold;

  const win = readOwnerWindow(el);

  const observerCtor = (win as Window & { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
  if (typeof observerCtor !== "function") {
    console.warn(`[lazy] IntersectionObserver is unavailable in this realm; "${options.ref}" will never load`);
    return () => {};
  }

  const report = (error: unknown) => {
    if (options.onError) options.onError(error);
    else console.error(`[lazy] "${options.ref}" failed to load`, error);
  };

  const lifetime = new AbortController();
  let attempts = 0;
  let retryId = 0;

  const observer = new observerCtor((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    attempts += 1;
    startLoad(options.load).then(
      (mod) => {
        if (lifetime.signal.aborted) return;
        try {
          options.init(mod, el);
        } catch (error) {
          // Caught here rather than left to the rejection handler below, which is a sibling of this
          // callback and not downstream of it — a throw here would land nowhere.
          report(error);
        }
      },
      (error) => {
        report(error);
        if (lifetime.signal.aborted || attempts >= LAZY_MAX_ATTEMPTS) return;
        // warden-allow forge-client-timer-cleared — the disposer clears `retryId`
        retryId = win.setTimeout(() => {
          retryId = 0;
          if (!lifetime.signal.aborted) observer.observe(el);
        }, LAZY_RETRY_DELAY_MS);
      },
    );
  }, init);
  observer.observe(el);

  const dispose = () => {
    if (registeredImports.get(el) === dispose) registeredImports.delete(el);
    lifetime.abort();
    win.clearTimeout(retryId);
    observer.disconnect();
  };
  registeredImports.set(el, dispose);
  return dispose;
}
