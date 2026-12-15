import { describe, expect, it } from "bun:test";

import { AUTH_THEME_LINK_SCOPE, AUTH_THEME_PARAM } from "./theme-link-contract";

describe("the theme-link contract", () => {
  it("pins the names the auth host, the relying routes and the link scope share", () => {
    expect({ AUTH_THEME_LINK_SCOPE, AUTH_THEME_PARAM }).toEqual({ AUTH_THEME_LINK_SCOPE: "auth-theme-link", AUTH_THEME_PARAM: "theme" });
  });
});
