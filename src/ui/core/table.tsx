/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { createStateAttrs } from "../contracts/state-attrs";
import type { Size, Tone } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { cva } from "./utils/cva";
import { resolveToneSurfaceClasses } from "./utils/tone";

type TableProps = JSX.IntrinsicElements["table"] & {
  size?: Size | undefined;
  zebra?: boolean | undefined;
  pinRows?: boolean | undefined;
  // Required: the scroll wrapper is an unconditional tab stop, and the name is what gives it a role
  // to announce — the same contract `ScrollArea.Viewport` carries.
  /** Accessible name for the scrollable region the table sits in. */
  label: string;
};

type TableRowProps = JSX.IntrinsicElements["tr"] & { tone?: Tone | undefined; selected?: boolean | undefined };

// Cell density is written as `[&_th]`/`[&_td]` variants on the table: SSR has no way to hand a
// size down to a cell that renders as its own component call.
const tableBox = cva({
  base: "w-full border-collapse text-sm",
  variants: {
    size: {
      sm: "text-xs [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1.5",
      md: "text-sm [&_td]:px-4 [&_td]:py-2 [&_th]:px-4 [&_th]:py-2",
      lg: "text-base [&_td]:px-5 [&_td]:py-3 [&_th]:px-5 [&_th]:py-3",
    },
  },
  defaultVariants: { size: "md" },
});

const TableRoot: FC<TableProps> = ({
  size = "md",
  zebra = false,
  pinRows = false,
  label,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  // The same shape `ScrollArea.Viewport` has, for the same reason: a browser makes an overflowing
  // scroller focusable only when it holds nothing focusable, and Safari not at all.
  <section
    data-slot='table-scroll'
    aria-label={label}
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG 2.1.1 requires a scrollable region to be a keyboard tab stop; the rule does not model overflow.
    tabindex={0}
    class={cn("overflow-auto rounded-box border-field border-border focus-ring", pinRows && "max-h-[inherit]")}>
    <table
      data-slot={slotToken("table", inherited)}
      {...createPresentationAttrs({ size })}
      class={cn(
        tableBox({ size }),
        zebra && "[&_tbody_tr:nth-child(even):not([data-selected],[data-tone])]:bg-muted/40",
        pinRows && "[&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:bg-background",
        cls,
      )}
      {...rest}>
      {children}
    </table>
  </section>
);

const TableHeader: FC<JSX.IntrinsicElements["thead"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <thead data-slot={slotToken("table-header", inherited)} class={cls} {...rest}>
    {children}
  </thead>
);

const TableBody: FC<JSX.IntrinsicElements["tbody"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <tbody data-slot={slotToken("table-body", inherited)} class={cls} {...rest}>
    {children}
  </tbody>
);

const TableFooter: FC<JSX.IntrinsicElements["tfoot"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <tfoot data-slot={slotToken("table-footer", inherited)} class={cls} {...rest}>
    {children}
  </tfoot>
);

// `selected` paints and does not announce: `aria-selected` is meaningful only inside a `grid`, and a
// `<tr>` in a plain `<table>` is a `row` in a `table`, which has no selection model to report it to.
const TableRow: FC<TableRowProps> = ({ tone, selected, class: cls, children, "data-slot": inherited, ...rest }) => (
  <tr
    data-slot={slotToken("table-row", inherited)}
    {...createPresentationAttrs({ tone })}
    {...createStateAttrs({ selected: selected ?? false })}
    class={cn(
      "border-b border-border last:border-b-0",
      tone ? resolveToneSurfaceClasses({ tone, appearance: "soft" }) : "",
      selected && "bg-primary-soft",
      cls,
    )}
    {...rest}>
    {children}
  </tr>
);

const TableHead: FC<JSX.IntrinsicElements["th"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <th data-slot={slotToken("table-head", inherited)} class={cn("text-start font-medium text-muted-foreground", cls)} {...rest}>
    {children}
  </th>
);

const TableCell: FC<JSX.IntrinsicElements["td"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <td data-slot={slotToken("table-cell", inherited)} class={cls} {...rest}>
    {children}
  </td>
);

const TableCaption: FC<JSX.IntrinsicElements["caption"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <caption data-slot={slotToken("table-caption", inherited)} class={cn("mt-2 caption-bottom text-sm text-muted-foreground", cls)} {...rest}>
    {children}
  </caption>
);

/** A data table on the shape tokens, with `Header`, `Body`, `Footer`, `Row`, `Head`, `Cell`, and `Caption` subcomponents. @public */
export const Table = Object.assign(TableRoot, {
  Header: TableHeader,
  Body: TableBody,
  Footer: TableFooter,
  Row: TableRow,
  Head: TableHead,
  Cell: TableCell,
  Caption: TableCaption,
});
