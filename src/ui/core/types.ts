import type { JSX } from "../../render/jsx/types";
import type { JSXNode } from "../../render/jsx/types";
import type { FC } from "../../render/jsx/types";
import type { QrEcc } from "../../render/qr/types";
import type { Appearance } from "../contracts/types";
import type { DialogAlertFlags } from "../contracts/types";
import type { Shape } from "../contracts/types";
import type { Size } from "../contracts/types";
import type { Tone } from "../contracts/types";

/** The appearances a callout takes. @public */
export type PanelAppearance = Extract<Appearance, "solid" | "soft">;

/** @public */
export type BadgeAppearance = Extract<Appearance, "solid" | "soft" | "outline">;

/** @public */
export interface ButtonProps extends Omit<JSX.IntrinsicElements["button"], "children"> {
  tone?: Tone | undefined;
  appearance?: Appearance | undefined;
  size?: Size | undefined;
  shape?: Shape | undefined;
  asChild?: boolean | undefined;
  /** Marks the button busy: `aria-busy`, `data-busy`, and a `Spinner` before the children when `loadingIcon` is given. */
  loading?: boolean | undefined;
  loadingIcon?: ForgeIcon<"spinner"> | undefined;
  children?: JSXNode | undefined;
}

/** Props for `CopyButton`: a `Button` that copies `value`, never a submit and never `asChild`. @public */
export interface CopyButtonProps extends Omit<ButtonProps, "asChild" | "type" | "loading" | "loadingIcon"> {
  /** The text written to the clipboard. */
  value: string;
  /** Spoken once the text is on the clipboard; defaults to `LABEL_DEFAULTS.copyButtonCopied`. */
  copiedMessage?: string | undefined;
  /** Spoken when the browser refuses the write; defaults to `LABEL_DEFAULTS.copyButtonFailed`. */
  failedMessage?: string | undefined;
}

/** Props for `DownloadButton`: a `Button` that saves `value` as a file, never a submit and never `asChild`. @public */
export interface DownloadButtonProps extends Omit<ButtonProps, "asChild" | "type" | "loading" | "loadingIcon"> {
  /** The text the file holds. */
  value: string;
  /** The name the file is saved under: a basename with an extension, such as `recovery-codes.txt`. */
  filename: string;
  /** The file's media type; defaults to `text/plain;charset=utf-8`. */
  mediaType?: string | undefined;
  /** Spoken once the browser is handed the file; defaults to `LABEL_DEFAULTS.downloadButtonStarted`. */
  startedMessage?: string | undefined;
  /** Spoken when the browser cannot build the file; defaults to `LABEL_DEFAULTS.downloadButtonFailed`. */
  failedMessage?: string | undefined;
}

/** Props for `PrintButton`: a `Button` that opens the browser's print dialog, never a submit and never `asChild`. @public */
export type PrintButtonProps = Omit<ButtonProps, "asChild" | "type" | "loading" | "loadingIcon">;

/** Where an item settles in the strip once scrolling stops. @public */
export type CarouselSnap = "start" | "center";

/** Plain object describing a form field. @public */
export interface FieldDescriptor {
  name: string;
  /** Distinguishes fields that share a `name` on one page. */
  scope?: string | undefined;
  /** A description element renders for this field. */
  description?: boolean | undefined;
  /** The message the field's `Error` shows; a blank one marks nothing. */
  error?: JSXNode | undefined;
  disabled?: boolean | undefined;
}

/** What {@link deriveFieldDescribedBy} needs beyond the field's name. @public */
export interface FieldDescribedByOptions {
  scope?: string | undefined;
  /** A description element renders for this field. */
  description?: boolean | undefined;
  invalid?: boolean | undefined;
  /** An `aria-describedby` the caller already has, kept ahead of the derived ids. */
  existing?: string | undefined;
}

/** How an unchosen chip is painted. @public */
export type FilterAppearance = "ghost" | "soft";

/** Props for the icon component; `createIcon` binds `symbol` and `sprite`. @public */
export interface IconProps {
  symbol: string;
  sprite?: string | undefined;
  width?: number | string | undefined;
  height?: number | string | undefined;
  viewBox?: string | undefined;
  class?: string | undefined;
  /** A token composed after `icon`. */
  "data-slot"?: string | undefined;
  "aria-hidden"?: string | boolean | undefined;
  "aria-label"?: string | undefined;
  stroke?: string | undefined;
  "stroke-width"?: number | string | undefined;
  "stroke-linecap"?: string | undefined;
  "stroke-linejoin"?: string | undefined;
}

/** Shape of a sprite-bound icon component, as returned by `createIcon`. @public */
export type ForgeIcon<Name extends string> = (props: Omit<IconProps, "symbol" | "sprite"> & { name: Name }) => ReturnType<FC>;

/** Which corner of the wrapped content an indicator item sits on. @public */
export type IndicatorPlacement = "top-start" | "top-end" | "bottom-start" | "bottom-end";

/** How a link marks itself as one — always underlined, underlined on hover, or never. @public */
export type LinkDecoration = "underline" | "hover" | "plain";

/** @public */
export interface LinkProps extends Omit<JSX.IntrinsicElements["a"], "children"> {
  tone?: Tone | undefined;
  decoration?: LinkDecoration | undefined;
  asChild?: boolean | undefined;
  children?: JSXNode | undefined;
}

/** Which band a measured value reads as. @public */
export type MeterState = "optimum" | "suboptimum" | "poor";

/** How many digits a one-time code holds. @public */
export type OtpLength = 4 | 5 | 6 | 7 | 8;

/** @public */
export interface QrCodeProps extends Omit<JSX.IntrinsicElements["svg"], "children" | "viewBox" | "role" | "aria-label"> {
  /** The text the symbol encodes, as UTF-8 bytes in byte mode. */
  value: string;
  /** What the code is for, announced in place of the image. */
  label: string;
  ecc?: QrEcc | undefined;
  /** Rendered in place of the symbol when `value` is too long for `ecc`; without it, an over-long value throws a `RangeError`. */
  fallback?: JSXNode | undefined;
}

/** The edge the layers behind the first child fan out towards. @public */
export type StackPlacement = "top" | "bottom" | "start" | "end";

/** The viewport corner or edge a toast stack is pinned to. @public */
export type ToastPosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

/** The props a `<dialog>` compound's root shares, beside its own `id`. @internal */
export interface DialogRootOwnProps extends Omit<JSX.IntrinsicElements["dialog"], "children" | "id">, DialogAlertFlags {
  /** Render open and *non-modal* — no backdrop, the rest of the page stays interactive. */
  open?: boolean | undefined;
  /** Open as a modal on resume. Requires the client runtime; `showModal()` has no markup spelling. */
  openModal?: boolean | undefined;
  children?: JSXNode | undefined;
}

/** Whether one item may be pressed at a time, or several. @public */
export type ToggleGroupType = "single" | "multiple";

/** @public */
export type TurnstileProps = Omit<JSX.IntrinsicElements["div"], "children" | "tabindex"> & {
  siteKey: string;
  size?: "compact" | "flexible" | "normal" | undefined;
  load?: "eager" | "focus" | undefined;
  challenge?: "render" | "submit" | undefined;
  appearance?: "always" | "execute" | "interaction-only" | undefined;
  action?: string | undefined;
  cData?: string | undefined;
  responseFieldName?: string | undefined;
  language?: string | undefined;
  tabindex?: number | undefined;
  unsupported?: JSXNode | undefined;
  children?: JSXNode | undefined;
};
