/** A flat map of `hx-*` attributes. @public */
export type HxAttrs = Record<string, string>;

/** The htmx attributes `createHxAttrs` can emit. @public */
export interface HxAttrsProps {
  get?: string;
  post?: string;
  put?: string;
  patch?: string;
  delete?: string;
  target?: string;
  swap?: string;
  select?: string;
  selectOob?: string;
  trigger?: string;
  include?: string;
  indicator?: string;
  disable?: string;
  sync?: string;
  confirm?: string;
  encoding?: string;
  pushUrl?: string;
  replaceUrl?: string;
  values?: Record<string, string>;
  headers?: Record<string, string>;
  boost?: boolean;
}

/** The `HX-*` request headers, read in one pass. @public */
export interface HxRequest {
  enabled: boolean;
  boosted: boolean;
  source: string;
  target: string;
  requestType: "full" | "partial" | "";
  currentUrl: string;
}

/** A flat map of `HX-*` response headers. @public */
export type HxResponseHeaders = Record<string, string>;

/** The htmx response directives `createHxHeaders` can emit. @public */
export interface HxResponseProps {
  redirect?: string;
  refresh?: boolean;
  pushUrl?: string;
  replaceUrl?: string;
  trigger?: string;
  retarget?: string;
  reswap?: string;
}

/** Overrides for the success/error/validation fragment renderers: class names, and the success marker attribute's name. @public */
export interface FragmentOptions {
  class?: string;
  successAttr?: string;
  ulClass?: string;
}
