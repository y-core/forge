import { describe, expect, it } from "bun:test";

import {
  SIGNIN_POPUP,
  SIGNIN_POPUP_CHANNEL,
  SIGNIN_POPUP_OUTCOME_EVENT,
  SIGNIN_POPUP_PATH_ATTR,
  SIGNIN_POPUP_SCOPE,
  SIGNIN_POPUP_SIGNED_IN,
} from "./signin-popup-contract";

describe("the sign-in popup contract", () => {
  it("pins every name the server markup, the callback page and the controller share", () => {
    expect({
      SIGNIN_POPUP,
      SIGNIN_POPUP_CHANNEL,
      SIGNIN_POPUP_OUTCOME_EVENT,
      SIGNIN_POPUP_PATH_ATTR,
      SIGNIN_POPUP_SCOPE,
      SIGNIN_POPUP_SIGNED_IN,
    }).toEqual({
      SIGNIN_POPUP: { trigger: "auth-signin-popup-trigger", dialog: "auth-signin-popup-dialog", retry: "auth-signin-popup-retry" },
      SIGNIN_POPUP_CHANNEL: "forge:auth-signin-popup",
      SIGNIN_POPUP_OUTCOME_EVENT: "auth-signin-popup:outcome",
      SIGNIN_POPUP_PATH_ATTR: "data-auth-signin-popup-path",
      SIGNIN_POPUP_SCOPE: "auth-signin-popup",
      SIGNIN_POPUP_SIGNED_IN: "signed-in",
    });
  });

  it("gives each ref its own name", () => {
    const refs = Object.values(SIGNIN_POPUP);
    expect(new Set(refs).size).toBe(refs.length);
  });
});
