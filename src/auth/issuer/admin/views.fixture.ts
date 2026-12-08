import { FIELD_LABEL_CLASSES } from "../../../ui/core/field";

/** A success badge. @internal */
export const BADGE_SUCCESS =
  "inline-flex items-center rounded-selector border-field font-medium px-2.5 py-0.5 text-xs [--tone:var(--color-success)] [--tone-fg:var(--color-success-foreground)] [--tone-text:var(--color-success-text)] [--tone-soft:var(--color-status-success-subtle)] [--tone-soft-fg:var(--color-status-success-subtle-foreground)] [--tone-soft-border:var(--color-status-success-border)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]";

/** A destructive outline button. @internal */
export const BUTTON_DESTRUCTIVE_OUTLINE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-destructive)] [--tone-fg:var(--color-destructive-foreground)] [--tone-text:var(--color-destructive-text)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft-border:var(--color-status-danger-border)] border-(--tone-text) bg-transparent text-(--tone-text) [--focus-ring:var(--color-ring)] hover:bg-(--tone-soft)";

/** The members form's primary submit button. @internal */
export const BUTTON_MEMBER_SUBMIT =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)] mt-6";

/** A neutral outline button. @internal */
export const BUTTON_NEUTRAL_OUTLINE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-foreground)] [--tone-fg:var(--color-background)] [--tone-text:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft-border:var(--color-border)] bg-transparent [--focus-ring:var(--color-ring)] border-input text-foreground hover:bg-accent hover:text-accent-foreground";

/** A primary submit button set at the start of its column. @internal */
export const BUTTON_SUBMIT =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)] self-start";

/** A card's description. @internal */
export const CARD_DESCRIPTION = "col-start-1 text-sm text-muted-foreground";

/** A card's header. @internal */
export const CARD_HEADER = "grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5";

/** A card's title. @internal */
export const CARD_TITLE = "col-start-1 leading-none font-semibold text-card-foreground";

/** A value shown for copying. @internal */
export const CODE_BLOCK = "rounded-field border-field border-border px-3 py-2 font-mono text-sm text-foreground select-all break-all";

/** An empty state. @internal */
export const EMPTY_STATE = "flex flex-col items-center gap-3 rounded-box border-field border-dashed border-border p-8 text-center";

/** An empty state's description, and a capped paragraph. @internal */
export const EMPTY_STATE_DESCRIPTION = "max-w-prose text-sm text-pretty text-muted-foreground";

/** A field's fieldset. @internal */
export const FIELD = "group/field flex w-full gap-3 data-[invalid]:text-destructive-text flex-col";

/** A field's label. @internal */
export const FIELD_LABEL = FIELD_LABEL_CLASSES;

/** A field's label, read by assistive technology only. @internal */
export const FIELD_LABEL_HIDDEN = `${FIELD_LABEL_CLASSES} sr-only`;

/** A field's fieldset in an inline form. @internal */
export const FIELD_NARROW = "group/field flex w-full gap-3 data-[invalid]:text-destructive-text flex-col max-w-sm flex-1";

/** The role field's fieldset in a table row. @internal */
export const FIELD_ROLE = "group/field flex gap-3 data-[invalid]:text-destructive-text flex-col w-40";

/** A text input. @internal */
export const INPUT = "state-busy state-disabled state-invalid field-chrome focus-ring h-control-md text-sm";

/** An underlined link. @internal */
export const LINK =
  "[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4";

/** A link underlined on hover. @internal */
export const LINK_HOVER =
  "[--tone:var(--color-primary)] [--tone-fg:var(--color-primary-foreground)] [--tone-text:var(--color-primary-text)] [--tone-soft:var(--color-primary-soft)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] rounded-sm text-(--tone-text) focus-ring-outset no-underline hover:underline";

/** A table. @internal */
export const TABLE = "w-full border-collapse text-sm [&amp;_td]:px-4 [&amp;_td]:py-2 [&amp;_th]:px-4 [&amp;_th]:py-2";

/** A table's scroll region. @internal */
export const TABLE_SCROLL = "overflow-auto rounded-box border-field border-border focus-ring";

/** A textarea. @internal */
export const TEXTAREA =
  "state-busy state-disabled state-invalid field-sizing-content field-chrome h-auto max-h-64 min-h-16 resize-y py-2 focus-ring text-sm";
