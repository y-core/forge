// Generated from src/ui/contracts/mod.ts by `bun run gen:bundles` — do not edit.

// src/ui/contracts/alert-contract.ts
var ALERT_SCOPE = "alert";

// src/ui/contracts/announcer-contract.ts
var ANNOUNCER_SCOPE = "announcer";
var ANNOUNCER_REGION_SLOTS = {
  polite: "announcer-polite",
  assertive: "announcer-assertive"
};
var ANNOUNCE_SETTLE_MS = 200;
var ANNOUNCE_LINGER_MS = 7e3;
var ANNOUNCE_BUSY_CHANNEL = "busy";
var ANNOUNCE_COPY_CHANNEL = "copy";
var ANNOUNCE_DOWNLOAD_CHANNEL = "download";
var ANNOUNCE_FORM_ERROR_CHANNEL = "form-error";
var ANNOUNCE_FAILURE_CHANNEL = "failure";
var ANNOUNCE_FAILURE_ATTR = "data-announce-failure";
var ANNOUNCE_TOAST_CHANNEL = "toast";
var ANNOUNCE_TURNSTILE_CHANNEL = "turnstile";

// src/ui/contracts/bind-contract.ts
var BIND_TEXT_ATTR = "data-bind-text";
var BIND_ATTR_ATTR = "data-bind-attr";
var URL_BOUND_ATTRS = /* @__PURE__ */ new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "cite",
  "background",
  "data",
  "xlink:href",
  "xml:base"
]);
var SAFE_BOUND_SCHEMES = /* @__PURE__ */ new Set(["http:", "https:", "mailto:", "tel:"]);
var BOUND_URL_NOISE = /[\u0000-\u0020\u007f-\u009f]/g;
var HX_SCRIPT_ATTRS = /* @__PURE__ */ new Set(["hx-vals", "hx-headers", "hx-confirm", "hx-trigger", "hx-status", "hx-config", "hx-boost"]);
var HX_SELECTOR_ATTRS = /* @__PURE__ */ new Set([
  "hx-target",
  "hx-swap",
  "hx-select",
  "hx-select-oob",
  "hx-swap-oob",
  "hx-include",
  "hx-indicator",
  "hx-disable",
  "hx-sync"
]);
var HX_MODIFIER_SUFFIX = /(?:[^a-z0-9](?:inherited|append|[0-9][0-9x]{0,2}))+$/;
function hxBaseName(attribute) {
  const lower = attribute.toLowerCase();
  const unprefixed = lower.startsWith("data-") ? lower.slice("data-".length) : lower;
  return (unprefixed.split(":")[0] ?? unprefixed).replace(HX_MODIFIER_SUFFIX, "");
}
function parseHxBase(attribute) {
  const lower = attribute.toLowerCase();
  return lower.startsWith("hx-") || lower.startsWith("data-hx-") ? hxBaseName(lower) : "";
}
function isHandlerAttr(attribute) {
  return attribute.toLowerCase().startsWith("on") || parseHxBase(attribute).startsWith("hx-on");
}
function isBindAttrRefused(attribute) {
  const lower = attribute.toLowerCase();
  const base = parseHxBase(attribute);
  return isHandlerAttr(attribute) || HX_SCRIPT_ATTRS.has(base) || HX_SELECTOR_ATTRS.has(base) || lower === "srcdoc" || lower === "style";
}
function sanitizeBindAttrValue(attribute, value) {
  if (!URL_BOUND_ATTRS.has(attribute.toLowerCase())) return value;
  const normalized = value.replace(BOUND_URL_NOISE, "").toLowerCase();
  if (/^[/\\]{2}/.test(normalized)) return "#";
  const scheme = normalized.match(/^([a-z][a-z0-9+.-]*):/);
  if (!scheme) return value;
  return SAFE_BOUND_SCHEMES.has(`${scheme[1]}:`) ? value : "#";
}
function bindTextAttr(field) {
  return { [BIND_TEXT_ATTR]: field };
}
function bindAttrAttr(attribute, field) {
  if (isBindAttrRefused(attribute)) {
    throw new Error(`[${BIND_ATTR_ATTR}] "${attribute}" may not be bound to a signal`);
  }
  return { [BIND_ATTR_ATTR]: `${attribute}:${field}` };
}
function parseBindAttr(value) {
  const at = value.lastIndexOf(":");
  if (at <= 0 || at === value.length - 1) return null;
  return { attribute: value.slice(0, at), field: value.slice(at + 1) };
}

// src/ui/contracts/composite-contract.ts
var ACTIVE_COMPOSITE_ITEM = "data-composite-item-active";

// src/ui/contracts/copy-button-contract.ts
var COPY_BUTTON_SCOPE = "copy-button";
var COPY_BUTTON_ATTRS = { value: "data-copy-value", copied: "data-copy-copied", failed: "data-copy-failed" };

// src/ui/contracts/download-button-contract.ts
var DOWNLOAD_BUTTON_SCOPE = "download-button";
var DOWNLOAD_BUTTON_ATTRS = {
  value: "data-download-value",
  filename: "data-download-filename",
  mediaType: "data-download-type",
  started: "data-download-started",
  failed: "data-download-failed"
};

// src/ui/contracts/naming.ts
var deriveTitleId = (rootId) => `${rootId}-title`;
var deriveDescriptionId = (rootId) => `${rootId}-description`;
var deriveTabId = (panelId) => `${panelId}-tab`;
var deriveTriggerId = (popupId) => `${popupId}-trigger`;
function createNameAttrs(naming) {
  if (naming.labelledby !== void 0) return { "aria-labelledby": naming.labelledby };
  if (naming.label !== void 0) return { "aria-label": naming.label };
  return {};
}

// src/ui/contracts/dialog-contract.ts
var DIALOG_SCOPE = "dialog";
var DIALOG_OPEN_MODAL_ATTR = "data-open-modal";
function createDialogNameAttrs(id, naming) {
  const named = createNameAttrs(naming);
  if (Object.keys(named).length > 0) return named;
  return naming.titled === true ? { "aria-labelledby": deriveTitleId(id) } : {};
}

// src/ui/contracts/filter-contract.ts
var FILTER_SCOPE = "filter";

// src/ui/contracts/htmx-contract.ts
var HTMX_TRUSTED_TYPES_POLICY = "forge-htmx";
var FAILURE_FRAGMENT_HEADER = "Forge-Failure-Fragment";

// src/ui/contracts/island-contract.ts
var ISLAND_STATE_ATTR = "data-island-state";
var islandStateKey = ISLAND_STATE_ATTR.slice(5).replaceAll(/-(\w)/g, (_, c) => c.toUpperCase());

// src/ui/contracts/labels.ts
var LABEL_DEFAULTS = {
  alertDismiss: "Dismiss",
  breadcrumbs: "Breadcrumb",
  carouselDots: "Slides",
  carouselRoleDescription: "carousel",
  carouselSlide: "Slide",
  carouselSlideRoleDescription: "slide",
  carouselStrip: "Slides",
  copyButton: "Copy",
  copyButtonCopied: "Copied to the clipboard",
  copyButtonFailed: "Copy failed. Select the text and copy it yourself.",
  dock: "Primary",
  downloadButton: "Download",
  downloadButtonFailed: "Download failed. Copy the text from the page instead.",
  downloadButtonStarted: "Download started",
  filterReset: "Clear",
  navbarToggle: "Menu",
  numberFieldDecrement: "Decrement",
  numberFieldIncrement: "Increment",
  pagination: "Pagination",
  paginationEllipsis: "More pages",
  printButton: "Print",
  spinner: "Loading\u2026",
  themeDark: "Switch theme \u2014 currently dark",
  themeLight: "Switch theme \u2014 currently light",
  themeSystem: "Switch theme \u2014 currently system",
  toast: "Notifications",
  toastDismiss: "Dismiss notification",
  turnstileFallback: "The security challenge couldn't load. Please disable any ad or script blockers for this site and reload the page.",
  turnstileUnsupported: "This browser cannot run the security challenge. Please try again in a current version of Chrome, Edge, Firefox or Safari."
};
var STEP_STATE_LABELS = { complete: "Completed", current: "Current", upcoming: "Not started" };

// src/ui/contracts/state-attrs.ts
var STATE_ATTRS = {
  pressed: "data-pressed",
  checked: "data-checked",
  selected: "data-selected",
  disabled: "data-disabled",
  /** Present while the component holds a validation error. */
  invalid: "data-invalid",
  /** Present while the component is waiting on work it started — a submitting button, a loading field. */
  busy: "data-busy",
  /** Layout axis — `horizontal` or `vertical`. Valued, not a presence flag. */
  orientation: "data-orientation",
  /** Which side a popup sits on relative to its anchor. Valued. */
  side: "data-side",
  /** How a popup is aligned along that side. Valued. */
  align: "data-align",
  /** A component-local enum a stylesheet reads. Valued. Never a serialized payload — that is `data-island-state`. */
  state: "data-state",
  /** Present while a tooltip opened inside the warm window, so its enter skips the fade. */
  instant: "data-instant",
  /** Present from a dismissal until the element is removed — what the exit fade keys on. */
  dismissing: "data-dismissing"
};
function createStateAttrs(state) {
  const attrs = {};
  if (state.pressed) attrs["data-pressed"] = "";
  if (state.checked) attrs["data-checked"] = "";
  if (state.selected) attrs["data-selected"] = "";
  if (state.disabled) attrs["data-disabled"] = "";
  if (state.invalid) attrs["data-invalid"] = "";
  if (state.busy) attrs["data-busy"] = "";
  if (state.orientation) attrs["data-orientation"] = state.orientation;
  if (state.side) attrs["data-side"] = state.side;
  if (state.align) attrs["data-align"] = state.align;
  if (state.state) attrs["data-state"] = state.state;
  return attrs;
}
function createCurrentAttrs(current, kind = "page") {
  return { ...current ? { "aria-current": kind } : {}, ...createStateAttrs({ selected: current }) };
}
function applyStateToElement(el, state) {
  const next = createStateAttrs(state);
  for (const key of Object.keys(state)) {
    if (state[key] === void 0) continue;
    const name = STATE_ATTRS[key];
    const value = next[name];
    if (value === void 0) el.removeAttribute(name);
    else el.setAttribute(name, value);
  }
}

// src/ui/contracts/menu-contract.ts
var MENU_SCOPE = "menu";
var MENU_ITEM_SELECTOR = "[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']";
var MENU_RADIO_SELECTOR = "[role='menuitemradio']";
var MENU_KEEP_OPEN_ATTR = "data-menu-keep-open";
var MENU_GROUP_SELECTOR = "[role='group']";
var MENU_ITEM_CLASS = "flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground [&:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 state-disabled";
function checkableAttrs(role, checked, disabled) {
  if (role !== "menuitemcheckbox" && role !== "menuitemradio") return {};
  const action = disabled ? {} : { "data-on-click": role === "menuitemcheckbox" ? "check" : "select" };
  return { "aria-checked": checked ? "true" : "false", ...createStateAttrs({ checked }), ...action };
}
function createMenuItemAttrs(options = {}) {
  const { closes, role = "menuitem", disabled = false, checked = false } = options;
  return {
    role,
    "data-slot": role === "menuitem" ? "menu-item" : role === "menuitemcheckbox" ? "menu-checkbox-item" : "menu-radio-item",
    ...checkableAttrs(role, checked, disabled),
    ...disabled ? { "aria-disabled": "true" } : closes ? { command: "hide-popover", commandfor: closes } : {}
  };
}

// src/ui/contracts/input-format-contract.ts
var INPUT_FORMAT_SCOPE = "input-format";
var INPUT_FORMAT_ATTR = "data-format";
var SLOT = "#";
var WHITESPACE = /* @__PURE__ */ new Set([" ", "	", "\n", "\r", "\f", "\v"]);
var CONTENT = /^[\p{L}\p{N}]$/u;
function stripFormat(template, value) {
  const templateChars = [...template];
  const separators = new Set(templateChars.filter((char) => char !== SLOT && !CONTENT.test(char)));
  let cursor = 0;
  let significant = "";
  for (const char of value) {
    let at = cursor;
    while (at < templateChars.length && templateChars[at] !== SLOT && templateChars[at] !== char) at += 1;
    if (at < templateChars.length && templateChars[at] !== SLOT && templateChars[at] === char) {
      cursor = at + 1;
      continue;
    }
    if (WHITESPACE.has(char) || separators.has(char)) continue;
    cursor = at < templateChars.length ? at + 1 : templateChars.length;
    significant += char;
  }
  return significant;
}
function applyFormat(template, value) {
  const slots = [...template].filter((char) => char === SLOT).length;
  if (slots === 0) return value;
  const significant = [...stripFormat(template, value)];
  if (significant.length === 0) return "";
  if (significant.length > slots) return value;
  let formatted = "";
  let filled = 0;
  for (const char of template) {
    if (char === SLOT) {
      if (filled === significant.length) break;
      formatted += significant[filled];
      filled += 1;
      continue;
    }
    if (filled < significant.length) formatted += char;
  }
  return formatted;
}

// src/ui/contracts/navbar-contract.ts
var NAVBAR_SCOPE = "navbar";
var NAVBAR_FILTERS_EVENT = "navbar:filters";
var NAVBAR_DRAWER_ATTR = "data-navbar-drawer";

// src/ui/contracts/number-field-contract.ts
var NUMBER_FIELD_SCOPE = "number-field";
var NUMBER_FIELD_STEPPER_SLOTS = {
  increment: "number-field-increment",
  decrement: "number-field-decrement"
};

// src/ui/contracts/otp-input-contract.ts
var OTP_INPUT_SCOPE = "otp-input";
var OTP_LENGTH_ATTR = "data-otp-length";

// src/ui/contracts/print-button-contract.ts
var PRINT_BUTTON_SCOPE = "print-button";

// src/ui/contracts/overlay-contract.ts
var POPOVER_COORDS_ATTR = "data-coords";
var ANCHOR_X_PROPERTY = "--anchor-x";
var ANCHOR_Y_PROPERTY = "--anchor-y";
var POPOVER_SCOPE = "popover";
function createInvokerAttrs(popupId, kind) {
  return { "aria-controls": popupId, "aria-expanded": "false", "aria-haspopup": kind };
}

// src/ui/contracts/scope-events.ts
var SCOPE_EVENTS = ["click", "input", "change", "submit"];

// src/ui/contracts/scope-attrs.ts
function createScopeAttrs(p) {
  const out = {};
  for (const event of SCOPE_EVENTS) {
    const key = `on${event.charAt(0).toUpperCase()}${event.slice(1)}`;
    const value = p[key];
    if (value !== void 0 && value !== "") out[`data-on-${event}`] = value;
  }
  return out;
}

// src/ui/contracts/slider-contract.ts
var SLIDER_SCOPE = "slider";
var SLIDER_OUTPUT_SLOT = "slider-output";

// src/ui/contracts/theme-toggle-contract.ts
var THEME_SCOPE = "theme";
var THEME_ATTR = "data-theme-preference";
var DARK_CLASS = "dark";
var DARK_THEME_PREF = "dark";
var DEFAULT_THEME_PREF = "system";
var THEME_PREFS = ["light", DARK_THEME_PREF, DEFAULT_THEME_PREF];
function isThemePref(value) {
  return THEME_PREFS.includes(value);
}

// src/ui/contracts/toast-contract.ts
var TOAST_SCOPE = "toast";
var TOAST_DURATION_KEY = "duration";
var TOAST_CONTAINER_SCOPE = "toast-container";
var TOAST_SLOTS = {
  container: "toast-container",
  body: "toast-body",
  close: "toast-close"
};

// src/ui/contracts/vocabulary.ts
var TONES = ["neutral", "primary", "secondary", "destructive", "info", "success", "warning"];
var APPEARANCES = ["solid", "soft", "outline", "ghost", "link"];
var PRESENTATION_ATTRS = {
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
  responsive: "data-responsive"
};
function createPresentationAttrs(presentation) {
  return {
    ...presentation.tone === void 0 ? {} : { "data-tone": presentation.tone },
    ...presentation.appearance === void 0 ? {} : { "data-appearance": presentation.appearance },
    ...presentation.size === void 0 ? {} : { "data-size": presentation.size },
    ...presentation.placement === void 0 ? {} : { "data-placement": presentation.placement },
    ...presentation.position === void 0 ? {} : { "data-position": presentation.position },
    ...presentation.labelPlacement === void 0 ? {} : { "data-label-placement": presentation.labelPlacement },
    ...presentation.decoration === void 0 ? {} : { "data-decoration": presentation.decoration },
    ...presentation.as === void 0 ? {} : { "data-as": presentation.as },
    ...presentation.responsive ? { "data-responsive": "" } : {}
  };
}

// src/ui/contracts/tabs-contract.ts
var TABS_SCOPE = "tabs";
var TAB_SELECTOR = "[role='tab']";
var TABLIST_SELECTOR = "[role='tablist']";
var TABS_MOUNTED_ATTR = "data-tabs-mounted";

// src/ui/contracts/toggle-contract.ts
var TOGGLE_GROUP_SCOPE = "toggle-group";
var TOGGLE_GROUP_ITEM_SELECTOR = "[data-slot~='toggle-group-input']";

// src/ui/contracts/toolbar-contract.ts
var TOOLBAR_SCOPE = "toolbar";
var TOOLBAR_ITEM_ATTR = "data-toolbar-item";
var TOOLBAR_ITEM_SELECTOR = `[${TOOLBAR_ITEM_ATTR}]`;

// src/ui/contracts/tooltip-contract.ts
var TOOLTIP_SCOPE = "tooltip";
var TOOLTIP_MOUNTED_ATTR = "data-tooltip-mounted";

// src/ui/contracts/turnstile-contract.ts
var TURNSTILE = {
  /** Root the controller mounts on, holding the frame and both messages. */
  widget: "turnstile",
  /** Box the controller renders Cloudflare's widget into, sized to its published dimensions under `appearance="always"`. */
  frame: "turnstile-frame",
  /** Inline message revealed when the challenge cannot load. */
  fallback: "turnstile-fallback",
  /** Inline message revealed when Turnstile does not support the visitor's browser at all. */
  unsupported: "turnstile-unsupported"
};
var TURNSTILE_ATTRS = {
  sitekey: "data-sitekey",
  size: "data-size",
  load: "data-load",
  challenge: "data-challenge",
  appearance: "data-appearance",
  action: "data-action",
  cData: "data-cdata",
  responseFieldName: "data-response-field-name",
  language: "data-language",
  tabindex: "data-tabindex"
};
var TURNSTILE_LOAD_ON_FOCUS = "focus";
var TURNSTILE_CHALLENGE_ON_SUBMIT = "submit";
var TURNSTILE_SCOPE = "turnstile";
var TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js";
var TURNSTILE_SCRIPT_URL = `${TURNSTILE_SCRIPT_SRC}?render=explicit`;
var TURNSTILE_TRUSTED_TYPES_POLICY = "forge-turnstile";
var TURNSTILE_SCRIPT_TIMEOUT_MS = 1e4;
var TURNSTILE_EXECUTE_TIMEOUT_MS = 15e3;
var TURNSTILE_INTERACTIVE_TIMEOUT_MS = 6e4;
var TURNSTILE_ABANDONED_EVENT = "turnstile:abandoned";
var TURNSTILE_ACTION_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;
var TURNSTILE_CDATA_PATTERN = /^[a-zA-Z0-9_-]{1,255}$/;
export {
  ACTIVE_COMPOSITE_ITEM,
  ALERT_SCOPE,
  ANCHOR_X_PROPERTY,
  ANCHOR_Y_PROPERTY,
  ANNOUNCER_REGION_SLOTS,
  ANNOUNCER_SCOPE,
  ANNOUNCE_BUSY_CHANNEL,
  ANNOUNCE_COPY_CHANNEL,
  ANNOUNCE_DOWNLOAD_CHANNEL,
  ANNOUNCE_FAILURE_ATTR,
  ANNOUNCE_FAILURE_CHANNEL,
  ANNOUNCE_FORM_ERROR_CHANNEL,
  ANNOUNCE_LINGER_MS,
  ANNOUNCE_SETTLE_MS,
  ANNOUNCE_TOAST_CHANNEL,
  ANNOUNCE_TURNSTILE_CHANNEL,
  APPEARANCES,
  BIND_ATTR_ATTR,
  BIND_TEXT_ATTR,
  COPY_BUTTON_ATTRS,
  COPY_BUTTON_SCOPE,
  DARK_CLASS,
  DEFAULT_THEME_PREF,
  DIALOG_OPEN_MODAL_ATTR,
  DIALOG_SCOPE,
  DOWNLOAD_BUTTON_ATTRS,
  DOWNLOAD_BUTTON_SCOPE,
  FAILURE_FRAGMENT_HEADER,
  FILTER_SCOPE,
  HTMX_TRUSTED_TYPES_POLICY,
  INPUT_FORMAT_ATTR,
  INPUT_FORMAT_SCOPE,
  ISLAND_STATE_ATTR,
  LABEL_DEFAULTS,
  MENU_GROUP_SELECTOR,
  MENU_ITEM_CLASS,
  MENU_ITEM_SELECTOR,
  MENU_KEEP_OPEN_ATTR,
  MENU_RADIO_SELECTOR,
  MENU_SCOPE,
  NAVBAR_DRAWER_ATTR,
  NAVBAR_FILTERS_EVENT,
  NAVBAR_SCOPE,
  NUMBER_FIELD_SCOPE,
  NUMBER_FIELD_STEPPER_SLOTS,
  OTP_INPUT_SCOPE,
  OTP_LENGTH_ATTR,
  POPOVER_COORDS_ATTR,
  POPOVER_SCOPE,
  PRESENTATION_ATTRS,
  PRINT_BUTTON_SCOPE,
  SCOPE_EVENTS,
  SLIDER_OUTPUT_SLOT,
  SLIDER_SCOPE,
  STATE_ATTRS,
  STEP_STATE_LABELS,
  TABLIST_SELECTOR,
  TABS_MOUNTED_ATTR,
  TABS_SCOPE,
  TAB_SELECTOR,
  THEME_ATTR,
  THEME_PREFS,
  THEME_SCOPE,
  TOAST_CONTAINER_SCOPE,
  TOAST_DURATION_KEY,
  TOAST_SCOPE,
  TOAST_SLOTS,
  TOGGLE_GROUP_ITEM_SELECTOR,
  TOGGLE_GROUP_SCOPE,
  TONES,
  TOOLBAR_ITEM_ATTR,
  TOOLBAR_ITEM_SELECTOR,
  TOOLBAR_SCOPE,
  TOOLTIP_MOUNTED_ATTR,
  TOOLTIP_SCOPE,
  TURNSTILE,
  TURNSTILE_ABANDONED_EVENT,
  TURNSTILE_ACTION_PATTERN,
  TURNSTILE_ATTRS,
  TURNSTILE_CDATA_PATTERN,
  TURNSTILE_CHALLENGE_ON_SUBMIT,
  TURNSTILE_EXECUTE_TIMEOUT_MS,
  TURNSTILE_INTERACTIVE_TIMEOUT_MS,
  TURNSTILE_LOAD_ON_FOCUS,
  TURNSTILE_SCOPE,
  TURNSTILE_SCRIPT_SRC,
  TURNSTILE_SCRIPT_TIMEOUT_MS,
  TURNSTILE_SCRIPT_URL,
  TURNSTILE_TRUSTED_TYPES_POLICY,
  URL_BOUND_ATTRS,
  applyFormat,
  applyStateToElement,
  bindAttrAttr,
  bindTextAttr,
  createCurrentAttrs,
  createDialogNameAttrs,
  createInvokerAttrs,
  createMenuItemAttrs,
  createNameAttrs,
  createPresentationAttrs,
  createScopeAttrs,
  createStateAttrs,
  deriveDescriptionId,
  deriveTabId,
  deriveTitleId,
  deriveTriggerId,
  isBindAttrRefused,
  isThemePref,
  islandStateKey,
  parseBindAttr,
  sanitizeBindAttrValue,
  stripFormat
};
