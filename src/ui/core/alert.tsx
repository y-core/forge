/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { ALERT_SCOPE } from "../contracts/alert-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { createScopeAttrs } from "../contracts/scope-attrs";
import type { Tone } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import type { PanelAppearance } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { resolveToneSurfaceClasses } from "./utils/tone";

type AlertProps = JSX.IntrinsicElements["div"] & {
  tone?: Tone | undefined;
  appearance?: PanelAppearance | undefined;
  dismissible?: boolean | undefined;
  /** Accessible name for the dismiss button; defaults to `LABEL_DEFAULTS.alertDismiss`. */
  dismissLabel?: string | undefined;
};

const AlertRoot: FC<AlertProps> = ({
  tone = "neutral",
  appearance = "soft",
  dismissible = false,
  dismissLabel = LABEL_DEFAULTS.alertDismiss,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <div
    data-slot={slotToken("alert", inherited)}
    {...createPresentationAttrs({ tone, appearance })}
    {...(dismissible ? { "data-scope": ALERT_SCOPE } : {})}
    class={cn(
      "relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm",
      resolveToneSurfaceClasses({ tone, appearance }),
      dismissible && "pe-10",
      cls,
    )}
    {...rest}>
    {children}
    {dismissible ? (
      <button
        type='button'
        data-slot='alert-dismiss'
        aria-label={dismissLabel}
        {...createScopeAttrs<"dismiss">({ onClick: "dismiss" })}
        class='absolute end-2 top-2 inline-flex size-8 items-center justify-center rounded-sm focus-ring hover:outline-1 hover:-outline-offset-1 hover:outline-current hover:outline-solid'>
        <span aria-hidden='true' class='text-base leading-none'>
          ×
        </span>
      </button>
    ) : null}
  </div>
);

const AlertTitle: FC<JSX.IntrinsicElements["div"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("alert-title", inherited)} class={cn("leading-none font-medium tracking-tight", cls)} {...rest}>
    {children}
  </div>
);

const AlertDescription: FC<JSX.IntrinsicElements["div"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("alert-description", inherited)} class={cn("text-sm leading-relaxed text-pretty", cls)} {...rest}>
    {children}
  </div>
);

/** A callout for a status message, with `Title` and `Description` subcomponents and an optional dismiss button. @public */
export const Alert = Object.assign(AlertRoot, { Title: AlertTitle, Description: AlertDescription });
