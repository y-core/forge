import "../../ui/core/client";
import { registerScope } from "../../ui/client/resume";
import { PASSKEY_SCOPE } from "../passkey-contract";
import { SITE_DATA_SCOPE } from "../site-data-contract";
import { AUTH_THEME_LINK_SCOPE } from "../theme-link-contract";
import { mountPasskey } from "./passkey";
import { mountSiteData } from "./site-data";
import { mountThemeLink } from "./theme-link";

// Eager because the markup carries no `data-on-*` action of its own: a lazy scope has nothing to
// resume it, and an unsupported browser must be told so before the button is pressed, not after.
registerScope(PASSKEY_SCOPE, { eager: true, setup: ({ root, follow }) => mountPasskey(root, follow) });
registerScope(SITE_DATA_SCOPE, { eager: true, setup: ({ root }) => mountSiteData(root) });
export { registerPasskeyPrfHandler } from "./passkey";
registerScope(AUTH_THEME_LINK_SCOPE, { eager: true, setup: ({ root, signal }) => mountThemeLink(root, signal) });
