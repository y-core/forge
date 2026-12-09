import { ANNOUNCE_FAILURE_ATTR } from "./announcer-contract";
import { BIND_ATTR_ATTR, BIND_TEXT_ATTR } from "./bind-contract";
import { ACTIVE_COMPOSITE_ITEM } from "./composite-contract";
import { DIALOG_OPEN_MODAL_ATTR } from "./dialog-contract";
import { INPUT_FORMAT_ATTR } from "./input-format-contract";
import { MENU_KEEP_OPEN_ATTR } from "./menu-contract";
import { NAVBAR_DRAWER_ATTR } from "./navbar-contract";
import { OTP_LENGTH_ATTR } from "./otp-input-contract";
import { POPOVER_COORDS_ATTR } from "./overlay-contract";
import { TABS_ACTIVATION_ATTR, TABS_MOUNTED_ATTR } from "./tabs-contract";
import { TOGGLE_GROUP_MULTIPLE_ATTR } from "./toggle-contract";
import { TOOLBAR_ITEM_ATTR } from "./toolbar-contract";
import { TOOLTIP_MOUNTED_ATTR } from "./tooltip-contract";
import { TURNSTILE_ATTRS } from "./turnstile-contract";

// `data-theme-preference` is literal because its constant, `THEME_ATTR`, lives in `ui/chrome`, which LEAF `ui/contracts` cannot import.
/** Every `data-*` name that addresses structure or wires a controller, with the reason it exists. @internal */
export const WIRING_ATTRS: Record<string, string> = {
  "data-slot": "the addressable-element token itself",
  "data-scope": "names the browser scope that resumes this island",
  "data-ref": "the handle a scope's own setup addresses an element by",
  "data-field": "the form field a bound control reads and writes",
  [INPUT_FORMAT_ATTR]: "the input mask a bound control applies",
  [OTP_LENGTH_ATTR]: "how many digits an OTP field's controller keeps",
  "data-hide-above": "the breakpoint above which a dock hides and gives back its page clearance",
  "data-narrow-edge": "the block edge a side Navbar pins to below md, which keys that edge's page clearance",
  [TOGGLE_GROUP_MULTIPLE_ATTR]: "whether a toggle group is checkboxes or radios",
  [TABS_ACTIVATION_ATTR]: "whether a tab set activates on focus or on click",
  "data-value": "the value a bound control publishes to its scope",
  "data-compact": "whether a toolbar flyout drops its width floor",

  [TURNSTILE_ATTRS.sitekey]: "Cloudflare's, passed to the Turnstile widget verbatim",
  [TURNSTILE_ATTRS.load]: "when the Turnstile script is fetched",
  [TURNSTILE_ATTRS.challenge]: "Cloudflare's, passed to the Turnstile widget verbatim",
  [TURNSTILE_ATTRS.action]: "Cloudflare's, passed to the Turnstile widget verbatim",
  [TURNSTILE_ATTRS.cData]: "Cloudflare's, passed to the Turnstile widget verbatim",
  [TURNSTILE_ATTRS.responseFieldName]: "Cloudflare's, passed to the Turnstile widget verbatim",
  [TURNSTILE_ATTRS.language]: "Cloudflare's, passed to the Turnstile widget verbatim",
  [TURNSTILE_ATTRS.tabindex]: "Cloudflare's, passed to the Turnstile widget verbatim",

  [DIALOG_OPEN_MODAL_ATTR]: "asks the client runtime to call showModal(), which has no markup spelling",
  [ACTIVE_COMPOSITE_ITEM]: "marks the one item holding a composite's roving tab stop",
  [MENU_KEEP_OPEN_ATTR]: "marks a link row that leaves its menu open, which an `<a>` cannot say as an invoker",
  [TOOLBAR_ITEM_ATTR]: "marks a toolbar's roving-focus candidates",
  [BIND_ATTR_ATTR]: "which attribute a signal writes",
  [BIND_TEXT_ATTR]: "which signal a text node reads",
  [TABS_MOUNTED_ATTR]: "marks a tab set its controller has taken over",
  [TOOLTIP_MOUNTED_ATTR]: "marks a tooltip its controller has taken over",
  [NAVBAR_DRAWER_ATTR]: "arms the drawer controller on a narrow viewport",
  [POPOVER_COORDS_ATTR]: "the anchor rect a popover is positioned against",
  [ANNOUNCE_FAILURE_ATTR]: "the message a failure panel is announced with when it arrives",

  "data-filter": "the auth tokens an element is shown for",

  "data-theme-preference": "the stored light/dark preference a page boots with",
};

/** The `data-*` prefixes under which every name is wiring. @internal */
export const WIRING_PREFIXES: readonly string[] = ["data-on-", "data-hx-"];
