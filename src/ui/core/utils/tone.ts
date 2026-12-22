import type { Appearance, Tone } from "../../contracts/types";
import { APPEARANCES } from "../../contracts/vocabulary";
import { cn } from "./cn";
import { cva } from "./cva";

const TONE_VARS: Record<Tone, string> = {
  neutral: cn(
    "[--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)]",
  ),
  primary: cn(
    "[--tone-fg:var(--color-primary-foreground)] [--tone-soft-border:var(--color-primary-soft-border)] [--tone-soft-fg:var(--color-primary-soft-foreground)] [--tone-soft:var(--color-primary-soft)] [--tone-text:var(--color-primary-text)] [--tone:var(--color-primary)]",
  ),
  secondary: cn(
    "[--tone-fg:var(--color-secondary-foreground)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-muted-foreground)] [--tone-soft:var(--color-muted)] [--tone-text:var(--color-muted-foreground)] [--tone:var(--color-secondary)]",
  ),
  destructive: cn(
    "[--tone-fg:var(--color-destructive-foreground)] [--tone-soft-border:var(--color-status-danger-border)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft:var(--color-status-danger-subtle)] [--tone-text:var(--color-destructive-text)] [--tone:var(--color-destructive)]",
  ),
  info: cn(
    "[--tone-fg:var(--color-info-foreground)] [--tone-soft-border:var(--color-status-info-border)] [--tone-soft-fg:var(--color-status-info-subtle-foreground)] [--tone-soft:var(--color-status-info-subtle)] [--tone-text:var(--color-info-text)] [--tone:var(--color-info)]",
  ),
  success: cn(
    "[--tone-fg:var(--color-success-foreground)] [--tone-soft-border:var(--color-status-success-border)] [--tone-soft-fg:var(--color-status-success-subtle-foreground)] [--tone-soft:var(--color-status-success-subtle)] [--tone-text:var(--color-success-text)] [--tone:var(--color-success)]",
  ),
  warning: cn(
    "[--tone-fg:var(--color-warning-foreground)] [--tone-soft-border:var(--color-status-warning-border)] [--tone-soft-fg:var(--color-status-warning-subtle-foreground)] [--tone-soft:var(--color-status-warning-subtle)] [--tone-text:var(--color-warning-text)] [--tone:var(--color-warning)]",
  ),
};

// The ring is read against the appearance's own surface, so every recipe names its own
// `--focus-ring` and none inherits a solid ancestor's (`THEME_GENERATION.md` §3d).
const APPEARANCE_PAINT: Record<Appearance, string> = {
  solid: cn("border-transparent bg-(--tone) text-(--tone-fg) [--focus-ring:var(--tone-fg)]"),
  soft: cn("border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]"),
  outline: cn("border-(--tone-text) bg-transparent text-(--tone-text) [--focus-ring:var(--color-ring)]"),
  ghost: cn("border-transparent bg-transparent text-(--tone-text) [--focus-ring:var(--color-ring)]"),
  link: cn("border-transparent bg-transparent text-(--tone-text) underline-offset-4 [--focus-ring:var(--color-ring)]"),
};

const APPEARANCE_HOVER: Record<Appearance, string> = {
  solid: cn("hover:bg-[color-mix(in_oklab,var(--tone),var(--color-background)_12%)]"),
  soft: cn("hover:bg-[color-mix(in_oklab,var(--tone-soft),var(--tone)_8%)]"),
  outline: cn("hover:bg-(--tone-soft)"),
  ghost: cn("hover:bg-(--tone-soft)"),
  link: cn("hover:underline"),
};

const appearanceRecipes = Object.fromEntries(
  APPEARANCES.map((appearance) => [appearance, `${APPEARANCE_PAINT[appearance]} ${APPEARANCE_HOVER[appearance]}`]),
) as Record<Appearance, string>;

/** Resolves the `tone` × `appearance` paint every toned control composes over, its hover feedback included. @public */
export const resolveToneClasses = cva({
  variants: { tone: TONE_VARS, appearance: appearanceRecipes },
  defaultVariants: { tone: "neutral", appearance: "solid" },
});

/** Resolves the same paint as {@link resolveToneClasses} without the hover feedback, for a toned surface the pointer cannot act on. @public */
export const resolveToneSurfaceClasses = cva({
  variants: { tone: TONE_VARS, appearance: APPEARANCE_PAINT },
  defaultVariants: { tone: "neutral", appearance: "solid" },
});

/** The tone's custom properties alone, without its paint. @internal */
export function toneTokens(tone: Tone): string {
  return TONE_VARS[tone];
}
