/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { OTP_INPUT_SCOPE } from "../contracts/otp-input-contract";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, fieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import type { OtpLength } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type OtpInputProps = Omit<JSX.IntrinsicElements["input"], "size" | "type" | "maxlength" | "pattern" | "children"> & {
  field?: FieldDescriptor | undefined;
  length?: OtpLength | undefined;
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};

// Two elements because the cell grid must end at the field's border while the editor runs `--otp-pad`
// past it, to hold the caret after the last glyph's own letter-spacing.
const FRAME = "state-disabled state-invalid focus-ring otp-cells inline-flex overflow-x-clip rounded-field border-field border-input bg-background";
const EDITOR =
  "state-busy otp-editor -my-(--border-width) h-[calc(100%+2*var(--border-width))] shrink-0 border-0 bg-transparent font-mono text-foreground outline-none tabular-nums";

const FRAME_SIZE: Record<Size, string> = { sm: "h-control-sm", md: "h-control-md", lg: "h-control-lg" };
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
      data-otp-length={length}
      {...createPresentationAttrs({ size })}
      class={cn(FRAME, FRAME_SIZE[size], LENGTH_CLASS[length], cls)}>
      <input
        data-slot={slotToken("otp-input", inherited)}
        type='text'
        inputmode='numeric'
        autocomplete='one-time-code'
        {...createPresentationAttrs({ size })}
        class={cn(EDITOR, EDITOR_SIZE[size])}
        {...resolved}
        {...fieldStateProps(invalid, busy)}
      />
    </div>
  );
};
