import { describe, expect, it } from "bun:test";

import { adminRoutes, fixedGrace, issuerAdminBrowser, mountIssuerAdmin, NOTES } from "./admin.fixture";

describe("registerAuthIssuerAdmin", () => {
  it("serves every page it was handed to a signed-in administrator", async () => {
    const browser = issuerAdminBrowser(mountIssuerAdmin().app);
    await browser.signIn();
    const pages = [
      adminRoutes.overview.href(),
      adminRoutes.sessions.href(),
      adminRoutes.activity.href(),
      adminRoutes.clients.list.href(),
      adminRoutes.clients.new.href(),
      adminRoutes.clients.show.href({ id: NOTES.id }),
      adminRoutes.clients.members.href({ id: NOTES.id }),
      adminRoutes.grants.show.href({ id: fixedGrace.id }),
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
