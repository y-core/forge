/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode, PropsWithChildren } from "../../render/jsx/types";
import { ANNOUNCED_SLOTS } from "../contracts/announcer-contract";
import { createStateAttrs } from "../contracts/state-attrs";
import type { Orientation } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import type { FieldDescribedByOptions, FieldDescriptor } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { cva } from "./utils/cva";
import { IDREF_SEPARATOR, mergeIdRefs } from "./utils/id-refs";

interface FieldProps extends Omit<JSX.IntrinsicElements["fieldset"], "children" | "name"> {
  invalid?: boolean | undefined;
  disabled?: boolean | undefined;
  orientation?: Orientation | undefined;
  /** Lays the field out vertically until its `field-group` container is wide enough for the horizontal arrangement. */
  responsive?: boolean | undefined;
  children?: JSXNode | undefined;
}

interface FieldNaming {
  name?: string | undefined;
  scope?: string | undefined;
}

type LabelProps = JSX.IntrinsicElements["label"];
type DescriptionProps = JSX.IntrinsicElements["p"];
type ErrorProps = JSX.IntrinsicElements["p"];

interface FieldControlProps {
  id?: string | undefined;
  name?: string | undefined;
  disabled?: boolean | undefined;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling" | undefined;
}

const fieldVariants = cva({
  base: "group/field flex w-full gap-3 data-[invalid]:text-destructive-text",
  variants: {
    orientation: {
      horizontal: "flex-row items-start [&>[data-slot~=field-content]]:flex-1 [&>[data-slot~=field-label]]:flex-auto",
      vertical: "flex-col",
    },
  },
  defaultVariants: { orientation: "vertical" },
});

const fieldResponsive = cn(
  "@md/field-group:flex-row @md/field-group:items-start @md/field-group:[&>[data-slot~=field-content]]:flex-1 @md/field-group:[&>[data-slot~=field-label]]:flex-auto",
);

/** Shared Tailwind class string for FieldLabel and FieldTitle. @public */
export const fieldLabelClasses = cn(
  "flex w-fit items-center gap-2 text-sm leading-snug font-medium text-foreground group-data-[disabled]/field:opacity-50",
);

const ASCII_WS_ONLY = /^[\t\n\f\r ]*$/;

const FIELD_MESSAGE_SUFFIXES: ReadonlySet<string> = new Set(["description", "error"]);

/** Whether a message renders no text, the test that decides whether a field's error renders. @internal */
export function isBlankMessage(node: unknown): boolean {
  return (
    node == null ||
    typeof node === "boolean" ||
    (typeof node === "string" && ASCII_WS_ONLY.test(node)) ||
    (Array.isArray(node) && node.every(isBlankMessage))
  );
}

function idToken(value: string): boolean {
  return value !== "" && !IDREF_SEPARATOR.test(value);
}

/** Whether an id can be derived from this naming — every part must be a single id token. @internal */
export function canDeriveFieldId(name: string | undefined, scope?: string): name is string {
  return name !== undefined && idToken(name) && (scope === undefined || ASCII_WS_ONLY.test(scope) || idToken(scope));
}

/** The control's id, optionally separated from a same-named field by `scope`. @public */
export function deriveFieldId(name: string, scope?: string): string {
  return scope !== undefined && !ASCII_WS_ONLY.test(scope) ? `field-${scope}-${name}` : `field-${name}`;
}

/** The id a control renders under: its own `id`, else the one its field descriptor derives. @internal */
export function deriveFieldControlId(id: string | undefined, field: FieldDescriptor | undefined): string | undefined {
  return id ?? (field !== undefined && canDeriveFieldId(field.name, field.scope) ? deriveFieldId(field.name, field.scope) : undefined);
}

/** The id of the field's description, derived from {@link deriveFieldId}. @public */
export function deriveFieldDescriptionId(name: string, scope?: string): string {
  return `${deriveFieldId(name, scope)}-description`;
}

/** The id of the field's error message, derived from {@link deriveFieldId}. @public */
export function deriveFieldErrorId(name: string, scope?: string): string {
  return `${deriveFieldId(name, scope)}-error`;
}

/** The id of one item in a checkable group, `undefined` when either half cannot be derived. @internal */
export function deriveFieldItemId(name: string, value: string, scope?: string): string | undefined {
  return canDeriveFieldId(name, scope) && canDeriveFieldId(value) && !FIELD_MESSAGE_SUFFIXES.has(value)
    ? `${deriveFieldId(name, scope)}-${value}`
    : undefined;
}

/** The box a checkable group's item draws, per size — the same square in both groups. @internal */
export const FIELD_ITEM_SIZE = { sm: "size-3.5", md: "size-4", lg: "size-5" } as const;

/** The `aria-describedby` value for a field, or `undefined` when nothing to point at renders. @public */
export function deriveFieldDescribedBy(name: string, options: FieldDescribedByOptions = {}): string | undefined {
  const named = canDeriveFieldId(name, options.scope);
  return mergeIdRefs(options.existing, [
    named && options.description ? deriveFieldDescriptionId(name, options.scope) : undefined,
    named && options.invalid ? deriveFieldErrorId(name, options.scope) : undefined,
  ]);
}

/** Fills a control's `id`, `name`, `disabled` and `aria-invalid` from the field where the caller left them unset, and appends the field's ids to the caller's `aria-describedby`. @public */
export function mergeFieldControlProps<T extends FieldControlProps>(props: T, field: FieldDescriptor): T {
  const invalid = !isBlankMessage(field.error);
  const describedBy = deriveFieldDescribedBy(field.name, {
    scope: field.scope,
    description: field.description,
    invalid,
    existing: props["aria-describedby"],
  });

  const resolved: T = {
    ...props,
    id: deriveFieldControlId(props.id, field),
    name: props.name ?? field.name,
    disabled: props.disabled ?? field.disabled,
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    "aria-invalid": props["aria-invalid"] ?? (invalid ? true : undefined),
  };
  if (describedBy === undefined) delete resolved["aria-describedby"];
  return resolved;
}

/** A `<fieldset>` wrapper carrying a field's orientation and its invalid or disabled state to its parts. @internal */
export const FieldRoot: FC<PropsWithChildren<FieldProps>> = ({
  invalid = false,
  disabled = false,
  orientation = "vertical",
  responsive = false,
  class: cls,
  children,
  "data-slot": inherited,
  ...props
}) => {
  return (
    <fieldset
      disabled={disabled}
      data-slot={slotToken("field", inherited)}
      {...createPresentationAttrs({ responsive })}
      {...createStateAttrs({ disabled, invalid, orientation })}
      class={fieldVariants({ orientation, class: cn(responsive && fieldResponsive, cls) })}
      {...props}>
      {children}
    </fieldset>
  );
};

function createFieldStateProps(invalid = false, busy = false): Record<string, string> {
  return { ...createStateAttrs({ invalid, busy }), ...(invalid ? { "aria-invalid": "true" } : {}), ...(busy ? { "aria-busy": "true" } : {}) };
}

/** A field control's props over the state its own `invalid` and `busy` give it: a state attribute the caller sets wins, and one left `undefined` counts as unset. @internal */
export function mergeFieldStateProps<T extends object>(props: T, invalid = false, busy = false): T {
  const state = createFieldStateProps(invalid, busy);
  const given = Object.entries(props).filter(([name, value]) => value !== undefined || !Object.hasOwn(state, name));
  return { ...state, ...Object.fromEntries(given) } as T;
}

/** A `<label>` whose `for` is derived from the field's name and scope unless given explicitly. @internal */
export const FieldLabel: FC<PropsWithChildren<LabelProps & FieldNaming>> = ({
  class: cls,
  for: htmlFor,
  name,
  scope,
  children,
  "data-slot": inherited,
  ...props
}) => (
  <label
    data-slot={slotToken("field-label", inherited)}
    class={cn(fieldLabelClasses, cls)}
    for={htmlFor ?? (canDeriveFieldId(name, scope) ? deriveFieldId(name, scope) : undefined)}
    {...props}>
    {children}
  </label>
);

/** Help text for a field, with the id that `aria-describedby` points at derived from its name and scope. @internal */
export const FieldDescription: FC<PropsWithChildren<DescriptionProps & FieldNaming>> = ({
  class: cls,
  id,
  name,
  scope,
  children,
  "data-slot": inherited,
  ...props
}) => {
  const resolvedId = id ?? (canDeriveFieldId(name, scope) ? deriveFieldDescriptionId(name, scope) : undefined);
  return (
    <p
      data-slot={slotToken("field-description", inherited)}
      class={cn("text-sm leading-normal text-muted-foreground", cls)}
      id={resolvedId}
      {...props}>
      {children}
    </p>
  );
};

/** A field's error message, rendering nothing when its children render no text. @internal */
export const FieldError: FC<PropsWithChildren<ErrorProps & FieldNaming>> = ({
  class: cls,
  id,
  role,
  name,
  scope,
  children,
  "data-slot": inherited,
  ...props
}) => {
  if (isBlankMessage(children)) {
    return null;
  }

  const resolvedId = id ?? (canDeriveFieldId(name, scope) ? deriveFieldErrorId(name, scope) : undefined);
  return (
    <p
      data-slot={slotToken(ANNOUNCED_SLOTS.fieldError, inherited)}
      class={cn("text-sm font-normal text-destructive-text", cls)}
      id={resolvedId}
      role={role}
      {...props}>
      {children}
    </p>
  );
};
