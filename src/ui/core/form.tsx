/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT } from "../../form/constants";
import type { FC, JSX, JSXNode, PropsWithChildren } from "../../render/jsx/types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type FormProps = Omit<JSX.IntrinsicElements["form"], "children" | "method" | "hx-headers"> & {
  method?: "get" | "post" | undefined;
  "hx-headers"?: Record<string, unknown> | string | undefined;
  children?: JSXNode | undefined;
  csrfToken?: string | undefined;
  /** The field the app's CSRF policy reads the token from, as `csrfFieldCtx` carries it; defaults to `CSRF_FIELD_DEFAULT`. */
  csrfField?: string | undefined;
  /** The header the app's CSRF policy checks the token on, when the app renamed it; defaults to `CSRF_HEADER_DEFAULT`. */
  csrfHeader?: string | undefined;
};

function parseHxHeaders(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

const HX_VERBS = ["get", "post", "put", "patch", "delete", "query"] as const;

const URL_FIELD_METHODS = new Set(["GET", "DELETE"]);

function hxAttribute(props: Record<string, unknown>, name: string): unknown {
  return props[name] ?? props[`data-${name}`] ?? props[`${name}:inherited`] ?? props[`data-${name}:inherited`];
}

function submitMethod(props: Record<string, unknown>, method: string): string {
  const verb = hxAttribute(props, "hx-action") ? undefined : HX_VERBS.find((name) => hxAttribute(props, `hx-${name}`) !== undefined);
  return String(verb ?? (hxAttribute(props, "hx-method") || method)).toUpperCase();
}

function sendsFieldsInUrl(props: Record<string, unknown>, method: string): boolean {
  // htmx and the browser serialize a GET or DELETE form's fields into the query string, so a hidden token
  // there would reach every log that records URLs; the `hx-headers` copy is the one the CSRF policy reads.
  return URL_FIELD_METHODS.has(method.toUpperCase()) || URL_FIELD_METHODS.has(submitMethod(props, method));
}

function resolveHxHeaders(hxHeaders: FormProps["hx-headers"], csrfHeader: string, csrfToken?: string): string | undefined {
  if (!csrfToken) {
    if (typeof hxHeaders === "string") {
      return hxHeaders;
    }
    return hxHeaders ? JSON.stringify(hxHeaders) : undefined;
  }

  if (typeof hxHeaders === "string") {
    const parsed = parseHxHeaders(hxHeaders);
    // A `js:` value cannot be merged into at render time, and returning it unchanged would ship a
    // form with no CSRF token and a 403 that names nothing.
    if (!parsed) {
      throw new Error(
        `<Form> cannot merge its csrfToken into an hx-headers value that is not a JSON object (${hxHeaders}). ` +
          `Add "${csrfHeader}" to that value yourself, or drop csrfToken and render the hidden field by hand.`,
      );
    }
    return JSON.stringify({ ...parsed, [csrfHeader]: csrfToken });
  }

  if (hxHeaders && typeof hxHeaders === "object") {
    return JSON.stringify({ ...hxHeaders, [csrfHeader]: csrfToken });
  }

  return JSON.stringify({ [csrfHeader]: csrfToken });
}

function takeDataHxHeaders(props: Record<string, unknown>, hxHeaders: FormProps["hx-headers"]): [FormProps["hx-headers"], Record<string, unknown>] {
  const { "data-hx-headers": dataHxHeaders, ...rest } = props;
  if (dataHxHeaders === undefined) return [hxHeaders, props];
  if (hxHeaders !== undefined) {
    throw new Error("<Form> was given both hx-headers and data-hx-headers, and htmx reads only hx-headers; pass the headers once.");
  }
  return [dataHxHeaders as FormProps["hx-headers"], rest];
}

/** A `<form>` that carries its CSRF token in `hx-headers` and, unless any spelling of its method or verb submits by GET or DELETE, in a hidden field. @public */
export const Form: FC<PropsWithChildren<FormProps>> = ({
  csrfToken,
  csrfField = CSRF_FIELD_DEFAULT,
  csrfHeader = CSRF_HEADER_DEFAULT,
  method = "post",
  children,
  class: cls,
  "hx-headers": hxHeadersProp,
  "data-slot": inherited,
  ...props
}) => {
  const [hxHeaders, formProps] = csrfToken ? takeDataHxHeaders(props, hxHeadersProp) : [hxHeadersProp, props as Record<string, unknown>];
  const resolvedHxHeaders = resolveHxHeaders(hxHeaders, csrfHeader, csrfToken);
  const merged = cn(cls);
  const classAttribute = merged ? { class: merged } : {};

  return (
    <form data-slot={slotToken("form", inherited)} method={method} hx-headers={resolvedHxHeaders} {...classAttribute} {...formProps}>
      {csrfToken && !sendsFieldsInUrl(formProps, method) && <input data-slot='form-csrf' type='hidden' name={csrfField} value={csrfToken} />}
      {children}
    </form>
  );
};
