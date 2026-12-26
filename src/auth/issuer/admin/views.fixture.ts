/** @internal */
export const BADGE_SUCCESS =
  "inline-flex items-center rounded-selector border-field font-medium px-2.5 py-0.5 text-xs [--tone-fg:var(--color-success-foreground)] [--tone-soft-border:var(--color-status-success-border)] [--tone-soft-fg:var(--color-status-success-subtle-foreground)] [--tone-soft:var(--color-status-success-subtle)] [--tone-text:var(--color-success-text)] [--tone:var(--color-success)] border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]";

/** @internal */
export const BUTTON_DESTRUCTIVE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]";

/** @internal */
export const BUTTON_DESTRUCTIVE_OUTLINE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)] border-(--tone-text) bg-transparent text-(--tone-text) [--focus-ring:var(--color-ring)] hover:bg-(--tone-soft)";

/** The members form's primary submit button. @internal */
export const BUTTON_MEMBER_SUBMIT =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]";

/** @internal */
export const BUTTON_NEUTRAL_OUTLINE =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] bg-transparent [--focus-ring:var(--color-ring)] border-input text-foreground hover:bg-accent hover:text-accent-foreground";

/** A primary submit button set at the start of its column. @internal */
export const BUTTON_SUBMIT =
  "state-busy state-disabled inline-flex items-center justify-center gap-2 rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm [--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)] hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)] self-start";

/** @internal */
export const CARD_DESCRIPTION = "col-start-1 text-sm text-muted-foreground";

/** @internal */
export const CARD_HEADER = "grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5";

/** @internal */
export const CARD_TITLE = "col-start-1 leading-none font-semibold text-card-foreground";

/** A value shown for copying. @internal */
export const CODE_BLOCK = "rounded-field border-field border-border px-3 py-2 font-mono text-sm break-all text-foreground select-all";

/** @internal */
export const EMPTY_STATE = "flex flex-col items-center gap-3 rounded-box border-field border-dashed border-border p-8 text-center";

/** An empty state's description, and a capped paragraph. @internal */
export const EMPTY_STATE_DESCRIPTION = "max-w-prose text-sm text-pretty text-muted-foreground";

/** @internal */
export const FIELD = "group/field flex w-full gap-3 data-[invalid]:text-destructive-text flex-col";

/** @internal */
export const FIELD_LABEL = "flex w-fit items-center gap-2 text-sm leading-snug font-medium text-foreground group-data-[disabled]/field:opacity-50";

/** A field's label, read by assistive technology only. @internal */
export const FIELD_LABEL_HIDDEN = `${FIELD_LABEL} sr-only`;

/** The email field's fieldset in the members form. @internal */
export const FIELD_MEMBER_EMAIL = "group/field flex w-full gap-3 data-[invalid]:text-destructive-text flex-col sm:flex-1";

/** The role field's fieldset in the members form. @internal */
export const FIELD_MEMBER_ROLE = "group/field flex w-full gap-3 data-[invalid]:text-destructive-text flex-col sm:w-48";

/** The role field's fieldset in a table row. @internal */
export const FIELD_ROLE = "group/field flex gap-3 data-[invalid]:text-destructive-text flex-col w-40";

/** @internal */
export const INPUT = "state-busy state-disabled field-chrome state-invalid focus-ring h-control-md text-sm";

/** An underlined link. @internal */
export const LINK =
  "[--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] rounded-sm text-(--tone-text) focus-ring-outset underline underline-offset-4";

/** A link underlined on hover. @internal */
export const LINK_HOVER =
  "[--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)] rounded-sm text-(--tone-text) focus-ring-outset no-underline hover:underline";

/** @internal */
export const TABLE = "w-full border-collapse text-sm [&amp;_td]:px-4 [&amp;_td]:py-2 [&amp;_th]:px-4 [&amp;_th]:py-2";

/** @internal */
export const TABLE_SCROLL = "overflow-auto rounded-box border-field border-border focus-ring";

/** @internal */
export const TEXTAREA =
  "state-busy state-disabled field-sizing-content field-chrome h-auto max-h-64 min-h-16 resize-y state-invalid py-2 focus-ring text-sm";
