import { describe, expect, it } from "bun:test";

import { ADMIN_ROUTES, GRACE, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";

describe("registerAuthIssuerAdmin", () => {
  it("serves every page it was handed to a signed-in administrator", async () => {
    const browser = issuerAdminBrowser(mountIssuerAdmin().app);
    await browser.signIn();
    const pages = [
      ADMIN_ROUTES.clients.list.href(),
      ADMIN_ROUTES.clients.new.href(),
      ADMIN_ROUTES.clients.show.href({ id: NOTES.id }),
      ADMIN_ROUTES.clients.members.href({ id: NOTES.id }),
      ADMIN_ROUTES.grants.show.href({ id: GRACE.id }),
    ];
    const answers = await Promise.all(pages.map(async (page) => [(await browser.get(page)).status]));
    expect(answers).toEqual(pages.map(() => [200]));
  });

  it("answers nothing it was not handed", async () => {
    const browser = issuerAdminBrowser(mountIssuerAdmin().app);
    await browser.signIn();
    expect((await browser.get("/admin/tokens")).status).toBe(404);
  });
});
