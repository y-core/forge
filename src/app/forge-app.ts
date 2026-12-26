import type { MatchData, Middleware, RequestHandler } from "@remix-run/fetch-router";
import { createRouter, RequestContext } from "@remix-run/fetch-router";
import { RoutePattern } from "@remix-run/route-pattern";
import type { Match, MatcherLimits, Matcher, MultiMatcher } from "@remix-run/route-pattern/match";
import { createMatcher, createMultiMatcher, MatcherResourceError } from "@remix-run/route-pattern/match";

import { disclosedErrorMessage } from "#relax/error-page";

import { resolveConfig } from "../config/config";
import { retrieveConfig } from "../config/registry";
import { createContextVar } from "../context/accessor";
import { mergePendingHeaders } from "../context/pending-headers";
import { matchedRoutePattern } from "../context/route-pattern";
import type { AppContext } from "../context/types";
import { ConfigKey, EnvKey, ExecutionContextKey, getAppContext } from "../context/types";
import { createCsrfFinalVerify } from "../form/csrf";
import { formRefusalStatus } from "../form/parse-form-data";
import { CacheControl, Vary } from "../http/headers";
import { rebuildResponse } from "../http/rebuild";
import { createLogger } from "../logging/logger";
import { requestLog } from "../logging/request-logger";
import { serializeError } from "../logging/serialize-error";
import type { Logger } from "../logging/types";
import { convertToError } from "../result/result";
import { createRefusalAnswer } from "../security/refusal";
import { requestIdCtx } from "../security/request-id";
import { isClientGone } from "./client-gone";
import { createErrorLog } from "./error-log";
import { fallbackErrorDocument } from "./error-page";
import { baselineHeadersFor, hardenedText, withBaselineHeaders } from "./hardened-response";
import { shellCtx } from "./shell";
import type { PageShell } from "./types";
import type { GlobalMiddlewareEntry, MethodMismatch, RequestState } from "./types";

// Each outranks `Cache-Control` at the CDN that reads it, so a `private` beside one keeps nothing out of a shared cache.
const CDN_CACHE_HEADERS = ["cdn-cache-control", "cloudflare-cdn-cache-control", "surrogate-control"] as const;

/** `res` without the headers that let a CDN store it whatever its `Cache-Control` says. @internal */
export function withoutCdnCaching(res: Response): Response {
  if (!CDN_CACHE_HEADERS.some((name) => res.headers.has(name))) return res;
  const headers = new Headers(res.headers);
  for (const name of CDN_CACHE_HEADERS) headers.delete(name);
  return rebuildResponse(res, headers);
}

function privatizeCookieResponse(res: Response): Response {
  if (res.headers.getSetCookie().length === 0) return res;
  const cacheControl = new CacheControl(res.headers.get("cache-control") ?? "");
  const shared = Boolean(cacheControl.public) || cacheControl.sMaxage !== undefined;
  const fresh = cacheControl.maxAge !== undefined || res.headers.has("expires");
  const cdnHeaders = CDN_CACHE_HEADERS.filter((name) => res.headers.has(name));
  const demoted = shared || ((fresh || cdnHeaders.length > 0) && !cacheControl.private && !cacheControl.noStore);
  if (!demoted && cdnHeaders.length === 0) return res;
  const headers = new Headers(res.headers);
  for (const name of cdnHeaders) headers.delete(name);
  if (demoted) {
    delete cacheControl.public;
    delete cacheControl.sMaxage;
    cacheControl.private = true;
    headers.set("cache-control", cacheControl.toString());
  }
  return rebuildResponse(res, headers);
}

function foldMergedVary(response: Response, headers: Headers): void {
  const merged = headers.get("vary");
  if (merged === null || merged === response.headers.get("vary")) return;
  const vary = new Vary(merged);
  headers.set("vary", vary.has("*") ? "*" : vary.toString());
}

const MATCHER_LIMITS: MatcherLimits = { maxPatternSize: 4096, maxMatcherSize: 1024 * 1024, maxMatchWork: 200_000 };

const CATCH_ALL_PATTERNS = new Set(["*", "/*"]);

/** Whether a `use()` path covers every path. @internal */
export function isCatchAllPattern(path: string): boolean {
  return CATCH_ALL_PATTERNS.has(path);
}

function toPatternSource(path: string): string {
  if (path.endsWith("/*")) return `${path.slice(0, -2)}(/*)`;
  return path;
}

function assertGuardPattern(path: string): void {
  if (isCatchAllPattern(path)) return;
  if (!(path.endsWith("/*") ? path.slice(0, -2) : path).includes("*")) return;
  throw new Error(
    `Forge.use: "${path}" is not a supported guard pattern. Use "*" to guard every path, or a "/prefix/*" suffix to guard a prefix; a "*" anywhere else matches only the prefix and its descendants, never a longer sibling segment.`,
  );
}

/** Compiles `use()` paths into one matcher, or `null` when any of them is the catch-all. @internal */
export function compileGuardMatcher(paths: readonly string[]): Matcher<string> | MultiMatcher<null> | null {
  for (const path of paths) assertGuardPattern(path);
  if (paths.some(isCatchAllPattern)) return null;
  if (paths.length === 1) return createMatcher(toPatternSource(paths[0] as string), { limits: MATCHER_LIMITS });
  const multi = createMultiMatcher<null>({ limits: MATCHER_LIMITS });
  for (const path of paths) multi.add(toPatternSource(path), null);
  return multi;
}

function urlRewriteError(): Error {
  return new Error(
    "Forge: context.url changed after route resolution — it is read-only once forge has the request. Rewrite the URL in the Worker's fetch export and pass app.fetch a rebuilt Request.",
  );
}

const resolvedUrlCtx = createContextVar<{ url: URL; href: string }>("forgeResolvedUrl");

/** Set where the request resolves to a route `applyAssets` mapped, never to an app's own route of the same pattern. @internal */
export const assetsRouteCtx = createContextVar<true>("forgeAssetsRoute");

/** Set once the error boundary has logged an unhandled error for this request and answered it. @internal */
export const unhandledErrorCtx = createContextVar<true>("forgeUnhandledError");

function assertUrlUnchanged(context: RequestContext): void {
  const resolved = resolvedUrlCtx.getOptional(context);
  if (resolved === undefined || (resolved.url === context.url && resolved.href === context.url.href)) return;
  throw urlRewriteError();
}

function checkedStep(step: (...args: Parameters<Middleware>) => ReturnType<Middleware>): Middleware {
  return (context, next) => {
    assertUrlUnchanged(context);
    return step(context, next);
  };
}

function checkingRoutes(inner: MultiMatcher<MatchData>): MultiMatcher<MatchData> {
  return {
    ignoreCase: inner.ignoreCase,
    add: (pattern, data) =>
      inner.add(pattern, {
        ...data,
        middleware: data.middleware?.map(checkedStep),
        handler: (context) => {
          assertUrlUnchanged(context);
          return data.handler(context);
        },
      }),
    match: (url, options) => inner.match(url, options),
    matchAll: (url, options) => inner.matchAll(url, options),
  };
}

function memoizingMatcher(inner: MultiMatcher<MatchData>): MultiMatcher<MatchData> {
  const resolved = new WeakMap<URL, { href: string; matches?: Match<string, MatchData>[] }>();
  return {
    ignoreCase: inner.ignoreCase,
    add: (pattern, data) => inner.add(pattern, data),
    match: (url, options) => inner.match(url, options),
    matchAll(url, options) {
      if (typeof url === "string" || options !== undefined) return inner.matchAll(url, options);
      let entry = resolved.get(url);
      if (entry === undefined) {
        entry = { href: url.href };
        resolved.set(url, entry);
      } else if (entry.href !== url.href) {
        throw urlRewriteError();
      }
      entry.matches ??= inner.matchAll(url);
      return entry.matches;
    },
  };
}

function makeErrorContext<Bindings>(request: Request, env: Bindings, executionCtx: ExecutionContext): AppContext<Bindings> {
  const ctx = new RequestContext(request);
  ctx.set(EnvKey, env, { property: "env" });
  ctx.set(ExecutionContextKey, executionCtx, { property: "executionCtx" });
  return getAppContext<Bindings>(ctx);
}

/** The forge application object — a Workers-native request router with an error boundary. @public */
export class Forge<Bindings extends object = Record<string, unknown>> {
  private readonly _assetsPatterns = new WeakSet<RoutePattern>();
  private _failureAnswer: ((context: AppContext<Bindings>) => Response | null) | undefined;
  private readonly _globals: GlobalMiddlewareEntry[] = [];
  private readonly _logger: Logger | ((env: Bindings) => Logger);
  private readonly _matcher: MultiMatcher<MatchData>;
  private readonly _setup: ReturnType<typeof createRouter>;
  private readonly _requestState = new WeakMap<Request, RequestState<Bindings>>();
  private readonly _sentErrorBodies = new WeakSet<ReadableStream>();
  private _router?: ReturnType<typeof createRouter>;
  private _onError?: (err: Error, c: AppContext<Bindings>) => Response | Promise<Response>;
  private _notFound?: (c: AppContext<Bindings>, config: unknown) => Response | Promise<Response>;
  private _methodMismatch: MethodMismatch = "notFound";
  private _shell?: PageShell<Bindings>;

  constructor(logger?: Logger | ((env: Bindings) => Logger)) {
    this._logger = logger ?? createLogger("app");
    this._matcher = createMultiMatcher<MatchData>({ limits: MATCHER_LIMITS });
    this._setup = createRouter({ matcher: checkingRoutes(this._matcher) });
  }

  /** Registers the answer to an error a request throws, in place of forge's `500` page; that page still answers when it throws, or returns anything but a `Response` whose body is unsent. */
  setOnError(fn: (err: Error, c: AppContext<Bindings>) => Response | Promise<Response>): void {
    this._onError = fn;
  }

  /** Registers the answer to an unmatched URL, replacing the hardened `404`; a method mismatch reaches it too unless `setMethodMismatch` says otherwise. */
  setNotFound(fn: (c: AppContext<Bindings>, config: unknown) => Response | Promise<Response>): void {
    this._notFound = fn;
  }

  /** Chooses between hiding a method mismatch behind the not-found answer and advertising it as a `405`. */
  setMethodMismatch(mode: MethodMismatch): void {
    this._methodMismatch = mode;
  }

  /** Renders the app's not-found answer, or forge's default when none is registered. @internal */
  notFound(c: AppContext<Bindings>, config: unknown): Response | Promise<Response> {
    if (this._notFound) return this._notFound(c, config);
    return hardenedText(c, "Not Found", 404);
  }

  /** Registers the document shell every mounted page renders into — the single writer of that slot. */
  setShell(shell: PageShell<Bindings>): void {
    this._shell = shell;
  }

  /** Registers middleware on a path pattern, or on any pattern of an array; an empty array throws. */
  use(path: string | readonly string[], ...handlers: Middleware[]): void {
    if (this._router) {
      throw new Error(
        "Forge.use: called after the app served its first request — the middleware stack is fixed when the router is built, so this registration would never run. Register middleware before the first `fetch`.",
      );
    }
    const paths = typeof path === "string" ? [path] : path;
    if (paths.length === 0) {
      throw new Error(
        'Forge.use: the path list is empty, so these handlers would run on no request — pass "*" for every path, or the paths they guard.',
      );
    }
    this._globals.push({ matcher: compileGuardMatcher(paths), handlers });
  }

  /** Declarative, map-based route registration — the canonical way to add routes. @public */
  map(...args: Parameters<typeof this._setup.map>): ReturnType<typeof this._setup.map> {
    return this._setup.map(...args);
  }

  /** Maps the static-asset handler, recording its route so a request that resolves to it is told apart from the app's own. @internal */
  mapAssets(path: string, handler: RequestHandler): void {
    const pattern = RoutePattern.parse(path);
    this._assetsPatterns.add(pattern);
    this.map(pattern, handler);
  }

  /** Sets what the error boundary answers in place of the app's `onError` response, whatever its status; `null` keeps that response. @internal */
  replaceFailures(answer: (context: AppContext<Bindings>) => Response | null): void {
    this._failureAnswer = answer;
  }

  /** Builds the dispatching router once, with a static middleware stack. */
  private _buildRouter(): ReturnType<typeof createRouter> {
    const routeMatcher = memoizingMatcher(this._matcher);

    const provideRequestState: Middleware = (context, next) => {
      const state = this._requestState.get(context.request);
      if (!state) {
        throw new Error(
          "Forge: per-request state missing — the request object was replaced between fetch() and routing. This breaks env/config propagation and likely indicates an incompatible @remix-run/fetch-router version.",
        );
      }
      context.set(EnvKey, state.env, { property: "env" });
      context.set(ExecutionContextKey, state.executionCtx, { property: "executionCtx" });
      context.set(ConfigKey, state.config, { property: "config" });
      if (this._shell) shellCtx.set(context, this._shell);
      return next();
    };

    const applyHeaders: Middleware = async (context, next) => {
      const res = await next();
      const headers = mergePendingHeaders(context, res);
      if (headers === null) return privatizeCookieResponse(res);
      foldMergedVary(res, headers);
      return privatizeCookieResponse(rebuildResponse(res, headers));
    };

    // fetch-router's own pick: the most specific match can be another method's route, and `fetch` has already made HEAD a GET.
    const resolveRoute: Middleware = (context, next) => {
      resolvedUrlCtx.set(context, { url: context.url, href: context.url.href });
      let matches: Match<string, MatchData>[];
      try {
        matches = routeMatcher.matchAll(context.url);
      } catch (err) {
        // Left unset for dispatch's own uncached `matchAll` to re-throw inside `createRequestLogger`, which records the failure.
        if (err instanceof MatcherResourceError) return next();
        throw err;
      }
      const route = matches.find(({ data }) => data.method === context.method || data.method === "ANY");
      if (route) {
        matchedRoutePattern.set(context, route.data.pattern.source);
        if (this._assetsPatterns.has(route.data.pattern)) assetsRouteCtx.set(context, true);
      }
      return next();
    };

    const guarded: Middleware[] = this._globals.flatMap(({ matcher, handlers }) => {
      if (matcher === null) return handlers.map(checkedStep);
      const verdicts = new WeakMap<RequestContext, boolean>();
      const matchesRequest = (context: RequestContext): boolean => {
        const cached = verdicts.get(context);
        if (cached !== undefined) return cached;
        const verdict = matcher.match(context.url) !== null;
        verdicts.set(context, verdict);
        return verdict;
      };
      return handlers
        .map(
          (handler): Middleware =>
            (context, next) =>
              matchesRequest(context) ? handler(context, next) : next(),
        )
        .map(checkedStep);
    });

    const csrfFinal = createCsrfFinalVerify(createRefusalAnswer<Bindings>());
    const csrfVerify = checkedStep(csrfFinal.verify);

    const errorBoundary: Middleware = async (context, next) => {
      try {
        return await next();
      } catch (err) {
        return this.handleError(convertToError(err), getAppContext<Bindings>(context));
      }
    };

    const answerMethodMismatch: Middleware = async (context, next) => {
      const res = await next();
      if (res.status !== 405) return res;
      assertUrlUnchanged(context);
      const matches = routeMatcher.matchAll(context.url);
      if (matches.length === 0) return res;
      // Sound only because `fetch` rewrites HEAD to GET: the router's dispatch loop breaks on its
      // HEAD fallback, so a surviving HEAD would make this rewrite a handler's own answer.
      if (matches.some(({ data }) => data.method === "ANY" || data.method === context.method)) return res;
      const allow = res.headers.get("allow");
      await res.body?.cancel();
      if (this._methodMismatch === "notFound") {
        const c = getAppContext<Bindings>(context);
        return this.notFound(c, c.config);
      }
      return hardenedText(context, "Method Not Allowed", 405, allow === null ? undefined : { allow });
    };

    // Ahead of dispatch, whose `matchAll` would read a replacement URL object as a fresh request's.
    const refuseRewrittenUrl = checkedStep((_context, next) => next());

    const defaultHandler: RequestHandler = (context) => {
      const c = getAppContext<Bindings>(context);
      return this.notFound(c, c.config);
    };

    return createRouter({
      matcher: routeMatcher,
      defaultHandler,
      // Twice deliberately: the inner boundary keeps an error response flowing back out through guards
      // that queue `set-cookie` after `next()`; the outer one catches a guard's own throw.
      middleware: [
        provideRequestState,
        applyHeaders,
        errorBoundary,
        resolveRoute,
        csrfFinal.open,
        ...guarded,
        csrfVerify,
        errorBoundary,
        answerMethodMismatch,
        refuseRewrittenUrl,
      ],
    });
  }

  /** Handles a Workers `fetch` event. */
  async fetch(request: Request, env: Bindings, executionCtx: ExecutionContext): Promise<Response> {
    // Thrown rather than stubbed: a no-op `waitUntil` drops the request-log flush, the schema
    // observation and every consumer `waitUntil` with no signal of any kind.
    if (executionCtx === undefined || executionCtx === null) {
      throw new Error(
        "Forge.fetch: `executionCtx` is required — export `{ fetch: (req, env, ctx) => app.fetch(req, env, ctx) }`, not the two-argument form. Without it every `waitUntil` is discarded: request logs never flush, the D1 schema observation never lands, and audit writes are lost.",
      );
    }

    const isHead = request.method.toUpperCase() === "HEAD";
    // Copy-construct rather than rebuild from url + headers, so `signal`, `cf`, `redirect` and
    // `credentials` carry into the handler. Safe only because HEAD carries no body.
    const req = isHead ? new Request(request, { method: "GET" }) : request;

    try {
      // Inside the try so a deployment defect produces the app's own error page rather than
      // escaping `fetch` and letting the runtime render its own untouchable one.
      const config = resolveConfig(retrieveConfig(this), (env ?? {}) as object);
      this._requestState.set(req, { env, executionCtx, config });
      this._router ??= this._buildRouter();

      const res = await this._router.fetch(req);
      return isHead ? await this._toHeadResponse(res) : res;
    } catch (err) {
      const res = await this.handleError(convertToError(err), makeErrorContext(request, env, executionCtx));
      return isHead ? await this._toHeadResponse(res) : res;
    }
  }

  /** Strips the body from a derived GET response, canceling the stream it abandons. */
  private async _toHeadResponse(res: Response): Promise<Response> {
    try {
      await res.body?.cancel();
    } catch {
      // The GET never cancels this body, so a failure to cancel it says nothing about the route.
    }
    return new Response(null, { status: res.status, headers: res.headers });
  }

  /** Answers a thrown error as the boundary does: logged once, then the app's `onError`. @internal */
  async handleError(err: Error, context: AppContext<Bindings>): Promise<Response> {
    if (isClientGone(context, err)) return new Response(null, { status: 499 });
    const refused = formRefusalStatus(err);
    if (refused !== null) return hardenedText(context, refused === 413 ? "Payload Too Large" : "Bad Request", refused);
    unhandledErrorCtx.set(context, true);
    const log = createErrorLog(() => requestLog.getOptional(context)?.child({ source: "app" }) ?? this._fallbackLogger(context.env));
    log.error("Unhandled error", { thrown: serializeError(err) });
    const res = await this._renderError(err, context, log);
    // Nothing else covers the core: `createRequestLogger`'s `finally` has already run on the guard-throw path,
    // and the fallback logger has no middleware to flush it at all.
    const flush = log.flush();
    try {
      context.executionCtx.waitUntil(flush);
    } catch {
      await flush;
    }
    const replacement = this._failureAnswer?.(context) ?? null;
    if (replacement === null) return res;
    await res.body?.cancel().catch(() => {});
    return replacement;
  }

  /** `createApp`'s logger for a request no request logger reached, built from that request's env when it is a function. */
  private _fallbackLogger(env: Bindings): Logger {
    if (typeof this._logger !== "function") return this._logger;
    try {
      return this._logger(env);
    } catch (err) {
      const log = createLogger("app");
      log.error("createApp logger threw", { thrown: serializeError(err) });
      return log;
    }
  }

  /** Why no response can be built from what `onError` answered, or `null`; a body it accepts counts as sent from then on. */
  private _unusableAnswer(answer: unknown): string | null {
    if (!(answer instanceof Response)) return "it returned no Response";
    if (answer.type === "error") return "it returned Response.error(), which has no status to send";
    if (answer.body === null) return null;
    if (answer.bodyUsed || answer.body.locked || this._sentErrorBodies.has(answer.body)) {
      return "its body was already sent or read — return a new Response on every call";
    }
    this._sentErrorBodies.add(answer.body);
    return null;
  }

  private async _renderError(err: Error, context: AppContext<Bindings>, log: Pick<Logger, "error">): Promise<Response> {
    if (this._onError) {
      try {
        const answer: unknown = await this._onError(err, context);
        const unusable = this._unusableAnswer(answer);
        if (unusable === null) return withBaselineHeaders(context, answer as Response);
        log.error("onError override answered no usable Response", { reason: unusable, original: serializeError(err) });
      } catch (overrideErr) {
        log.error("onError override threw", { thrown: serializeError(overrideErr), original: serializeError(err) });
      }
    }
    const reference = requestIdCtx.getOptional(context);
    return new Response(fallbackErrorDocument(err, reference, disclosedErrorMessage), {
      status: 500,
      headers: { ...baselineHeadersFor(context), "content-type": "text/html; charset=utf-8", ...(reference ? { "x-request-id": reference } : {}) },
    });
  }

  /** Convenience method for testing: builds a `Request` from `path` and dispatches it. */
  async request(path: string, init: RequestInit = {}, env: Bindings = {} as Bindings): Promise<Response> {
    const url = path.startsWith("http") ? path : `http://localhost${path}`;
    const request = new Request(url, init);
    const pending: Promise<unknown>[] = [];
    const testCtx = {
      waitUntil: (p: Promise<unknown>) => {
        pending.push(p);
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const res = await this.fetch(request, env, testCtx);
    if (pending.length > 0) {
      await Promise.all(pending);
    }
    return res;
  }
}
