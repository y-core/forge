import type { AcceptedContrastRow } from "./types";

/** The decorative contrast pairs WCAG 1.4.11 does not bind, each pinned at its measured value. @public */
export const ACCEPTED_CONTRAST: readonly AcceptedContrastRow[] = [
  {
    token: "--border",
    step: "--gray-6",
    value: { light: "oklch(88.53% 0 0)", dark: "oklch(34.85% 0 0)" },
    measured: { light: { "--background": 1.34, "--card": 1.38, "--muted": 1.24 }, dark: { "--background": 1.66, "--card": 1.55, "--muted": 1.4 } },
    reason:
      "decorative separation only — a hairline, a divider, a surface edge. It identifies no control and reports no state, so WCAG 1.4.11 does not bind. It is faint by design and measured so rather than assumed: a hairline that reads as a hairline is what a surface edge should be, and recording the number is what keeps that a choice someone made rather than one nobody checked.",
  },
  {
    token: "--status-danger-border",
    step: "--red-6",
    value: { light: "var(--color-red-200)", dark: "var(--color-red-800)" },
    measured: {
      light: { "--status-danger-subtle": 1.33, "--status-danger-strong": 1.19 },
      dark: { "--status-danger-subtle": 1.93, "--status-danger-strong": 1.2 },
    },
    reason:
      "the decorative edge of a failure panel or chip. The fill and the text carry the meaning and are both audited above; the border only bounds them, so it identifies no control and reports no state and WCAG 1.4.11 does not bind.",
  },
  {
    token: "--status-warning-border",
    step: "--yellow-6",
    value: { light: "var(--color-yellow-200)", dark: "var(--color-yellow-800)" },
    measured: {
      light: { "--status-warning-subtle": 1.12, "--status-warning-strong": 1.08 },
      dark: { "--status-warning-subtle": 2.12, "--status-warning-strong": 1.27 },
    },
    reason:
      "the decorative edge of a warning panel or chip. Lowest of the four in light, because yellow's -50 and -200 sit close together in luminance — a fainter hairline, not a weaker signal, since the signal is the fill.",
  },
  {
    token: "--status-success-border",
    step: "--emerald-6",
    value: { light: "var(--color-emerald-200)", dark: "var(--color-emerald-800)" },
    measured: {
      light: { "--status-success-subtle": 1.21, "--status-success-strong": 1.13 },
      dark: { "--status-success-subtle": 1.99, "--status-success-strong": 1.26 },
    },
    reason:
      "the decorative edge of a success panel or chip. Same argument as --status-danger-border: bounding a surface is not identifying a control.",
  },
  {
    token: "--status-info-border",
    step: "--blue-6",
    value: { light: "var(--color-blue-200)", dark: "var(--color-blue-800)" },
    measured: {
      light: { "--status-info-subtle": 1.31, "--status-info-strong": 1.17 },
      dark: { "--status-info-subtle": 1.67, "--status-info-strong": 1.18 },
    },
    reason:
      "the decorative edge of an informational panel or chip. Same argument as --status-danger-border: bounding a surface is not identifying a control.",
  },
];
