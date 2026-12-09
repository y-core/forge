import type { PresentationAttrsProps } from "./types";
/** Every color intent a forge surface can carry; `neutral` is the un-toned default. @public */
export const TONES = ["neutral", "primary", "secondary", "destructive", "info", "success", "warning"] as const;

/** How a tone is painted — the emphasis levels every toned surface chooses from. @public */
export const APPEARANCES = ["solid", "soft", "outline", "ghost", "link"] as const;

/** Every presentational attribute forge emits — the enum half of the vocabulary. @public */
export const PRESENTATION_ATTRS = {
  /** The color intent the surface carries — one of {@link TONES}. */
  tone: "data-tone",
  /** How that tone is painted — one of {@link APPEARANCES}. */
  appearance: "data-appearance",
  /** The control height, one of {@link Size}. */
  size: "data-size",
  /** Where a decoration or a fanned layer sits relative to its host. */
  placement: "data-placement",
  /** Where a fixed container sits on the viewport. */
  position: "data-position",
  /** Which side of a control its label sits on. */
  labelPlacement: "data-label-placement",
  /** Link's text decoration, deliberately not the `appearance` emphasis axis. */
  decoration: "data-decoration",
  /** A legend's type scale, deliberately not the `appearance` emphasis axis. */
  as: "data-as",
  /** Present while a field collapses by width; a flag rather than a choice. */
  responsive: "data-responsive",
} as const;

/** Builds the presentational attributes for an SSR element, to be spread onto it. @public */
export function createPresentationAttrs(presentation: PresentationAttrsProps): Record<string, string> {
  // Literal keys, never `PRESENTATION_ATTRS.tone`: a runtime reference would retain the whole table
  // in every bundle that spreads one of these.
  return {
    ...(presentation.tone === undefined ? {} : { "data-tone": presentation.tone }),
    ...(presentation.appearance === undefined ? {} : { "data-appearance": presentation.appearance }),
    ...(presentation.size === undefined ? {} : { "data-size": presentation.size }),
    ...(presentation.placement === undefined ? {} : { "data-placement": presentation.placement }),
    ...(presentation.position === undefined ? {} : { "data-position": presentation.position }),
    ...(presentation.labelPlacement === undefined ? {} : { "data-label-placement": presentation.labelPlacement }),
    ...(presentation.decoration === undefined ? {} : { "data-decoration": presentation.decoration }),
    ...(presentation.as === undefined ? {} : { "data-as": presentation.as }),
    ...(presentation.responsive ? { "data-responsive": "" } : {}),
  };
}
