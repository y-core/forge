import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import { dropNotModifiedCsp, setPendingHeader } from "../context/pending-headers";
import { base64urlEncode } from "../crypto/primitives/base64";
import { randomBytes } from "../crypto/primitives/bytes";
import { rebuildResponse } from "../http/rebuild";
import { nonceKey } from "./nonce";
import type {
  ApplySecurityHeadersOptions,
  CspDirectiveOptions,
  CspOptions,
  CspReportingOptions,
  CspSourceValue,
  HstsOptions,
  PermissionsPolicyOptions,
  SecurityHeadersOptions,
  TrustedTypesOptions,
} from "./types";
import { UNSAFE_CSP_SOURCES, unsafeInline } from "./unsafe";
import { isSerializedHttpsOrigin } from "./url";

const CSP_DIRECTIVES = ["scriptSrc", "connectSrc", "frameSrc", "imgSrc", "styleSrc", "fontSrc", "workerSrc", "childSrc"] as const;

type CspDirective = (typeof CSP_DIRECTIVES)[number];

const CSP_DIRECTIVE_FIELDS = [...CSP_DIRECTIVES, "formAction", "trustedTypes"] as const;

const FORM_ACTION_DEFAULT: readonly string[] = ["'self'"];

// Unreachable to a caller, like `NONCE_PLACEHOLDER`: a form-action entry must pass `isSerializedHttpsOrigin`, which refuses control characters.
const FORM_ACTION_PLACEHOLDER = "\u0001";

const CSP_DEFAULTS: Readonly<Partial<Record<CspDirective, readonly CspSourceValue[]>>> = {
  scriptSrc: ["'self'", nonceKey],
  connectSrc: ["'self'"],
  frameSrc: ["'self'"],
  imgSrc: ["'self'", "data:"],
  styleSrc: ["'self'"],
  fontSrc: ["'self'"],
};

const CSP_SOURCE_TOKEN = /^[\x21-\x7e]+$/;

const CSP_HASH_SOURCE = /^'(sha256|sha384|sha512)-/i;

// Tighter than `CSP_SOURCE_TOKEN`, which admits `'` and would let a caller close the quoted
// nonce source and append a further one — `'unsafe-inline'` among them.
const CSP_NONCE_VALUE = /^[A-Za-z0-9+/_-]+={0,2}$/;

const FORBIDDEN_CSP_SOURCES: ReadonlyMap<string, string> = new Map(UNSAFE_CSP_SOURCES.map((s) => [s.token, s.exportName]));

const TRUSTED_TYPES_POLICY_NAME = /^[A-Za-z0-9\-#=_/@.%]+$/;

const CSP_REPORTING_GROUP = /^[a-z][a-z0-9_-]*$/;

const CSP_REPORTING_GROUP_DEFAULT = "csp-endpoint";

const CSP_REPORTING_ENDPOINT_FORBIDDEN = [";", ",", '"', "\\"] as const;

const ROOT_RELATIVE_PARSE_BASE = "https://h.invalid";

const PERMISSIONS_POLICY_FEATURES = ["camera", "microphone", "geolocation", "payment"] as const;

const PERMISSIONS_POLICY_KEYWORDS: readonly string[] = ["self", "*", "src"];

// ASCII host labels only (no quote, backslash or whitespace), so an origin cannot close its quoted
// string and append a feature; `isPermissionsPolicyOrigin` range-checks the port and parses IPv6.
const PERMISSIONS_POLICY_ORIGIN =
  /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:\*\.)?(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*|(\[[0-9A-Fa-f:.]+\]))(?::(\d{1,5}))?$/;

function isPermissionsPolicyOrigin(source: string): boolean {
  const match = PERMISSIONS_POLICY_ORIGIN.exec(source);
  if (!match) return false;
  const [, ipv6, port] = match;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
  return ipv6 === undefined || URL.canParse(`http://${ipv6}/`);
}

function renderAllowlist(feature: string, sources?: string[]): string {
  if (!sources || sources.length === 0) return "()";
  const rendered = sources.map((source) => {
    if (PERMISSIONS_POLICY_KEYWORDS.includes(source)) return source;
    if (isPermissionsPolicyOrigin(source)) return `"${source}"`;
    throw new Error(
      `Invalid permissionsPolicy.${feature} entry ${JSON.stringify(source)}: must be self, *, src or an origin scheme://host[:port], optionally *. before the host`,
    );
  });
  return `(${rendered.join(" ")})`;
}

function buildPermissionsPolicy(o?: PermissionsPolicyOptions): string {
  return PERMISSIONS_POLICY_FEATURES.map((f) => `${f}=${renderAllowlist(f, o ? o[f] : undefined)}`).join(", ");
}

const secureHeadersNonce = createContextVar<string>("secureHeadersNonce");

const securityHeadersBase = createContextVar<SecurityHeadersOptions>("secureHeadersOptions");

const secureHeadersCsp = createContextVar<readonly HeaderEntry[]>("secureHeadersCsp");

const secureHeadersFormActionAdded = createContextVar<readonly string[]>("secureHeadersFormActionAdded");

/** Returns the CSP nonce `createSecurityHeaders` set for the current request, or `""` when it has not run. @public */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for nonce access
export function getNonce(c: RequestContext<any, any>): string {
  return secureHeadersNonce.getOptional(c) ?? "";
}

function assertValidDirective(name: string, sources: readonly CspSourceValue[]): void {
  for (const source of sources) {
    if (typeof source !== "string") continue;
    if (source.trim() === "") {
      throw new Error(`Invalid CSP directive "${name}": source entries must be non-empty strings`);
    }
    if (!CSP_SOURCE_TOKEN.test(source) || source.includes(";") || source.includes(",")) {
      throw new Error(
        `Invalid CSP directive "${name}": source entries must be single CSP source tokens (no whitespace, ';', ',' or control characters)`,
      );
    }
    const lowered = source.toLowerCase();
    const exportName = FORBIDDEN_CSP_SOURCES.get(lowered);
    if (exportName) {
      throw new Error(
        `Invalid CSP directive "${name}": ${lowered} is never permitted as a string — import ${exportName} from "@y-core/forge/security" to opt in deliberately`,
      );
    }
  }
  if (sources.includes(unsafeInline)) {
    const ignoredBy = sources.some((s) => s === nonceKey || (typeof s === "string" && CSP_HASH_SOURCE.test(s)));
    if (ignoredBy) {
      throw new Error(
        `Invalid CSP directive "${name}": unsafeInline has no effect beside a nonce or hash source, which CSP Level 3 has the browser ignore it next to — remove the nonce or hash from this directive, or remove unsafeInline`,
      );
    }
  }
}

function resolveCspSources(name: CspDirective, options: CspDirectiveOptions): readonly CspSourceValue[] {
  return options[name] ?? CSP_DEFAULTS[name] ?? [];
}

function assertValidFormAction(name: string, sources: readonly unknown[] | undefined): void {
  if (sources === undefined) return;
  if (sources.length === 0) {
    throw new Error(`Invalid CSP directive "${name}": form-action lists no source — list 'self', an https origin, or both`);
  }
  for (const source of sources) {
    if (typeof source === "string" && (source === "'self'" || isSerializedHttpsOrigin(source))) continue;
    const shown = typeof source === "string" ? JSON.stringify(source) : "a placeholder symbol";
    throw new Error(
      `Invalid CSP directive "${name}": ${shown} is not 'self' or a serialized https origin — form-action admits no wildcard, scheme, keyword, path or placeholder (write an origin as "https://auth.example.com")`,
    );
  }
}

function resolveFormAction(options: CspDirectiveOptions): readonly string[] {
  return options.formAction ?? FORM_ACTION_DEFAULT;
}

function assertValidTrustedTypes(prefix: string, trustedTypes?: TrustedTypesOptions): void {
  if (!trustedTypes) return;
  for (const name of trustedTypes.policies) {
    if (!TRUSTED_TYPES_POLICY_NAME.test(name)) {
      throw new Error(`Invalid Trusted Types policy name ${JSON.stringify(name)}: must be one or more of A-Z a-z 0-9 - # = _ / @ . %`);
    }
  }
  if (trustedTypes.allowDuplicates && trustedTypes.policies.length === 0) {
    throw new Error(`Invalid ${prefix}trustedTypes: allowDuplicates needs at least one policy name`);
  }
}

function isValidCspReportingEndpoint(endpoint: string): boolean {
  if (!CSP_SOURCE_TOKEN.test(endpoint)) return false;
  if (CSP_REPORTING_ENDPOINT_FORBIDDEN.some((c) => endpoint.includes(c))) return false;
  if (endpoint.startsWith("/") && !endpoint.startsWith("//")) return URL.canParse(endpoint, ROOT_RELATIVE_PARSE_BASE);
  return URL.canParse(endpoint) && new URL(endpoint).protocol === "https:";
}

function assertValidCspReporting(reporting?: CspReportingOptions): void {
  if (!reporting) return;
  const { endpoint, group } = reporting;
  if (!isValidCspReportingEndpoint(endpoint)) {
    throw new Error(
      `Invalid CSP reporting endpoint ${JSON.stringify(endpoint)}: must be an absolute https URL or a root-relative path with no whitespace, ';', ',', '"' or '\\'`,
    );
  }
  if (group !== undefined && !CSP_REPORTING_GROUP.test(group)) {
    throw new Error(
      `Invalid CSP reporting group ${JSON.stringify(group)}: must be a lowercase letter followed by lowercase letters, digits, '_' or '-'`,
    );
  }
}

function assertValidCspDirectives(prefix: string, options: CspDirectiveOptions): void {
  for (const name of CSP_DIRECTIVES) {
    assertValidDirective(prefix + name, resolveCspSources(name, options));
  }
  assertValidFormAction(prefix + "formAction", options.formAction);
  assertValidTrustedTypes(prefix, options.trustedTypes);
}

function pickCspDirectives(options: CspDirectiveOptions): CspDirectiveOptions {
  const stated = CSP_DIRECTIVE_FIELDS.map((key) => [key, options[key]] as const).filter(([, value]) => value !== undefined);
  return Object.fromEntries(stated) as CspDirectiveOptions;
}

function resolveReportOnly(options: CspDirectiveOptions, reportOnly: CspDirectiveOptions): CspDirectiveOptions {
  return { ...pickCspDirectives(options), ...pickCspDirectives(reportOnly) };
}

const HSTS_DEFAULT_MAX_AGE = 63072000;

function assertValidHstsOptions(hsts?: false | HstsOptions): void {
  if (!hsts || hsts.maxAge === undefined) return;
  if (!Number.isInteger(hsts.maxAge) || hsts.maxAge < 0) {
    throw new Error(`Invalid HSTS maxAge ${String(hsts.maxAge)}: must be a non-negative integer number of seconds`);
  }
}

const CORP_VALUES: readonly string[] = ["same-origin", "same-site", "cross-origin"] satisfies NonNullable<
  SecurityHeadersOptions["crossOriginResourcePolicy"]
>[];

function assertValidCorp(value: unknown): void {
  if (value === undefined || (typeof value === "string" && CORP_VALUES.includes(value))) return;
  throw new Error(`Invalid crossOriginResourcePolicy ${JSON.stringify(value)}: must be one of ${CORP_VALUES.join(", ")}`);
}

function assertValidSecurityHeadersOptions(options: SecurityHeadersOptions = {}): void {
  assertValidCspDirectives("", options);
  if (options.reportOnly) assertValidCspDirectives("reportOnly.", resolveReportOnly(options, options.reportOnly));
  assertValidCspReporting(options.reporting);
  assertValidHstsOptions(options.hsts);
  assertValidCorp(options.crossOriginResourcePolicy);
}

function mergeHstsOptions(base: false | HstsOptions | undefined, extra: false | HstsOptions): false | HstsOptions {
  if (extra === false || !base) return extra;
  const stated = Object.entries(extra).filter(([, value]) => value !== undefined);
  return { ...base, ...Object.fromEntries(stated) };
}

function buildHsts(hsts: HstsOptions): string {
  const tokens = [`max-age=${hsts.maxAge ?? HSTS_DEFAULT_MAX_AGE}`];
  if (hsts.includeSubDomains !== false) tokens.push("includeSubDomains");
  if (hsts.preload !== false) tokens.push("preload");
  return tokens.join("; ");
}

function mergeTrustedTypes(base: TrustedTypesOptions | undefined, extra: TrustedTypesOptions): TrustedTypesOptions {
  if (!base) return extra;
  return {
    policies: [...base.policies, ...extra.policies],
    allowDuplicates: extra.allowDuplicates ?? base.allowDuplicates,
    require: extra.require ?? base.require,
  };
}

function mergeCspDirectives(base: CspDirectiveOptions, extra: CspDirectiveOptions, inherited: CspDirectiveOptions): CspDirectiveOptions {
  const merged: CspDirectiveOptions = {};
  for (const key of CSP_DIRECTIVES) {
    const extraSources = extra[key];
    if (extraSources) merged[key] = [...(base[key] ?? inherited[key] ?? CSP_DEFAULTS[key] ?? []), ...extraSources];
  }
  if (extra.formAction)
    merged.formAction = [...new Set([...(base.formAction ?? inherited.formAction ?? FORM_ACTION_DEFAULT), ...extra.formAction])];
  if (extra.trustedTypes) merged.trustedTypes = mergeTrustedTypes(base.trustedTypes ?? inherited.trustedTypes, extra.trustedTypes);
  return merged;
}

/** Layers extra CSP sources onto a base policy, concatenating each directive's source list. @public */
export function mergeSecurityHeaders(base: SecurityHeadersOptions, extra: Partial<SecurityHeadersOptions>): SecurityHeadersOptions {
  const merged: SecurityHeadersOptions = { ...base, ...mergeCspDirectives(base, extra, {}) };
  if (extra.reportOnly) merged.reportOnly = { ...base.reportOnly, ...mergeCspDirectives(base.reportOnly ?? {}, extra.reportOnly, merged) };
  if (extra.reporting) merged.reporting = extra.reporting;
  if (extra.hsts !== undefined) merged.hsts = mergeHstsOptions(base.hsts, extra.hsts);
  if (extra.permissionsPolicy) merged.permissionsPolicy = { ...base.permissionsPolicy, ...extra.permissionsPolicy };
  if (extra.crossOriginOpenerPolicy !== undefined) merged.crossOriginOpenerPolicy = extra.crossOriginOpenerPolicy;
  if (extra.crossOriginResourcePolicy !== undefined) merged.crossOriginResourcePolicy = extra.crossOriginResourcePolicy;
  if (extra.crossOriginEmbedderPolicy !== undefined) merged.crossOriginEmbedderPolicy = extra.crossOriginEmbedderPolicy;
  if (extra.referrerPolicy !== undefined) merged.referrerPolicy = extra.referrerPolicy;
  return merged;
}

function generateNonce(): string {
  return base64urlEncode(randomBytes(16));
}

function renderCspValue(value: CspSourceValue, nonce: string): string {
  if (typeof value === "string") return value;
  if (value === nonceKey) return `'nonce-${nonce}'`;
  const entry = UNSAFE_CSP_SOURCES.find((s) => s.placeholder === value);
  if (!entry) throw new Error("Invalid CSP source: unknown placeholder symbol");
  return entry.token;
}

function renderCspValues(values: readonly CspSourceValue[], nonce: string): string {
  return values.map((v) => renderCspValue(v, nonce)).join(" ");
}

function renderTrustedTypes(trustedTypes: TrustedTypesOptions): string {
  const names = trustedTypes.policies.length === 0 ? "'none'" : trustedTypes.policies.join(" ");
  return `trusted-types ${names}${trustedTypes.allowDuplicates ? " 'allow-duplicates'" : ""}`;
}

function buildCsp(
  nonce: string,
  directives: CspDirectiveOptions,
  reporting: CspReportingOptions | undefined,
  disposition: "enforce" | "report",
): string {
  const scriptSrc = resolveCspSources("scriptSrc", directives);
  const connectSrc = resolveCspSources("connectSrc", directives);
  const frameSrc = resolveCspSources("frameSrc", directives);
  const imgSrc = resolveCspSources("imgSrc", directives);
  const styleSrc = resolveCspSources("styleSrc", directives);
  const fontSrc = resolveCspSources("fontSrc", directives);

  const parts: string[] = [
    `default-src 'self'`,
    `script-src ${renderCspValues(scriptSrc, nonce)}`,
    // No `'unsafe-inline'`: the JSX renderer drops the `style` prop to match this policy.
    `style-src ${renderCspValues(styleSrc, nonce)}`,
    `img-src ${renderCspValues(imgSrc, nonce)}`,
    `font-src ${renderCspValues(fontSrc, nonce)}`,
    `connect-src ${renderCspValues(connectSrc, nonce)}`,
    `form-action ${resolveFormAction(directives).join(" ")}${FORM_ACTION_PLACEHOLDER}`,
    `frame-ancestors 'none'`,
    `frame-src ${renderCspValues(frameSrc, nonce)}`,
    `object-src 'none'`,
    `base-uri 'self'`,
  ];
  if (disposition === "enforce") parts.push(`upgrade-insecure-requests`);
  if (directives.workerSrc) parts.push(`worker-src ${renderCspValues(directives.workerSrc, nonce)}`);
  if (directives.childSrc) parts.push(`child-src ${renderCspValues(directives.childSrc, nonce)}`);
  const { trustedTypes } = directives;
  if (trustedTypes && trustedTypes.require !== false) parts.push(`require-trusted-types-for 'script'`);
  if (trustedTypes) parts.push(renderTrustedTypes(trustedTypes));
  if (reporting) parts.push(`report-uri ${reporting.endpoint}`, `report-to ${reporting.group ?? CSP_REPORTING_GROUP_DEFAULT}`);
  return parts.join("; ");
}

// Unreachable to a caller: `CSP_SOURCE_TOKEN` is `/^[\x21-\x7e]+$/`, which excludes NUL.
const NONCE_PLACEHOLDER = "\0";

type HeaderEntry = readonly [string, string];

interface PrecomputedSecurityHeaders {
  cspEntries: readonly HeaderEntry[];
  staticEntries: readonly HeaderEntry[];
}

function precomputeCspHeaders(options: CspOptions): readonly HeaderEntry[] {
  const { reporting, reportOnly } = options;
  const entries: HeaderEntry[] = [["content-security-policy", buildCsp(NONCE_PLACEHOLDER, options, reporting, "enforce")]];
  if (reportOnly) {
    entries.push(["content-security-policy-report-only", buildCsp(NONCE_PLACEHOLDER, resolveReportOnly(options, reportOnly), reporting, "report")]);
  }
  if (reporting) entries.push(["reporting-endpoints", `${reporting.group ?? CSP_REPORTING_GROUP_DEFAULT}="${reporting.endpoint}"`]);
  return Object.freeze(entries);
}

const NOSNIFF: HeaderEntry = ["x-content-type-options", "nosniff"];

// Inert on a subresource, which takes its policy from the document; `sandbox` is what stops an SVG
// opened as a page from running script.
const ASSET_CSP: HeaderEntry = ["content-security-policy", "default-src 'none'; frame-ancestors 'none'; sandbox"];

function buildHstsEntries(options: SecurityHeadersOptions): HeaderEntry[] {
  const hsts = options.hsts ?? {};
  return hsts === false ? [] : [["strict-transport-security", buildHsts(hsts)]];
}

function buildCorpEntry(options: SecurityHeadersOptions): HeaderEntry {
  return ["cross-origin-resource-policy", options.crossOriginResourcePolicy ?? "same-origin"];
}

function precomputeSecurityHeaders(options: SecurityHeadersOptions = {}): PrecomputedSecurityHeaders {
  const entries: HeaderEntry[] = [
    ...buildHstsEntries(options),
    ["referrer-policy", options.referrerPolicy ?? "strict-origin-when-cross-origin"],
    NOSNIFF,
    ["permissions-policy", buildPermissionsPolicy(options.permissionsPolicy)],
    ["x-frame-options", "DENY"],
    ["cross-origin-opener-policy", options.crossOriginOpenerPolicy ?? "same-origin"],
    buildCorpEntry(options),
  ];
  // COEP is opt-in: `require-corp` breaks every subresource lacking CORP/CORS opt-in.
  if (options.crossOriginEmbedderPolicy) {
    entries.push(["cross-origin-embedder-policy", options.crossOriginEmbedderPolicy]);
  }
  return { cspEntries: precomputeCspHeaders(options), staticEntries: Object.freeze(entries) };
}

/** The request-independent headers a static file served without the Worker carries, under the same options the middleware takes. @public */
export function listAssetSecurityHeaders(options: SecurityHeadersOptions = {}): readonly (readonly [name: string, value: string])[] {
  assertValidHstsOptions(options.hsts);
  assertValidCorp(options.crossOriginResourcePolicy);
  return [...buildHstsEntries(options), NOSNIFF, buildCorpEntry(options), ASSET_CSP];
}

function renderCspHeaders(entries: readonly HeaderEntry[], nonce: string, added: readonly string[]): HeaderEntry[] {
  const formActionAdded = added.length === 0 ? "" : ` ${added.join(" ")}`;
  return entries.map(
    ([name, value]) => [name, value.replaceAll(NONCE_PLACEHOLDER, () => nonce).replaceAll(FORM_ACTION_PLACEHOLDER, () => formActionAdded)] as const,
  );
}

function renderSecurityHeaders(precomputed: PrecomputedSecurityHeaders, nonce: string): HeaderEntry[] {
  return [...renderCspHeaders(precomputed.cspEntries, nonce, []), ...precomputed.staticEntries];
}

/** Applies forge's security headers to `response`, a `304` getting no CSP, and mints a nonce when `options.nonce` is omitted. @public */
export function applySecurityHeaders(response: Response, options?: ApplySecurityHeadersOptions): Response {
  const { nonce = generateNonce(), ...headerOptions } = options ?? {};
  if (!CSP_NONCE_VALUE.test(nonce)) {
    throw new Error("Invalid CSP nonce: must be a non-empty base64 or base64url value (no quotes, whitespace or CSP separators)");
  }
  assertValidSecurityHeadersOptions(headerOptions);
  const headers = new Headers(response.headers);
  const ownCsp = response.headers.get("content-security-policy");
  for (const [name, value] of renderSecurityHeaders(precomputeSecurityHeaders(headerOptions), nonce)) {
    headers.set(name, value);
  }
  if (ownCsp !== null) headers.append("content-security-policy", ownCsp);
  dropNotModifiedCsp(response.status, headers);
  return rebuildResponse(response, headers);
}

/** Middleware applying CSP with a per-request nonce, HSTS, and the rest of forge's security headers; a `304` carries no CSP. @public */
export function createSecurityHeaders(options?: SecurityHeadersOptions): Middleware {
  const base = options ?? {};
  assertValidSecurityHeadersOptions(base);
  const precomputed = precomputeSecurityHeaders(base);

  return async (context, next) => {
    const nonce = generateNonce();
    secureHeadersNonce.set(context, nonce);
    securityHeadersBase.set(context, base);
    secureHeadersCsp.set(context, precomputed.cspEntries);

    // Queued before `next()` so the headers still reach the error page when anything deeper throws.
    for (const [name, value] of renderSecurityHeaders(precomputed, nonce)) {
      setPendingHeader(context, name, value);
    }

    return next();
  };
}

/** Route middleware laying `extra` over the app's CSP options and re-queuing the CSP family under the request's nonce. @public */
export function createRouteSecurityHeaders(extra: CspOptions): Middleware {
  assertValidSecurityHeadersOptions(extra);
  const precomputedByBase = new WeakMap<SecurityHeadersOptions, readonly HeaderEntry[]>();

  return async (context, next) => {
    const base = securityHeadersBase.getOptional(context);
    const nonce = secureHeadersNonce.getOptional(context);
    if (base === undefined || nonce === undefined) {
      throw new Error("createRouteSecurityHeaders: createSecurityHeaders must run earlier on this request");
    }
    let entries = precomputedByBase.get(base);
    if (!entries) {
      const merged = mergeSecurityHeaders(base, extra);
      assertValidSecurityHeadersOptions(merged);
      entries = precomputeCspHeaders(merged);
      precomputedByBase.set(base, entries);
    }
    secureHeadersCsp.set(context, entries);
    for (const [name, value] of renderCspHeaders(entries, nonce, secureHeadersFormActionAdded.getOptional(context) ?? [])) {
      setPendingHeader(context, name, value);
    }
    return next();
  };
}

/** Adds one https origin to this request's `form-action`, re-queuing the CSP family under the request's nonce. @public */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function addFormActionOrigin(c: RequestContext<any, any>, origin: string): void {
  const entries = secureHeadersCsp.getOptional(c);
  const nonce = secureHeadersNonce.getOptional(c);
  if (entries === undefined || nonce === undefined) {
    throw new Error("addFormActionOrigin: createSecurityHeaders must run earlier on this request");
  }
  if (!isSerializedHttpsOrigin(origin)) {
    throw new Error(
      `addFormActionOrigin: ${JSON.stringify(origin)} is not a serialized https origin, such as "https://app.example.com" with no path or trailing slash`,
    );
  }
  const added = secureHeadersFormActionAdded.getOptional(c) ?? [];
  if (added.includes(origin)) return;
  const next = [...added, origin];
  secureHeadersFormActionAdded.set(c, next);
  for (const [name, value] of renderCspHeaders(entries, nonce, next)) {
    setPendingHeader(c, name, value);
  }
}
