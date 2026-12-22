import { DARK_CLASS, DARK_THEME_PREF, DEFAULT_THEME_PREF, THEME_ATTR, THEME_PREFS } from "../contracts/theme-toggle-contract";

/** localStorage key for the persisted theme preference. @public */
export const THEME_STORAGE_KEY = "themePreference";

/** Inline script that sets the theme attribute and `.dark` class before first paint. @public */
export const FOUC_SCRIPT =
  `(function(){var e="${DEFAULT_THEME_PREF}";try{e=localStorage.getItem("${THEME_STORAGE_KEY}")}catch(_){}` +
  `if(${JSON.stringify(THEME_PREFS)}.indexOf(e)<0)e="${DEFAULT_THEME_PREF}";` +
  `document.documentElement.setAttribute("${THEME_ATTR}",e);` +
  `if(e==="${DARK_THEME_PREF}"` +
  /* modern-css-allow: forge-ui-platform-theme-detection — the theme is class-driven, so the media query only resolves the `system` preference into that class */
  `||(e==="${DEFAULT_THEME_PREF}"&&typeof window.matchMedia==="function"&&window.matchMedia("(prefers-color-scheme: dark)").matches)){` +
  `document.documentElement.classList.add("${DARK_CLASS}")}})();`;

/** The CSP source expression that admits `FOUC_SCRIPT` inline, for `script-src`. @public */
export const FOUC_SCRIPT_HASH = "'sha256-eEixsGsOCHMH6iH5mF5YYnSEOnJOHFZ488NxO3iCcpo='";
