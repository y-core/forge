import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import type { JSXNode } from "../../../render/jsx/types";
import { render } from "../../../testing/render";
import { mount, withCompiledCss } from "../../../ui/client/browser.fixture";
import { createFakeAuthIcon, createFakeAuthWebPaths } from "../web.fixture";
import { AccountHomeView } from "./account-home";
import { AuthFactorsView } from "./factors";
import { PasskeyEnrollView } from "./passkey-enroll";
import { SecurityEventListView } from "./security-events";
import { SessionListView } from "./session-list";
import { SigninView } from "./signin";
import type { AuthTopBar } from "./types";

const paths = createFakeAuthWebPaths();

const icon = createFakeAuthIcon();

const topBar: AuthTopBar = { brand: { name: "Acme ID" }, link: { href: paths.account.home(), label: "Account", kind: "up" } };

const SESSION_IDS = ["0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c", "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d"];

const AT = 1735689600000;

const TABLE_PAGES: Readonly<Record<string, () => JSXNode>> = {
  sessions: () =>
    SessionListView({
      rows: SESSION_IDS.map((id, index) => ({
        id,
        signedInAt: AT,
        expiresAt: AT + 1,
        lastSeenAt: AT + index,
        stepUpAt: index === 2 ? AT : null,
        stepUpKind: index === 2 ? "totp-app" : null,
        device: index === 1 ? null : "Firefox on macOS",
      })),
      currentId: SESSION_IDS[0] ?? "",
      revokePath: paths.account.sessionRevoke(),
      revokeToken: "r",
      revokeOthersPath: paths.account.sessionsRevokeOthers(),
      revokeOthersToken: "o",
      topBar,
    }),
  activity: () =>
    SecurityEventListView({
      rows: [
        { id: "a", userId: "u", type: "recovery-codes-issued", factorKind: "recovery-code", sessionId: null, adminId: "x", at: AT },
        { id: "b", userId: "u", type: "factor-guesses", factorKind: "totp-app", sessionId: null, adminId: null, at: AT },
        { id: "c", userId: "u", type: "account-reactivated", factorKind: null, sessionId: null, adminId: "x", at: AT },
      ],
      olderPath: paths.account.activity({}, { searchParams: { after: "c" } }),
      newestPath: paths.account.activity(),
      icon,
      topBar,
    }),
};

const PAGES: Readonly<Record<string, () => JSXNode>> = {
  ...TABLE_PAGES,
  signin: () =>
    SigninView({ submitPath: paths.auth.signinSubmit(), signupPath: paths.auth.signup(), csrfToken: "t", icon, topBar: { brand: topBar.brand } }),
  "account home": () =>
    AccountHomeView({ email: "ada@example.com", paths: paths.account, offered: ["email-otp", "passkey"], icon, topBar: { brand: topBar.brand } }),
  factors: () =>
    AuthFactorsView({
      factors: [
        { kind: "email-otp", state: "always", at: null, lastUsedAt: null },
        { kind: "passkey", state: "none", at: null, lastUsedAt: null },
      ],
      manage: paths.account,
      icon,
      topBar,
    }),
  "passkey enroll": () =>
    PasskeyEnrollView({
      contract: {
        mode: "registration",
        optionsPath: paths.account.passkeyCeremony.begin(),
        verifyPath: paths.account.passkeyCeremony.finish(),
        optionsToken: "o",
        verifyToken: "v",
      },
      exit: { kind: "back", path: paths.account.passkeys() },
      email: "ada@example.com",
      icon,
      topBar: { brand: topBar.brand, link: { href: paths.account.passkeys(), label: "Passkeys", kind: "up" } },
    }),
};

const VIEWPORTS = [
  { name: "a phone", width: 375, height: 812, framed: false },
  { name: "a desktop", width: 1280, height: 800, framed: true },
] as const;

const COLUMN_MAX = 448;

interface Measured {
  readonly frameWidth: number;
  readonly frameLeft: number;
  readonly barTop: number;
  readonly headingTop: number;
  readonly border: string;
  readonly radius: string;
}

async function measure(page: Page, view: JSXNode): Promise<Measured> {
  await mount(page, await withCompiledCss(await render(view), ["auth/sources.css"]));
  return page.evaluate(() => {
    const box = (selector: string) => {
      const found = document.querySelector(selector);
      if (found === null) throw new Error(`no ${selector}`);
      return found;
    };
    const frame = box("[data-slot='auth-layout-frame']");
    const style = getComputedStyle(frame);
    return {
      frameWidth: frame.getBoundingClientRect().width,
      frameLeft: frame.getBoundingClientRect().left,
      barTop: box("[data-slot='auth-top-bar']").getBoundingClientRect().top,
      headingTop: box("h1").getBoundingClientRect().top,
      border: style.borderTopWidth,
      radius: style.borderTopLeftRadius,
    };
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`the auth page frame on ${viewport.name} (${viewport.width}px)`, { tag: "@cross-engine" }, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("draws every page in one column of the same width, which no breakpoint widens past max-w-md", async ({ page }) => {
      const widths: Record<string, number> = {};
      for (const [name, view] of Object.entries(PAGES)) widths[name] = (await measure(page, view())).frameWidth;
      const expected = Math.min(viewport.width, COLUMN_MAX);
      expect(widths).toEqual(Object.fromEntries(Object.keys(PAGES).map((name) => [name, expected])));
    });

    test("keeps the top bar and the heading in the same place on every page", async ({ page }) => {
      const places = new Set<string>();
      for (const view of Object.values(PAGES)) {
        const measured = await measure(page, view());
        places.add(JSON.stringify({ bar: measured.barTop, heading: measured.headingTop, left: measured.frameLeft }));
      }
      expect([...places]).toHaveLength(1);
    });

    test(
      viewport.framed ? "frames the column like a phone: a border, rounded corners, centered" : "drops the frame, the column filling the screen",
      async ({ page }) => {
        const measured = await measure(page, PAGES.signin?.() ?? null);
        if (viewport.framed) {
          expect({ border: measured.border, rounded: parseFloat(measured.radius) > 0, centered: measured.frameLeft }).toEqual({
            border: "1px",
            rounded: true,
            centered: (viewport.width - COLUMN_MAX) / 2,
          });
        } else {
          expect({ border: measured.border, radius: measured.radius, left: measured.frameLeft, barTop: measured.barTop }).toEqual({
            border: "0px",
            radius: "0px",
            left: 0,
            barTop: 0,
          });
        }
      },
    );

    if (viewport.framed) {
      test("rounds the frame's corner at one and a half box steps, following the theme's --radius", async ({ page }) => {
        await measure(page, PAGES.signin?.() ?? null);
        const radii = await page.evaluate(() => {
          const frame = document.querySelector("[data-slot='auth-layout-frame']");
          if (frame === null) throw new Error("no frame");
          const read = () => parseFloat(getComputedStyle(frame).borderTopLeftRadius);
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
          const themed = read() / rem;
          document.documentElement.style.setProperty("--radius", "0rem");
          return { themed, squared: read() / rem };
        });
        expect(radii).toEqual({ themed: (0.625 + 0.375) * 1.5, squared: 0.375 * 1.5 });
      });
    }

    test("fits every table page's table inside the column, with nothing scrolling sideways", async ({ page }) => {
      const overflow: Record<string, { page: boolean; table: boolean }> = {};
      for (const [name, view] of Object.entries(TABLE_PAGES)) {
        await measure(page, view());
        overflow[name] = await page.evaluate(() => {
          const scroll = document.querySelector("[data-slot='table-scroll']");
          if (scroll === null) throw new Error("no table");
          const root = document.documentElement;
          return { page: root.scrollWidth > root.clientWidth, table: scroll.scrollWidth > scroll.clientWidth };
        });
      }
      expect(overflow).toEqual(Object.fromEntries(Object.keys(TABLE_PAGES).map((name) => [name, { page: false, table: false }])));
    });

    test("draws the brand at the left of the top bar and the link at its right", async ({ page }) => {
      await measure(page, PAGES.factors?.() ?? null);
      const bar = await page.locator("[data-slot='auth-top-bar']").boundingBox();
      const brand = await page.locator("[data-ref='auth-brand']").boundingBox();
      const link = await page.locator("[data-ref='auth-top-link']").boundingBox();
      if (bar === null || brand === null || link === null) throw new Error("the top bar did not render");
      expect({ brandLeft: brand.x < bar.x + bar.width / 2, linkRight: link.x > bar.x + bar.width / 2 }).toEqual({
        brandLeft: true,
        linkRight: true,
      });
    });
  });
}
