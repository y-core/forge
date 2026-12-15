/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";

import { createPageShell, shellCtx } from "../../app/shell";
import type { PageShell } from "../../app/types";
import { mergePendingHeaders } from "../../context/pending-headers";
import type { FC } from "../../render/jsx/types";
import { renderAuthDocument, renderAuthPage } from "./render";
import { resolveThemeHint } from "./theme";
import type { AuthViews } from "./types";
import { PasskeyListView } from "./views/passkey-list";
import type { AuthSiteDataProps, EmailChangeConfirmViewProps, TotpEnrollViewProps } from "./views/types";
import type { SigninViewProps } from "./views/types";
import type { VerifyViewProps } from "./views/types";
import { attrOf, createFakeAuthCredential, HOSTILE_TEXT, HOSTILE_TEXT_ESCAPED, tagOf } from "./web.fixture";

const icon: VerifyViewProps["icon"] = () => null;

const signinProps = (email: string): SigninViewProps => ({ submitPath: "/auth/signin", signupPath: "/auth/signup", csrfToken: "tok", email, icon });

const ForgeSignin: FC<SigninViewProps> = ({ email }) => <p data-view='forge'>{email}</p>;
const ForgeVerify: FC<VerifyViewProps> = ({ email }) => <p data-view='forge'>{email}</p>;

const appShell: PageShell = (_c, content) => (
  <html lang='en'>
    <body>{content}</body>
  </html>
);

function context(headers: Record<string, string> = {}, shell?: PageShell): RequestContext {
  const c = new RequestContext(new Request("http://localhost/auth/signin", { headers }));
  if (shell) shellCtx.set(c, shell);
  return c;
}

function signin(
  c: RequestContext,
  extra: { views?: AuthViews; status?: number; headers?: Record<string, string>; siteData?: AuthSiteDataProps } = {},
) {
  return renderAuthPage(c, { name: "signin", view: ForgeSignin, props: signinProps("Ada & Co <ada@example.com>"), ...extra });
}

describe("renderAuthPage", () => {
  it("follows the view with the site-data scope when the page carries one", async () => {
    const res = await signin(context({}, appShell), {
      siteData: { path: "/auth/signout/site-data", csrfToken: "tok", csrfHeader: "X-CSRF-Token" },
    });
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p><div hidden data-scope="auth-site-data" data-site-data-path="/auth/signout/site-data" data-site-data-token="tok" data-site-data-csrf-header="X-CSRF-Token"></div></body></html>',
    );
  });

  it("renders a full document for an ordinary navigation", async () => {
    const res = await signin(context({}, appShell));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p></body></html>',
    );
  });

  it("renders a fragment for an htmx request", async () => {
    const res = await signin(context({ "HX-Request": "true", "HX-Request-Type": "partial" }, appShell));
    expect(await res.text()).toBe('<p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p>');
  });

  it("renders a full document for a boosted navigation, which carries the htmx header but wants a page", async () => {
    const res = await signin(context({ "HX-Request": "true", "HX-Boosted": "true", "HX-Request-Type": "full" }, appShell));
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p></body></html>',
    );
  });

  it("renders a full document for a history restore, which carries the htmx header but no HX-Boosted", async () => {
    const res = await signin(context({ "HX-Request": "true", "HX-History-Restore-Request": "true", "HX-Request-Type": "full" }, appShell));
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p></body></html>',
    );
  });

  it("renders a full document for an htmx request that names no request type", async () => {
    const res = await signin(context({ "HX-Request": "true" }, appShell));
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p></body></html>',
    );
  });
});

describe("renderAuthPage caching", () => {
  it("marks every page no-store, as a document and as a fragment alike", async () => {
    expect((await signin(context({}, appShell))).headers.get("cache-control")).toBe("no-store");
    expect((await signin(context({ "HX-Request": "true", "HX-Request-Type": "partial" }, appShell))).headers.get("cache-control")).toBe("no-store");
    expect(
      (await renderAuthPage(context(), { name: "signin", view: ForgeSignin, props: signinProps("a@b.test") })).headers.get("cache-control"),
    ).toBe("no-store");
  });

  it("varies the fragment and the document on HX-Request and HX-Request-Type", async () => {
    const answers = await Promise.all(
      [context({ "HX-Request": "true", "HX-Request-Type": "partial" }, appShell), context({}, appShell)].map(async (c) => {
        const res = await signin(c);
        return { body: await res.text(), vary: mergePendingHeaders(c, res)?.get("vary") };
      }),
    );
    expect(answers).toEqual([
      { body: '<p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p>', vary: "HX-Request, HX-Request-Type" },
      {
        body: '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p></body></html>',
        vary: "HX-Request, HX-Request-Type",
      },
    ]);
  });

  it("keeps a caller's own cache-control, since the default is a default and not an override", async () => {
    const res = await signin(context({}, appShell), { headers: { "Cache-Control": "private, max-age=30" } });
    expect(res.headers.get("cache-control")).toBe("private, max-age=30");
  });

  it("leaves a caller's other headers alone while supplying the default", async () => {
    const res = await signin(context({}, appShell), { headers: { "x-forge": "1" } });
    expect(res.headers.get("x-forge")).toBe("1");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("renderAuthPage titles a page with the heading its view shows in each state", () => {
  const SECRET = { secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/Forge:ada@example.com?secret=JBSWY3DPEHPK3PXP" };
  const totp = (state: TotpEnrollViewProps["state"]) => () =>
    renderAuthPage(context(), { name: "accountTotp", props: { state, enrollPath: "/account/totp", csrfToken: "tok", mandatory: false, icon } });
  const confirm = (state: EmailChangeConfirmViewProps["state"]) => () =>
    renderAuthPage(context(), {
      name: "accountEmailChangeConfirm",
      props: { state, submitPath: "/email/confirm", signinPath: "/auth/signin", accountPath: "/account", csrfToken: "tok", icon },
    });
  const credential = (label: string | null) => () =>
    renderAuthPage(context(), {
      name: "accountPasskeyEdit",
      props: {
        credential: { ...createFakeAuthCredential(), label },
        renamePath: "/account/passkeys/c1/rename",
        cancelPath: "/account/passkeys",
        csrfToken: "tok",
        icon,
      },
    });
  const cases: readonly { label: string; page: () => Promise<Response>; title: string }[] = [
    { label: "an unstarted enrollment", page: totp({ status: "unstarted", mode: "enroll", beginPath: "/b" }), title: "Add an authenticator app" },
    {
      label: "an unstarted replacement",
      page: totp({ status: "unstarted", mode: "replace", beginPath: "/b" }),
      title: "Replace your authenticator app",
    },
    { label: "an enrollment showing its secret", page: totp({ status: "enrolling", ...SECRET }), title: "Set up your authenticator app" },
    { label: "a replacement showing its secret", page: totp({ status: "replacing", ...SECRET }), title: "Set up your new authenticator app" },
    { label: "a settled authenticator app", page: totp({ status: "enrolled", enrolledAt: 0 }), title: "Your authenticator app" },
    {
      label: "an email change awaiting approval",
      page: confirm({ status: "confirming", stage: "approve", address: "new@example.com", token: "t" }),
      title: "Approve the new email address",
    },
    {
      label: "an email change awaiting its move",
      page: confirm({ status: "confirming", stage: "move", address: "new@example.com", token: "t" }),
      title: "Confirm your new email address",
    },
    { label: "a forwarded email change", page: confirm({ status: "forwarded", sentTo: "new@example.com" }), title: "Check your new inbox" },
    { label: "a moved email address", page: confirm({ status: "moved", address: "new@example.com" }), title: "Email address changed" },
    { label: "a replaced email-change link", page: confirm({ status: "replaced" }), title: "Change your email address" },
    { label: "an unusable email-change link", page: confirm({ status: "unusable" }), title: "Change your email address" },
    { label: "a named passkey", page: credential(HOSTILE_TEXT), title: HOSTILE_TEXT_ESCAPED },
    { label: "an unnamed passkey", page: credential(null), title: "Unnamed passkey" },
  ];

  it.each(cases)("titles $label as its h1 reads", async ({ page, title: expected }) => {
    const body = await (await page()).text();
    const title = /<title>([^<]*)<\/title>/.exec(body)?.[1];
    const h1 = /<h1[^>]*>(.*?)<\/h1>/s.exec(body)?.[1]?.replace(/<[^>]*>/g, "");
    expect({ title, h1 }).toEqual({ title: expected, h1: expected });
  });
});

describe("renderAuthPage of an authenticator setup linking its otpauth URI", () => {
  const uri = "otpauth://totp/Forge:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Forge&algorithm=SHA1&digits=6&period=30";

  it("still answers no-store and noindex, the page now carrying the URI in an href", async () => {
    const res = await renderAuthPage(context(), {
      name: "accountTotp",
      props: {
        state: { status: "enrolling", secret: "JBSWY3DPEHPK3PXP", uri },
        enrollPath: "/account/totp",
        csrfToken: "tok",
        mandatory: false,
        icon,
      },
    });
    const body = await res.text();
    expect({
      cache: res.headers.get("cache-control"),
      robots: tagOf(body, 'name="robots"'),
      href: attrOf(body, 'data-ref="totp-open-app"', "href").replaceAll("&amp;", "&"),
    }).toEqual({ cache: "no-store", robots: '<meta name="robots" content="noindex">', href: uri });
  });
});

describe("renderAuthPage without a registered shell", () => {
  it("renders a complete document, titled for the page", async () => {
    const res = await renderAuthPage(context(), { name: "signin", view: ForgeSignin, props: signinProps("ada@example.com") });
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Sign in</title><meta name="robots" content="noindex"></head><body><p data-view="forge">ada@example.com</p></body></html>',
    );
  });

  it("links every stylesheet and loads every script the registered `createPageShell` was given", async () => {
    const shell = createPageShell({ stylesheet: ["/assets/app.css", "/assets/auth.css"], script: "/assets/auth.js", lang: "cy" });
    const res = await renderAuthPage(context({}, shell), {
      name: "accountPasskeys",
      view: ForgeSignin as never,
      props: signinProps("ada@example.com") as never,
    });
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="cy"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Your passkeys</title><meta name="robots" content="noindex">' +
        '<link rel="stylesheet" href="/assets/app.css"><link rel="stylesheet" href="/assets/auth.css">' +
        '<script type="module" src="/assets/auth.js"></script></head>' +
        '<body><p data-view="forge">ada@example.com</p></body></html>',
    );
  });

  it("lets the mount override the per-page title", async () => {
    const res = await renderAuthPage(context(), {
      name: "signin",
      view: ForgeSignin,
      props: signinProps("ada@example.com"),
      meta: { title: "Acme — sign in" },
    });
    expect(await res.text()).toBe(
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Acme — sign in</title><meta name="robots" content="noindex"></head><body><p data-view="forge">ada@example.com</p></body></html>',
    );
  });
});

describe("renderAuthPage shell slot", () => {
  it("hands the registered shell the request and a slot naming the auth page", async () => {
    const seen: { c: unknown; slot: unknown }[] = [];
    const capture: PageShell = (shellC, content, slot) => {
      seen.push({ c: shellC, slot });
      return <html lang='en'>{content}</html>;
    };
    const c = context({}, capture);
    await renderAuthPage(c, { name: "signin", view: ForgeSignin, props: signinProps("ada@example.com") });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.c).toBe(c);
    expect(seen[0]?.slot).toEqual({ mount: "auth", page: "signin", meta: { title: "Sign in", robots: "noindex" } });
  });

  it("names the page in the slot for a page whose title is not its own name", async () => {
    const seen: string[] = [];
    const capture: PageShell = (_c, content, slot) => {
      seen.push(`${slot.page}:${slot.meta.title}`);
      return <html lang='en'>{content}</html>;
    };
    await renderAuthPage(context({}, capture), { name: "adminUsers", view: ForgeSignin as never, props: signinProps("ada@example.com") as never });
    expect(seen).toEqual(["adminUsers:Users"]);
  });

  it("renders no shell around an htmx fragment, so a registered shell is never asked", async () => {
    let asked = 0;
    const capture: PageShell = (_c, content) => {
      asked += 1;
      return <html lang='en'>{content}</html>;
    };
    const res = await renderAuthPage(context({ "HX-Request": "true", "HX-Request-Type": "partial" }, capture), {
      name: "signin",
      view: ForgeSignin,
      props: signinProps("ada@example.com"),
    });
    expect(asked).toBe(0);
    expect(await res.text()).toBe('<p data-view="forge">ada@example.com</p>');
  });
});

describe("renderAuthDocument", () => {
  it("renders content that is no auth page name into the auth mount, noindex and no-store, under the title and status it is given", async () => {
    const seen: unknown[] = [];
    const capture: PageShell = (_c, content, slot) => {
      seen.push(slot);
      return <html lang='en'>{content}</html>;
    };
    const res = await renderAuthDocument(context({}, capture), <p>prompt</p>, { page: "approval", title: "Administrator approval", status: 422 });

    expect({ status: res.status, cache: res.headers.get("cache-control"), seen }).toEqual({
      status: 422,
      cache: "no-store",
      seen: [{ mount: "auth", page: "approval", meta: { title: "Administrator approval", robots: "noindex" } }],
    });
  });
});

describe("renderAuthPage view override", () => {
  const OwnSignin: FC<SigninViewProps> = ({ email }) => <section data-view='consumer'>{email}</section>;
  const views: AuthViews = { signin: OwnSignin };

  it("replaces only the markup, leaving status and headers identical to the default", async () => {
    const init = { status: 401, headers: { "x-auth-step": "signin" } };
    const fallback = await signin(context({}, appShell), init);
    const overridden = await signin(context({}, appShell), { ...init, views });

    expect(overridden.status).toBe(fallback.status);
    expect([...overridden.headers].sort()).toEqual([...fallback.headers].sort());
    expect(await overridden.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><section data-view="consumer">Ada &amp; Co &lt;ada@example.com&gt;</section></body></html>',
    );
    expect(await fallback.text()).toBe(
      '<!DOCTYPE html><html lang="en"><body><p data-view="forge">Ada &amp; Co &lt;ada@example.com&gt;</p></body></html>',
    );
  });

  it("hands the override exactly the props forge's own view would have received", async () => {
    const res = await signin(context({ "HX-Request": "true", "HX-Request-Type": "partial" }, appShell), { views });
    expect(await res.text()).toBe('<section data-view="consumer">Ada &amp; Co &lt;ada@example.com&gt;</section>');
  });

  it("leaves a page the consumer did not override on forge's markup", async () => {
    const res = await renderAuthPage(context({ "HX-Request": "true", "HX-Request-Type": "partial" }), {
      name: "verify",
      view: ForgeVerify,
      props: { factor: "email-otp", submitPath: "/auth/verify", signinPath: "/auth/signin", csrfToken: "tok", email: "ada@example.com", icon },
      views,
    });
    expect(await res.text()).toBe('<p data-view="forge">ada@example.com</p>');
  });
});

// An unused `@ts-expect-error` is itself an error under this tsconfig, so each one below is a live
// assertion that the compiler holds an override to the props of the view it replaces.
describe("AuthViews holds an override to its own page's props", () => {
  it("refuses a signin entry whose props are not a signin view's", () => {
    const OwnSignin: FC<{ readonly email: string }> = ({ email }) => <p>{email}</p>;
    // @ts-expect-error -- a `signin` entry is held to `SigninViewProps`, which `{ email: string }` is not
    const views: AuthViews = { signin: OwnSignin };
    expect(views.signin).toBe(OwnSignin);
  });

  it("admits a signin entry typed FC<SigninViewProps> that reads appName, and hands it the name", async () => {
    const OwnSignin: FC<SigninViewProps> = ({ appName }) => <p data-view='consumer'>{appName ?? "no app"}</p>;
    const views: AuthViews = { signin: OwnSignin };
    const res = await renderAuthPage(context({ "HX-Request": "true", "HX-Request-Type": "partial" }), {
      name: "signin",
      view: ForgeSignin,
      props: { ...signinProps("ada@example.com"), appName: "Notes" },
      views,
    });
    expect(await res.text()).toBe('<p data-view="consumer">Notes</p>');
  });

  it("refuses one page's own view under another page's name", () => {
    // @ts-expect-error -- `accountPasskeyEdit` is held to `PasskeyEditViewProps`, not the list view's
    const views: AuthViews = { accountPasskeyEdit: PasskeyListView };
    expect(views.accountPasskeyEdit).toBe(PasskeyListView);
  });
});

describe("renderAuthDocument and the app's theme", () => {
  const THEME_COOKIE = `__Host-theme=${btoa("dark")}; HttpOnly; Max-Age=31536000; Path=/; SameSite=Lax; Secure`;

  function themed(url: string, headers: Record<string, string> = {}): RequestContext {
    const c = new RequestContext(new Request(url, { headers }));
    shellCtx.set(c, createPageShell({ theme: resolveThemeHint }));
    return c;
  }

  it("paints the page in the hint the URL carries and remembers it in __Host-theme", async () => {
    const c = themed("http://localhost/auth/signin?theme=dark");
    const res = await renderAuthDocument(c, <p>hi</p>, { page: "signin", title: "Sign in" });
    expect({ body: await res.text(), set: mergePendingHeaders(c, res)?.getSetCookie() }).toEqual({
      body:
        '<!DOCTYPE html><html lang="en" data-theme-preference="dark" class="dark"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark">' +
        '<title>Sign in</title><meta name="robots" content="noindex"></head><body><p>hi</p></body></html>',
      set: [THEME_COOKIE],
    });
  });

  it("remembers the hint on an htmx fragment too, which renders no shell", async () => {
    const c = themed("http://localhost/auth/signin?theme=dark", { "HX-Request": "true", "HX-Request-Type": "partial" });
    const res = await renderAuthDocument(c, <p>hi</p>, { page: "signin", title: "Sign in" });
    expect(mergePendingHeaders(c, res)?.getSetCookie()).toEqual([THEME_COOKIE]);
  });

  it("sets no cookie on a page whose request carries no hint", async () => {
    const c = themed("http://localhost/auth/signin");
    const res = await renderAuthDocument(c, <p>hi</p>, { page: "signin", title: "Sign in" });
    expect(mergePendingHeaders(c, res)?.getSetCookie() ?? []).toEqual([]);
  });
});
