import { describe, expect, it } from "bun:test";

import { authorizeUrl, issuerBrowser, mountIssuer } from "./front.fixture";

describe("registerAuthIssuer", () => {
  it("serves /authorize and both halves of the sign-out on the routes it was handed", async () => {
    const browser = issuerBrowser(mountIssuer().app);
    await browser.signIn();
    const answers = [await browser.get(authorizeUrl()), await browser.get("/signout"), await browser.submit("/signout")];
    expect(answers.map((res) => res.status)).toEqual([302, 200, 303]);
  });

  it("answers nothing it was not handed", async () => {
    expect((await issuerBrowser(mountIssuer().app).get("/token")).status).toBe(404);
  });
});
