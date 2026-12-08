/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { applyFormat, INPUT_FORMAT_ATTR, INPUT_FORMAT_SCOPE } from "../contracts/input-format-contract";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, fieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { FIELD_SIZE } from "./utils/recipes";

type InputProps = Omit<JSX.IntrinsicElements["input"], "size"> & {
  field?: FieldDescriptor | undefined;
  format?: string | undefined;
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};

const INPUT_BASE = "state-busy state-disabled state-invalid field-chrome focus-ring";

/** A styled text `<input>`, wired to a `FieldDescriptor` when one is passed. @public */
export const Input: FC<InputProps> = ({
  class: cls,
  field,
  format,
  size = "md",
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...props
}) => {
  const resolved = field ? mergeFieldControlProps(props, field) : props;
  // The server paints the formatted value itself, so a no-JS render and a post-blur render agree by construction.
  const bound = props["data-field"] !== undefined;
  const painted =
    format && !bound && (typeof resolved.value === "string" || typeof resolved.value === "number")
      ? { ...resolved, value: applyFormat(format, String(resolved.value)) }
      : resolved;

  return (
    <input
      data-slot={slotToken("input", inherited)}
      data-scope={format ? INPUT_FORMAT_SCOPE : undefined}
      {...(format ? { [INPUT_FORMAT_ATTR]: format } : {})}
      {...createPresentationAttrs({ size })}
      class={cn(INPUT_BASE, FIELD_SIZE[size], cls)}
      {...painted}
      {...fieldStateProps(invalid, busy)}
    />
  );
};
