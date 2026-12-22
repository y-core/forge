import { cn } from "./cn";

/** The pressed paint every `:has(:checked)` control shares. @internal */
export const pressedPaint = cn("has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:checked]:hover:bg-primary");

/** The header band of a Card or Dialog: title column, action column, and the rule beneath. @internal */
export const panelHeader = cn("grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5");

/** The footer band of a Card or Dialog: a row of actions above the rule. @internal */
export const panelFooter = cn("flex items-center gap-2 border-t border-border px-6 py-4");

/** The `<summary>` row a disclosure's trigger paints: label, chevron, focus ring and hover tint. @internal */
export const disclosureTrigger = cn(
  "flex cursor-pointer list-none items-center gap-2 rounded-sm px-1 py-2 text-sm font-medium focus-ring select-none hover:bg-muted/40",
);

/** The chevron a disclosure's trigger turns over while its `<details>` is open. @internal */
export const disclosureChevron = cn(
  "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 [[open]>summary>&]:rotate-180",
);

/** The corner button an Alert or a Toast dismisses itself with. @internal */
export const dismissButton = cn(
  "absolute end-2 top-2 inline-flex size-8 items-center justify-center rounded-sm focus-ring hover:outline-1 hover:-outline-offset-1 hover:outline-current hover:outline-solid",
);

/** A separator drawn as a filled box whose thickness is its size. @internal */
export const ruleBox = cn("border-0 bg-border");

/** Height per control `Size`, read from the `--control-h-*` tokens. @internal */
export const FIELD_HEIGHT = { sm: "h-control-sm", md: "h-control-md", lg: "h-control-lg" } as const;

/** Type size per control `Size`, for a control that takes its own height rather than the token's. @internal */
export const FIELD_TEXT_SIZE = { sm: "text-sm", md: "text-sm", lg: "text-base" } as const;

/** Inline padding per control `Size`, the one scale a button and a toolbar text field read. @internal */
export const CONTROL_PADDING = { sm: "px-3", md: "px-4", lg: "px-6" } as const;

/** Height and type size per control `Size`, read from the `--control-h-*` tokens. @internal */
export const FIELD_SIZE = {
  sm: `${FIELD_HEIGHT.sm} ${FIELD_TEXT_SIZE.sm}`,
  md: `${FIELD_HEIGHT.md} ${FIELD_TEXT_SIZE.md}`,
  lg: `${FIELD_HEIGHT.lg} ${FIELD_TEXT_SIZE.lg}`,
} as const;

/** The marker circle a Steps step or a Timeline item paints its state into. @internal */
export const stepMarker = cn("inline-flex size-control-sm items-center justify-center rounded-selector border-field text-sm font-medium");

// Each variant binds the marker to its own item by child combinators — a Steps marker sits under its item, a Timeline marker under the
// item's marker column — so a trail nested in another item's body takes no tone from the outer item.
/** The marker's paint per item `data-state`, upcoming by default, read from the `--tone` properties the root hands down. @internal */
export const stepMarkerTone = cn(
  "border-border text-muted-foreground [:is([data-state=complete],[data-state=complete]>*)>&]:border-transparent [:is([data-state=complete],[data-state=complete]>*)>&]:bg-(--tone) [:is([data-state=complete],[data-state=complete]>*)>&]:text-(--tone-fg) [:is([data-state=current],[data-state=current]>*)>&]:border-(--tone-text) [:is([data-state=current],[data-state=current]>*)>&]:text-(--tone-text)",
);
