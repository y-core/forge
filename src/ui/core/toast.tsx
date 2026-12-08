/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { ISLAND_STATE_ATTR } from "../contracts/island-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { TOAST_CONTAINER_SCOPE, TOAST_DURATION_KEY, TOAST_SCOPE, TOAST_SLOT, TOAST_SLOTS } from "../contracts/toast-contract";
import type { Tone } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import type { PanelAppearance } from "./types";
import type { ToastPosition } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { resolveToneSurfaceClasses } from "./utils/tone";

type ToastContainerProps = JSX.IntrinsicElements["section"] & {
  position?: ToastPosition | undefined;
  /** Accessible name for the notification region; defaults to `LABEL_DEFAULTS.toast`. */
  label?: string | undefined;
};

type ToastProps = JSX.IntrinsicElements["div"] & {
  tone?: Tone | undefined;
  appearance?: PanelAppearance | undefined;
  dismissible?: boolean | undefined;
  duration?: number | undefined;
  /** Accessible name for the dismiss button; defaults to `LABEL_DEFAULTS.toastDismiss`. */
  dismissLabel?: string | undefined;
};

const POSITION_CLASSES: Record<ToastPosition, string> = {
  "top-left": "top-4 left-4 items-start",
  "top-center": "top-4 left-1/2 -translate-x-1/2 items-center",
  "top-right": "top-4 right-4 items-end",
  "bottom-left": "bottom-4 left-4 items-start",
  "bottom-center": "bottom-4 left-1/2 -translate-x-1/2 items-center",
  "bottom-right": "bottom-4 right-4 items-end",
};

const ToastContainer: FC<ToastContainerProps> = ({
  position = "bottom-right",
  label = LABEL_DEFAULTS.toast,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <section
    data-slot={slotToken(TOAST_SLOTS.container, inherited)}
    data-scope={TOAST_CONTAINER_SCOPE}
    data-position={position}
    aria-label={label}
    class={cn("pointer-events-none fixed z-50 flex max-h-dvh w-full max-w-sm flex-col gap-2 p-4", POSITION_CLASSES[position], cls)}
    {...rest}>
    {children}
  </section>
);

const ToastRoot: FC<ToastProps> = ({
  tone = "neutral",
  appearance = "soft",
  dismissible = false,
  duration,
  dismissLabel = LABEL_DEFAULTS.toastDismiss,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => {
  const interactive = dismissible || (duration !== undefined && duration > 0);
  return (
    <div
      data-slot={slotToken(TOAST_SLOT, inherited)}
      {...createPresentationAttrs({ tone, appearance })}
      {...(interactive ? { "data-scope": TOAST_SCOPE, [ISLAND_STATE_ATTR]: JSON.stringify({ [TOAST_DURATION_KEY]: duration }) } : {})}
      class={cn(
        "pointer-events-auto relative flex w-full items-start gap-3 rounded-box border-field py-4 ps-4 pe-4 shadow-lg",
        resolveToneSurfaceClasses({ tone, appearance }),
        dismissible && "pe-10",
        cls,
      )}
      {...rest}>
      <div data-slot={TOAST_SLOTS.body} class='flex-1 space-y-1'>
        {children}
      </div>
      {dismissible ? (
        <button
          type='button'
          data-slot={TOAST_SLOTS.close}
          aria-label={dismissLabel}
          {...createScopeAttrs<"dismiss">({ onClick: "dismiss" })}
          class='absolute end-2 top-2 inline-flex size-8 items-center justify-center rounded-sm focus-ring hover:outline-1 hover:-outline-offset-1 hover:outline-current hover:outline-solid'>
          <span aria-hidden='true' class='text-sm leading-none'>
            ×
          </span>
        </button>
      ) : null}
    </div>
  );
};

const ToastTitle: FC<JSX.IntrinsicElements["div"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("toast-title", inherited)} class={cn("text-sm leading-none font-semibold", cls)} {...rest}>
    {children}
  </div>
);

const ToastDescription: FC<JSX.IntrinsicElements["div"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("toast-description", inherited)} class={cn("text-sm", cls)} {...rest}>
    {children}
  </div>
);

/** A transient notification, with `Container`, `Title`, and `Description` subcomponents. @public */
export const Toast = Object.assign(ToastRoot, { Container: ToastContainer, Title: ToastTitle, Description: ToastDescription });
