/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { render } from "../../../testing/render";
import type { ForgeIcon } from "../../../ui/core/types";
import type { AuthFactorKind } from "../../types";
import { createAuthPaths } from "../paths";
import { defineAccountRoutes } from "../routes";
import { attrOf, attrsOf, elementsOf, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, textOf, valuesOf } from "../web.fixture";
import { AccountHomeView } from "./account-home";
import type { AccountHomeViewProps } from "./types";

const paths = createAuthPaths(defineAccountRoutes("/account"));

const icon: ForgeIcon<"chevron-right"> = ({ name }) => <svg data-icon={name} />;

const EVERY_FACTOR: readonly AuthFactorKind[] = ["email-otp", "passkey", "totp-app", "recovery-code"];

const headingsOf = (html: string) => [...html.matchAll(/<(h[1-6])[^>]*>(.*?)<\/\1>/g)].map((match) => [match[1], match[2]]);

const rowsOf = (html: string) =>
  elementsOf(html, "a", 'data-ref="account-hub-row"').map((row) => ({
    label: row.replace(/<[^>]*>/g, ""),
    href: attrOf(row, 'data-ref="account-hub-row"', "href"),
    chevron: elementsOf(row, "svg", 'data-icon="chevron-right"').length === 1,
  }));

function home(props: Partial<AccountHomeViewProps> = {}) {
  return render(<AccountHomeView email='ada@example.com' paths={paths} offered={EVERY_FACTOR} icon={icon} {...props} />);
}

describe("AccountHomeView", () => {
  it("lists every account page as a full-width row with a chevron, in the hub's order, under one Account nav", async () => {
    const html = await home();
    expect({ navs: elementsOf(html, "nav", 'aria-label="Account"').length, rows: rowsOf(html) }).toEqual({
      navs: 1,
      rows: [
        { label: "Sign-in methods", href: "/account/factors", chevron: true },
        { label: "Passkeys", href: "/account/passkeys", chevron: true },
        { label: "Authenticator app", href: "/account/totp", chevron: true },
        { label: "Recovery codes", href: "/account/recovery-codes", chevron: true },
        { label: "Sessions", href: "/account/sessions", chevron: true },
        { label: "Recent activity", href: "/account/activity", chevron: true },
        { label: "Email", href: "/account/email-change", chevron: true },
      ],
    });
  });

  it("ends with an Administration row where it is given the console's path", async () => {
    expect(rowsOf(await home({ adminPath: "/admin" })).at(-1)).toEqual({ label: "Administration", href: "/admin", chevron: true });
  });

  it("splits the rows with a separator between each pair, none above the first", async () => {
    const items = (await home()).split("<li>").slice(1);
    expect(items.map((item) => valuesOf(item, "data-slot").filter((slot) => slot === "separator").length)).toEqual([0, 1, 1, 1, 1, 1, 1]);
  });

  it("makes each row a block at least 48px tall, its label at the left and the chevron at the right", async () => {
    expect(attrsOf(await home(), 'data-ref="account-hub-row"').class?.split(" ")).toEqual(
      expect.arrayContaining(["flex", "min-h-12", "items-center", "justify-between", "no-underline"]),
    );
  });

  it.each([
    { offered: ["email-otp"] as const, rows: ["Sign-in methods", "Sessions", "Recent activity", "Email"] },
    { offered: ["email-otp", "passkey"] as const, rows: ["Sign-in methods", "Passkeys", "Sessions", "Recent activity", "Email"] },
    {
      offered: ["email-otp", "totp-app", "recovery-code"] as const,
      rows: ["Sign-in methods", "Authenticator app", "Recovery codes", "Sessions", "Recent activity", "Email"],
    },
  ])("shows a factor's row only where the deployment offers it: $offered", async ({ offered, rows }) => {
    expect(rowsOf(await home({ offered })).map((row) => row.label)).toEqual(rows);
  });

  it("offers no Continue and no primary button on an ordinary visit", async () => {
    const html = await home();
    expect({ continue: elementsOf(html, "a", 'data-ref="auth-continue"'), buttons: html.match(/<button[\s>]|data-slot="button"/g) }).toEqual({
      continue: [],
      buttons: null,
    });
  });

  it("draws the way back to the app as a ghost link in the top bar, not in the page", async () => {
    const html = await home({ topBar: { link: { href: "https://notes.example.test", label: "Back to Notes", kind: "app" } } });
    const link = attrsOf(html, 'data-ref="auth-top-link"');
    expect({
      href: link.href,
      kind: link["data-kind"],
      ghost: link.class?.split(" ").includes("hover:bg-accent"),
      text: textOf(html, "a", 'data-ref="auth-top-link"'),
      links: elementsOf(html, "div", 'data-slot="auth-step-links"'),
    }).toEqual({
      href: "https://notes.example.test",
      kind: "app",
      ghost: true,
      text: '<span aria-hidden="true">‹</span> Back to Notes',
      links: [],
    });
  });

  it("escapes the signed-in address", async () => {
    expect(textOf(await home({ email: HOSTILE_TEXT }), "p", 'data-slot="auth-step-description"')).toBe(`Signed in as ${HOSTILE_TEXT_ESCAPED}`);
  });

  it("holds one heading, the page's h1", async () => {
    expect(headingsOf(await home())).toEqual([["h1", "Your account"]]);
  });

  it("takes the heading level from its place in the host page, renders no <main> below level 1, and composes the caller's class after its own", async () => {
    const html = await home({ level: 2, class: "max-w-lg" });
    expect({ headings: headingsOf(html), mains: html.match(/<main[\s>]/g), class: attrOf(html, 'data-slot="auth-step"', "class") }).toEqual({
      headings: [["h2", "Your account"]],
      mains: null,
      class: "flex flex-col gap-6 max-w-lg",
    });
  });
});
