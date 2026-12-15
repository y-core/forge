import type { ThemePref } from "./types";

/** Resumable-scope name `ThemeToggle` stamps and the chrome client scope registers, resumed eagerly. @public */
export const THEME_SCOPE = "theme";

/** `<html>` attribute that records the active preference. @public */
export const THEME_ATTR = "data-theme-preference";

/** CSS class on `<html>` while dark mode is active. @public */
export const DARK_CLASS = "dark";

/** The stored preference that paints dark whatever the OS prefers. @internal */
export const DARK_THEME_PREF = "dark";

/** Server-default preference (resolved to the OS preference client-side). @public */
export const DEFAULT_THEME_PREF = "system";

/** Every theme preference, in the order the toggle cycles through them. @public */
export const THEME_PREFS = ["light", DARK_THEME_PREF, DEFAULT_THEME_PREF] as const;

/** Whether `value` names one of {@link THEME_PREFS}. @public */
export function isThemePref(value: string | null | undefined): value is ThemePref {
  return (THEME_PREFS as readonly (string | null | undefined)[]).includes(value);
}
