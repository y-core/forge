import { createHxAttrs } from "./htmx-attrs";
import type { HxAttrs } from "./types";

/** Named `hx-swap` strategy constants (`innerHTML`, `outerHTML`, `beforeend`, …). @public */
export const SWAP = {
  innerHtml: "innerHTML",
  outerHtml: "outerHTML",
  beforeEnd: "beforeend",
  afterEnd: "afterend",
  beforeBegin: "beforebegin",
  delete: "delete",
  none: "none",
} as const;

function withQueryParam(path: string, key: string, value: string, extras?: Record<string, string>): string {
  const hashAt = path.indexOf("#");
  const fragment = hashAt === -1 ? "" : path.slice(hashAt);
  const beforeHash = hashAt === -1 ? path : path.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  const base = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const params = new URLSearchParams(queryAt === -1 ? "" : beforeHash.slice(queryAt + 1));
  for (const [name, extra] of Object.entries(extras ?? {})) params.set(name, extra);
  params.set(key, value);
  return `${base}?${params.toString()}${fragment}`;
}

interface LiveSearchProps {
  get: string;
  target: string;
  swap?: string;
  trigger?: string;
  pushUrl?: string;
}

/** Builds `hx-*` attributes for a debounced live-search input. @public */
export function createLiveSearchAttrs(p: LiveSearchProps): HxAttrs {
  return createHxAttrs({
    get: p.get,
    target: p.target,
    swap: p.swap ?? SWAP.innerHtml,
    trigger: p.trigger ?? "input changed delay:300ms, search",
    ...(p.pushUrl !== undefined ? { pushUrl: p.pushUrl } : {}),
  });
}

interface InlineValidationProps {
  get: string;
  target: string;
  swap?: string;
  trigger?: string;
  sync?: string;
}

/** Builds `hx-*` attributes for inline field validation on change/blur. @public */
export function createInlineValidationAttrs(p: InlineValidationProps): HxAttrs {
  return createHxAttrs({
    get: p.get,
    target: p.target,
    swap: p.swap ?? SWAP.outerHtml,
    trigger: p.trigger ?? "change delay:200ms, blur",
    sync: p.sync ?? "this:abort",
  });
}

interface PaginatedTableProps {
  get: string;
  target: string;
  page: number;
  pageParam?: string;
  query?: Record<string, string>;
  swap?: string;
}

/** Builds `hx-*` attributes for a pagination link, appending `?page=N` and preserving existing query. @public */
export function createPaginatedTableLinkAttrs(p: PaginatedTableProps): HxAttrs {
  const pageParam = p.pageParam ?? "page";
  const url = withQueryParam(p.get, pageParam, String(p.page), p.query);
  return createHxAttrs({ get: url, target: p.target, swap: p.swap ?? SWAP.outerHtml });
}

interface AsyncDialogTriggerProps {
  get: string;
  target: string;
  dialogId: string;
  swap?: string;
}

/** Builds `hx-*` plus `show-modal` invoker and ARIA attributes for a `<button type="button">` that opens and loads a dialog. @public */
export function createAsyncDialogTriggerAttrs(p: AsyncDialogTriggerProps): HxAttrs {
  return {
    ...createHxAttrs({ get: p.get, target: p.target, swap: p.swap ?? SWAP.innerHtml }),
    command: "show-modal",
    commandfor: p.dialogId,
    "aria-haspopup": "dialog",
    "aria-controls": p.dialogId,
  };
}

interface DependentSelectProps {
  get: string;
  target: string;
  swap?: string;
  trigger?: string;
}

/** Builds `hx-*` attributes for a dependent `<select>` that reloads on change. @public */
export function createDependentSelectAttrs(p: DependentSelectProps): HxAttrs {
  return createHxAttrs({ get: p.get, target: p.target, swap: p.swap ?? SWAP.outerHtml, trigger: p.trigger ?? "change" });
}

interface InfiniteScrollProps {
  get: string;
  target: string;
  swap?: string;
  select?: string;
}

/** Builds `hx-*` attributes for reveal-triggered infinite scroll. @public */
export function createInfiniteScrollAttrs(p: InfiniteScrollProps): HxAttrs {
  return createHxAttrs({
    get: p.get,
    target: p.target,
    swap: p.swap ?? SWAP.beforeEnd,
    trigger: "revealed",
    ...(p.select !== undefined ? { select: p.select } : {}),
  });
}

interface FormSubmitProps {
  post: string;
  target: string;
  swap?: string;
  disable?: string;
  encoding?: string;
  pushUrl?: string;
}

/** Builds `hx-*` attributes for an HTMX form submission that drops a second submit while one is inflight. @public */
export function createFormSubmitAttrs(p: FormSubmitProps): HxAttrs {
  return createHxAttrs({
    post: p.post,
    target: p.target,
    swap: p.swap ?? SWAP.outerHtml,
    disable: p.disable ?? "this",
    sync: "this:drop",
    ...(p.encoding !== undefined ? { encoding: p.encoding } : {}),
    ...(p.pushUrl !== undefined ? { pushUrl: p.pushUrl } : {}),
  });
}

interface OobSwapProps {
  strategy?: string;
  selector?: string;
}

function quoteTarget(selector: string): string {
  if (!selector.includes('"')) return `"${selector}"`;
  return selector.includes("'") ? `<${selector}/>` : `'${selector}'`;
}

/** Builds an `hx-swap-oob` attribute for an out-of-band swap, optionally scoped to a CSS selector. @public */
export function createOobSwapAttrs(p: OobSwapProps): HxAttrs {
  let value = p.strategy ?? "true";
  if (p.selector) {
    if (value === "true") value = "outerHTML";
    // htmx splits `style:selector` at the last colon before a space, so a value holding either takes its config form.
    value = p.selector.includes(":") || /\s/.test(value) ? `${value} target:${quoteTarget(p.selector)}` : `${value}:${p.selector}`;
  }
  return { "hx-swap-oob": value };
}

/** Builds an `hx-swap-oob` attribute that appends the marked element's children, never the element itself, to the selector's target. @public */
export function createOobAppendAttrs(selector: string): HxAttrs {
  return createOobSwapAttrs({ strategy: "beforeend", selector });
}
