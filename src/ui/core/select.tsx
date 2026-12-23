/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, PropsWithChildren } from "../../render/jsx/types";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, createFieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import type { ForgeIcon } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { FIELD_SIZE, FIELD_TEXT_SIZE } from "./utils/recipes";

type SelectProps = Omit<JSX.IntrinsicElements["select"], "size"> & {
  field?: FieldDescriptor | undefined;
  icon: ForgeIcon<"chevron-down">;
  size?: Size | undefined;
  /** How many options show at once, as a listbox; with `multiple` it defaults to `4`. */
  rows?: number | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};
type SelectOptionProps = JSX.IntrinsicElements["option"];
type SelectOptGroupProps = JSX.IntrinsicElements["optgroup"];

// The caller's class dresses the wrapper, not the `<select>`: the chevron is positioned against the
// wrapper's end edge, and a width the wrapper and the control did not share would strand it outside.
const selectWrapper = cn("group/select state-disabled relative w-full");
const selectChrome = cn("state-busy field-chrome appearance-none state-invalid");

// The browser's own default for a multiple select, stated because forge's popup box would otherwise fix it at one row.
const MULTIPLE_ROWS = 4;

const SelectRoot: FC<PropsWithChildren<SelectProps>> = ({
  class: cls,
  field,
  icon: Icon,
  children,
  size = "md",
  multiple = false,
  rows = multiple ? MULTIPLE_ROWS : undefined,
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...props
}) => {
  const resolved = field ? mergeFieldControlProps(props, field) : props;
  const listbox = rows !== undefined;

  return (
    <div data-slot='select-wrapper' class={cn(selectWrapper, cls)}>
      <select
        data-slot={slotToken("select", inherited)}
        {...createPresentationAttrs({ size })}
        size={rows}
        multiple={multiple}
        class={cn(selectChrome, listbox ? "h-full" : "pe-10", "focus-ring", listbox ? FIELD_TEXT_SIZE[size] : FIELD_SIZE[size])}
        {...resolved}
        {...createFieldStateProps(invalid, busy)}>
        {children}
      </select>
      {listbox ? null : (
        <span
          aria-hidden='true'
          data-slot='select-icon'
          class='pointer-events-none absolute inset-y-0 end-3 flex items-center text-muted-foreground'>
          <Icon
            name='chevron-down'
            width={16}
            height={16}
            stroke='currentColor'
            stroke-width={1.5}
            stroke-linecap='round'
            stroke-linejoin='round'
          />
        </span>
      )}
    </div>
  );
};

const SelectOption: FC<PropsWithChildren<SelectOptionProps>> = ({ children, "data-slot": inherited, ...props }) => (
  <option data-slot={slotToken("select-option", inherited)} {...props}>
    {children}
  </option>
);

const SelectOptGroup: FC<PropsWithChildren<SelectOptGroupProps>> = ({ class: cls, children, "data-slot": inherited, ...props }) => {
  return (
    <optgroup data-slot={slotToken("select-optgroup", inherited)} class={cls} {...props}>
      {children}
    </optgroup>
  );
};

/** Compound native `<select>` whose `.Option` and `.OptGroup` statics carry the field's slot tokens. @public */
export const Select = Object.assign(SelectRoot, { Option: SelectOption, OptGroup: SelectOptGroup });
