/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, createFieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { FIELD_TEXT_SIZE } from "./utils/recipes";

type TextareaContent = { value?: string | undefined; children?: undefined } | { value?: undefined; children?: JSXNode | undefined };

type TextareaProps = Omit<JSX.IntrinsicElements["textarea"], "value" | "children"> &
  TextareaContent & { field?: FieldDescriptor | undefined; size?: Size | undefined; invalid?: boolean | undefined; busy?: boolean | undefined };

// `h-auto` and the two bounds are what content sizing needs, not taste: `UI_SSR_COMPONENTS.md` §1i.
const textareaBase = cn(
  "state-busy state-disabled field-sizing-content field-chrome h-auto max-h-64 min-h-16 resize-y state-invalid py-2 focus-ring",
);

/** A styled multi-line `<textarea>`, wired to a `FieldDescriptor` when one is passed. @public */
export const Textarea: FC<TextareaProps> = ({
  class: cls,
  field,
  value,
  children,
  size = "md",
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...props
}) => {
  const resolved = field ? mergeFieldControlProps(props, field) : props;

  return (
    <textarea
      data-slot={slotToken("textarea", inherited)}
      {...createPresentationAttrs({ size })}
      class={cn(textareaBase, FIELD_TEXT_SIZE[size], cls)}
      {...resolved}
      {...createFieldStateProps(invalid, busy)}>
      {value ?? children}
    </textarea>
  );
};
