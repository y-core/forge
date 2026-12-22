/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { OTP_INPUT_SCOPE, OTP_INPUT_SLOT, OTP_LENGTH_ATTR } from "../contracts/otp-input-contract";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, createFieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import type { OtpLength } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { FIELD_HEIGHT } from "./utils/recipes";

type OtpInputProps = Omit<JSX.IntrinsicElements["input"], "size" | "type" | "children"> & {
  field?: FieldDescriptor | undefined;
  length?: OtpLength | undefined;
  /** The native cap on the characters held, which the client scope keeps off a pasted code by pasting only its digits. */
  maxlength?: number | undefined;
  /** The native constraint the submitted value meets, checked against the digits the client scope keeps. */
  pattern?: string | undefined;
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};

// Two elements because the cell grid must end at the field's border while the editor runs `--otp-pad`
// past it, to hold the caret after the last glyph's own letter-spacing.
const frameBase = cn(
  "state-disabled inline-flex otp-cells overflow-x-clip rounded-field border-field state-invalid border-input bg-background focus-ring",
);
const editorBase = cn(
  "state-busy -my-(--border-width) otp-editor h-[calc(100%+2*var(--border-width))] shrink-0 border-0 bg-transparent font-mono text-foreground tabular-nums outline-none",
);

const EDITOR_SIZE: Record<Size, string> = { sm: "text-sm", md: "text-base", lg: "text-lg" };

// Literals, never a template: Tailwind scans source, and only a class spelled out here compiles.
const LENGTH_CLASS: Record<OtpLength, string> = {
  4: "[--otp-length:4]",
  5: "[--otp-length:5]",
  6: "[--otp-length:6]",
  7: "[--otp-length:7]",
  8: "[--otp-length:8]",
};

/** One native `<input autocomplete="one-time-code">` painted as digit cells — one field, one value, native paste and autofill. @public */
export const OtpInput: FC<OtpInputProps> = ({
  class: cls,
  field,
  length = 6,
  size = "md",
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...props
}) => {
  const resolved = field ? mergeFieldControlProps(props, field) : props;
  return (
    <div
      data-slot='otp-input-wrapper'
      data-scope={OTP_INPUT_SCOPE}
      {...{ [OTP_LENGTH_ATTR]: length }}
      {...createPresentationAttrs({ size })}
      class={cn(frameBase, FIELD_HEIGHT[size], LENGTH_CLASS[length], cls)}>
      <input
        data-slot={slotToken(OTP_INPUT_SLOT, inherited)}
        type='text'
        inputmode='numeric'
        autocomplete='one-time-code'
        {...createPresentationAttrs({ size })}
        class={cn(editorBase, EDITOR_SIZE[size])}
        {...resolved}
        {...createFieldStateProps(invalid, busy)}
      />
    </div>
  );
};
