import { describe, expect, it } from "bun:test";

import { createFakeTree } from "../../ui/client/dom.fixture";
import { resumeScope } from "../../ui/client/resume";
import { SITE_DATA_CSRF_HEADER_ATTR, SITE_DATA_PATH_ATTR, SITE_DATA_SCOPE, SITE_DATA_TOKEN_ATTR } from "../site-data-contract";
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

  it("passes on the passkey PRF handler registration unchanged", () => {
    expect(registerPasskeyPrfHandler).toBe(fromPasskey);
  });
});
