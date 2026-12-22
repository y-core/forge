import type { ContrastPair, ContrastSide, Criterion, Mode, ScalePair, ScaleSide } from "./types";

/** The contrast-ratio floor and title of each criterion the audit enforces. @public */
export const CRITERION: Readonly<Record<Criterion, { floor: number; name: string }>> = {
  "1.4.3": { floor: 4.5, name: "Contrast (Minimum) — text" },
  "1.4.11": { floor: 3, name: "Non-text Contrast — UI components" },
};

/** The step a side resolves to in one mode. @public */
export function resolveSideStep(side: ScaleSide, mode: Mode): number {
  return typeof side.step === "number" ? side.step : side.step[mode];
}

const gray = (step: number): ScaleSide => ({ kind: "scale", token: `--gray-${step + 1}`, family: "gray", step });
const accent = (step: number): ScaleSide => ({ kind: "scale", token: `--accent-${step + 1}`, family: "accent", step });
const fixed = (token: string): ContrastSide => ({ kind: "fixed", token });

/** `--accent-contrast`: the gray ramp's first step in light and its last in dark, one token either way. @public */
export const ACCENT_CONTRAST: ScaleSide = { kind: "scale", token: "--accent-contrast", family: "gray", step: { light: 0, dark: 11 } };

/** Every foreground/background token pair forge's contrast audit measures, with the criterion each is bound by. @public */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  {
    token: "--foreground",
    role: "body text — the single most rendered pair in the library, every unstyled run of text on a page",
    step: "--gray-12",
    foreground: gray(11),
    background: gray(0),
    criterion: "1.4.3",
  },
  {
    token: "--card-foreground",
    role: "text on Card, and on every surface that resolves through it",
    step: "--gray-12",
    foreground: gray(11),
    background: fixed("--card"),
    criterion: "1.4.3",
  },
  {
    token: "--popover-foreground",
    role: "text in Popover, Menu, Tooltip and Select's listbox",
    step: "--gray-12",
    foreground: gray(11),
    background: fixed("--popover"),
    criterion: "1.4.3",
  },
  {
    token: "--secondary-foreground",
    role: "text on a `tone='secondary'` solid fill and every secondary surface",
    step: "--gray-12",
    foreground: gray(11),
    background: fixed("--secondary"),
    criterion: "1.4.3",
  },
  {
    token: "--accent-foreground",
    role: "text on a hovered or highlighted row — Menu.Item, Select's active option",
    step: "--gray-12",
    foreground: gray(11),
    background: fixed("--accent"),
    criterion: "1.4.3",
  },
  {
    token: "--success-foreground",
    role: "text on a solid success fill — Alert and Badge in their success variant",
    step: "--emerald-contrast",
    foreground: fixed("--success-foreground"),
    background: fixed("--success"),
    criterion: "1.4.3",
  },
  {
    token: "--muted-foreground",
    role: "every line of supporting text on a forge surface — Card.Description, Field's label span, FormField.Description",
    step: "--gray-11",
    foreground: gray(10),
    background: gray(2),
    criterion: "1.4.3",
  },
  {
    token: "--input",
    role: "the sole boundary of every text field, textarea, select, and every other control that draws `border-input`",
    step: "--gray-10",
    foreground: gray(9),
    background: gray(2),
    criterion: "1.4.11",
  },
  {
    token: "--input",
    role: "the boundary of a checkbox and a radio, drawn on the page rather than in a panel — and unchanged on check, so it identifies the control in both states while the fill carries the state",
    step: "--gray-10",
    foreground: gray(9),
    background: gray(0),
    criterion: "1.4.11",
  },
  {
    token: "--track",
    role: "the off-state fill of the Switch and Slider tracks — the surface the thumb is read against",
    step: "--gray-10",
    foreground: gray(9),
    background: gray(0),
    criterion: "1.4.11",
  },
  {
    token: "--ring",
    role: "the focus indicator the `focus-ring` utility draws, one stop beyond --input so a focused control stands apart from its resting border",
    step: "--gray-11",
    foreground: gray(10),
    background: gray(2),
    criterion: "1.4.11",
  },
  {
    token: "--primary-foreground",
    role: "text on the primary fill — `Button` at its default `tone='primary'`, the one control every forge app renders",
    step: "--accent-contrast",
    foreground: ACCENT_CONTRAST,
    background: accent(8),
    criterion: "1.4.3",
  },
  {
    token: "--primary-text",
    role: "the primary tone as text — a `tone='primary'` Link, Badge outline, or ghost Button, read on a page surface",
    step: "--accent-11",
    foreground: accent(10),
    background: gray(2),
    criterion: "1.4.3",
  },
  {
    token: "--primary-soft-foreground",
    role: "text on the primary soft surface — `tone='primary' appearance='soft'`",
    step: "--accent-12",
    foreground: accent(11),
    background: accent(2),
    criterion: "1.4.3",
  },
  {
    token: "--success-text",
    role: "success text on a page surface — `tone='success'` in a Link, Status, or ghost Button",
    step: "--emerald-11",
    foreground: fixed("--success-text"),
    background: gray(2),
    criterion: "1.4.3",
  },
  {
    token: "--destructive-text",
    role: "error text — `text-destructive-text` is what FieldError, Label's required marker and Turnstile's fallback resolve to",
    step: "--red-11",
    foreground: fixed("--destructive-text"),
    background: gray(2),
    criterion: "1.4.3",
  },
  {
    token: "--destructive-foreground",
    role: "text on a filled destructive surface — what `Button tone='destructive'` resolves to, and the reason a caller no longer picks a foreground by hand",
    step: "--red-contrast",
    foreground: fixed("--destructive-foreground"),
    background: fixed("--destructive"),
    criterion: "1.4.3",
  },
  {
    token: "--info-text",
    role: "informational text on a page surface — `text-info-text` in a Link or Status of that tone",
    step: "--blue-11",
    foreground: fixed("--info-text"),
    background: gray(2),
    criterion: "1.4.3",
  },
  {
    token: "--info-foreground",
    role: "text on a filled informational surface — what `tone='info' appearance='solid'` resolves to",
    step: "--blue-contrast",
    foreground: fixed("--info-foreground"),
    background: fixed("--info"),
    criterion: "1.4.3",
  },
  {
    token: "--warning-text",
    role: "caution text on a page surface — `tone='warning'` in a Link, Status, or ghost Button",
    step: "--yellow-11",
    foreground: fixed("--warning-text"),
    background: gray(2),
    criterion: "1.4.3",
  },
  {
    token: "--warning-foreground",
    role: "text on the warning surface; near-white on yellow-500 measured 1.83, so the pair inverts rather than darkening the hue out of meaning",
    step: "--yellow-contrast",
    foreground: fixed("--yellow-contrast"),
    background: fixed("--warning"),
    criterion: "1.4.3",
  },

  {
    token: "--status-danger-subtle-foreground",
    role: "the text of a failure panel — Alert and Toast `destructive`, and the `renderError` / `renderValidationErrors` banners",
    step: "--red-12",
    foreground: fixed("--red-12"),
    background: fixed("--status-danger-subtle"),
    criterion: "1.4.3",
  },
  {
    token: "--status-danger-strong-foreground",
    role: "the text of a filled failure chip one stop in, which no forge component renders",
    step: "--red-11",
    foreground: fixed("--red-11"),
    background: fixed("--status-danger-strong"),
    criterion: "1.4.3",
  },
  {
    token: "--status-warning-subtle-foreground",
    role: "the text of a warning panel — Alert and Toast `warning`",
    step: "--yellow-12",
    foreground: fixed("--yellow-12"),
    background: fixed("--status-warning-subtle"),
    criterion: "1.4.3",
  },
  {
    token: "--status-warning-strong-foreground",
    role: "the text of a filled warning chip one stop in, which no forge component renders",
    step: "--yellow-11",
    foreground: fixed("--yellow-11"),
    background: fixed("--status-warning-strong"),
    criterion: "1.4.3",
  },
  {
    token: "--status-success-subtle-foreground",
    role: "the text of a success panel — Alert and Toast `success`, and the `renderSuccess` banner",
    step: "--emerald-12",
    foreground: fixed("--emerald-12"),
    background: fixed("--status-success-subtle"),
    criterion: "1.4.3",
  },
  {
    token: "--status-success-strong-foreground",
    role: "the text of a filled success chip one stop in, which no forge component renders",
    step: "--emerald-11",
    foreground: fixed("--emerald-11"),
    background: fixed("--status-success-strong"),
    criterion: "1.4.3",
  },
  {
    token: "--status-info-subtle-foreground",
    role: "the text of an informational panel — Alert and Toast `info`",
    step: "--blue-12",
    foreground: fixed("--blue-12"),
    background: fixed("--status-info-subtle"),
    criterion: "1.4.3",
  },
  {
    token: "--status-info-strong-foreground",
    role: "the text of a filled informational chip one stop in, which no forge component renders",
    step: "--blue-11",
    foreground: fixed("--blue-11"),
    background: fixed("--status-info-strong"),
    criterion: "1.4.3",
  },
];

/** The pairs whose two sides are both steps on a generated scale, narrowed to that shape. @public */
export function listScalePairs(): readonly ScalePair[] {
  return CONTRAST_PAIRS.filter((pair): pair is ScalePair => pair.foreground.kind === "scale" && pair.background.kind === "scale");
}
