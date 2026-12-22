import { describe, expect, it } from "bun:test";

import { FakeEvent, createFakeTree } from "../../ui/client/dom.fixture";
import { resumeScope } from "../../ui/client/resume";
import { THEME_ATTR } from "../../ui/contracts/theme-toggle-contract";
import { SITE_DATA_CSRF_HEADER_ATTR, SITE_DATA_PATH_ATTR, SITE_DATA_SCOPE, SITE_DATA_TOKEN_ATTR } from "../site-data-contract";
import { AUTH_THEME_LINK_SCOPE } from "../theme-link-contract";
// warden-allow code-rules-import-alias — compares each re-export against its home, which share one name
import { registerPasskeyPrfHandler as fromPasskey } from "./passkey";
import { registerPasskeyPrfHandler } from "./scopes";

describe("importing the auth client scopes", () => {
  it("registers the site-data scope, so resuming its root mounts it", () => {
    const { doc, el } = createFakeTree();
    const root = el("DIV", {
      "data-scope": SITE_DATA_SCOPE,
      [SITE_DATA_PATH_ATTR]: "/auth/signout/site-data",
      [SITE_DATA_TOKEN_ATTR]: "tok",
      [SITE_DATA_CSRF_HEADER_ATTR]: "X-CSRF-Token",
    });
    doc.body.append(root);

    expect(resumeScope(root as unknown as HTMLElement)).toBeDefined();
    expect(doc.defaultView.requests.map((request) => request.url)).toEqual(["/auth/signout/site-data"]);
  });

  it("registers the theme-link scope, so a resumed link carries the page's theme when followed", () => {
    const { doc, el } = createFakeTree();
    Object.assign(doc, { documentElement: doc.root, baseURI: "https://app.example/" });
    doc.root.setAttribute(THEME_ATTR, "dark");
    const link = el("A", { "data-scope": AUTH_THEME_LINK_SCOPE, href: "https://auth.example/account" });
    doc.body.append(link);

    expect(resumeScope(link as unknown as HTMLElement)).toBeDefined();
    link.dispatchEvent(new FakeEvent("click"));
    expect(link.getAttribute("href")).toBe("https://auth.example/account?theme=dark");
  });

  it("passes on the passkey PRF handler registration unchanged", () => {
    expect(registerPasskeyPrfHandler).toBe(fromPasskey);
  });
});
