import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { render } from "../../../testing/render";
import { mount, withCompiledCss } from "../../../ui/client/browser.fixture";
import { createIcon } from "../../../ui/core/icon";
import { adminRoutes, NOTES } from "./admin.fixture";
import { AuthIssuerMembersView } from "./grant-views";
import type { AuthIssuerFieldError } from "./types";

const icon = createIcon("/sprite.svg", {
  "icon-alert": "0 0 16 16",
  "icon-chevron-down": "0 0 16 16",
  "icon-chevron-right": "0 0 16 16",
  "icon-key": "0 0 16 16",
});

async function mountMembers(page: Page, fieldError: AuthIssuerFieldError | null, roles: readonly string[]): Promise<void> {
  const view = AuthIssuerMembersView({
    client: { ...NOTES, roles },
    members: [],
    nextCursor: null,
    invitations: [],
    invitationsCursor: null,
    email: "",
    grantRole: "member",
    fieldError,
    invitedTo: null,
    csrfToken: "t-add",
    cancelToken: "t-cancel",
    routes: adminRoutes,
    icon,
  });
  await mount(page, await withCompiledCss(await render(view)));
}

async function boxOf(locator: Locator): Promise<{ top: number; bottom: number; left: number; width: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element is not drawn");
  const tenths = (px: number): number => Math.round(px * 10) / 10;
  return { top: tenths(box.y), bottom: tenths(box.y + box.height), left: tenths(box.x), width: tenths(box.width) };
}

async function readForm(page: Page) {
  return {
    email: await boxOf(page.getByLabel("Email address")),
    role: await boxOf(page.getByLabel("Role")),
    button: await boxOf(page.getByRole("button", { name: "Grant access" })),
    note: await boxOf(page.locator("[data-ref='issuer-member-note']")),
  };
}

const REFUSED = "That address was refused, for a reason long enough to need a second line under a narrow field.";

const CASES: readonly { name: string; fieldError: AuthIssuerFieldError | null; roles: readonly string[] }[] = [
  { name: "no error", fieldError: null, roles: [] },
  { name: "an error at the address", fieldError: { field: "email", message: REFUSED }, roles: [] },
  { name: "an error at the role", fieldError: { field: "role", message: REFUSED }, roles: [] },
  { name: "listed roles", fieldError: null, roles: ["member", "editor"] },
  { name: "listed roles and an error at the role", fieldError: { field: "role", message: REFUSED }, roles: ["member", "editor"] },
];

test.describe("AuthIssuerMembersView — the form granting access, 1280px wide", { tag: "@cross-engine" }, () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const { name, fieldError, roles } of CASES) {
    test(`gives the address room, lines the button up with the inputs and sets the note below, with ${name}`, async ({ page }) => {
      await mountMembers(page, fieldError, roles);
      const { email, role, button, note } = await readForm(page);

      expect(email.width).toBeGreaterThanOrEqual(300);
      expect([role, button].map(({ top, bottom }) => ({ top, bottom }))).toEqual([
        { top: email.top, bottom: email.bottom },
        { top: email.top, bottom: email.bottom },
      ]);
      expect(note.left).toBe(email.left);
      const errors = await page.locator("[data-slot~='field-error']").all();
      const fieldsEnd = Math.max(button.bottom, ...(await Promise.all(errors.map(async (error) => (await boxOf(error)).bottom))));
      expect(note.top).toBeGreaterThanOrEqual(fieldsEnd);
    });
  }
});

test.describe("AuthIssuerMembersView — the form granting access on a narrow screen", { tag: "@cross-engine" }, () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test("stacks the address, the role, the button and the note", async ({ page }) => {
    await mountMembers(page, null, []);
    const { email, role, button, note } = await readForm(page);

    expect([role.top >= email.bottom, button.top >= role.bottom, note.top >= button.bottom]).toEqual([true, true, true]);
    expect(role.width).toBe(email.width);
  });

  test("sets the role's label at least twice as far from the address above it as from its own input", async ({ page }) => {
    await mountMembers(page, null, []);
    const { email, role } = await readForm(page);
    const label = await boxOf(page.locator("label[for='field-role']"));

    expect(Math.round(label.top - email.bottom)).toBeGreaterThanOrEqual(2 * Math.round(role.top - label.bottom));
  });
});
