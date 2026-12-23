import { describe, expect, it } from "bun:test";

import { CSRF_FIELD_DEFAULT } from "../../../form/constants";
import { err } from "../../../result/result";
import { findElement, readAttribute, readInnerMarkup } from "../../../testing/markup";
import { AuthStoreError } from "../../errors";
import type { AuthSessionStore } from "../../types";
import { createFakeAuthSessionStore } from "../../web/web.fixture";
import {
  authorizeUrl,
  createFakeIssuerStores,
  fixedAda,
  issuerBrowser,
  issuerDocument,
  mountIssuer,
  NOTES,
  recordingView,
  tokenIn,
} from "./front.fixture";
import type { IssuerMountOptions } from "./front.fixture";
import type { AuthIssuerRefusedViewProps, AuthIssuerViews } from "./types";

const POST_LOGOUT = NOTES.postLogoutUris[0] ?? "";

function signoutUrl(fields: Record<string, string>): string {
  return `/signout?${new URLSearchParams(fields).toString()}`;
}

const toNotes = signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: POST_LOGOUT });

async function signedIn(stores = createFakeIssuerStores(), web: IssuerMountOptions<AuthSessionStore>["web"] = {}, views?: AuthIssuerViews) {
  const mounted = mountIssuer({ stores, web, ...(views === undefined ? {} : { views }) });
  const browser = issuerBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  expect(mounted.sessions.rows.size).toBe(1);
  return { ...mounted, browser };
}

function formActionOf(res: Response): string | undefined {
  return /form-action [^;]*/.exec(res.headers.get("content-security-policy") ?? "")?.[0];
}

function formOf(html: string): [string, boolean] {
  return [(/action="([^"]*)"/.exec(html)?.[1] ?? "").replaceAll("&amp;", "&"), tokenIn(html) !== ""];
}

describe("/signout — the auth host's brand", () => {
  const brandOf = async (res: Response) => readInnerMarkup(findElement(await res.text(), "span", 'data-ref="auth-brand"'));

  it("draws AuthWebOptions.brand in the top bar of the confirm page and of a refusal", async () => {
    const { browser } = await signedIn(createFakeIssuerStores(), { brand: { name: "Acme ID" } });
    const confirm = await browser.get(toNotes);
    const refused = await browser.get(signoutUrl({ client_id: NOTES.id }));
    expect([confirm.status, await brandOf(confirm), refused.status, await brandOf(refused)]).toEqual([
      200,
      '<span class="text-sm font-semibold text-foreground">Acme ID</span>',
      400,
      '<span class="text-sm font-semibold text-foreground">Acme ID</span>',
    ]);
  });
});

describe("/signout — the confirm page", () => {
  it("posts back to the sign-out path with a token, carrying the app's query", async () => {
    const { browser } = await signedIn();
    const res = await browser.get(toNotes);
    expect([res.status, formOf(await res.text())]).toEqual([200, [toNotes, true]]);
  });

  it("serves a visitor the auth host holds no session for, rather than sending them to sign in", async () => {
    const res = await issuerBrowser(mountIssuer().app).get("/signout");
    expect([res.status, formOf(await res.text())]).toEqual([200, ["/signout", true]]);
  });

  it.each([
    ["an unregistered post-logout URI", signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: `${POST_LOGOUT}x` })],
    ["a post-logout URI with no client", signoutUrl({ post_logout_redirect_uri: POST_LOGOUT })],
    ["a client with no post-logout URI", signoutUrl({ client_id: NOTES.id })],
    ["an unknown client", signoutUrl({ client_id: "01920000-0000-7000-8000-0000000000ff", post_logout_redirect_uri: POST_LOGOUT })],
    ["a repeated parameter", `${toNotes}&client_id=${NOTES.id}`],
  ])("refuses %s on its own page, redirecting nowhere", async (_name, url) => {
    const { browser } = await signedIn();
    const res = await browser.get(url);
    expect([res.status, res.headers.get("location"), readAttribute(await res.text(), "id", 'data-slot="auth-layout"')]).toEqual([
      400,
      null,
      "issuer-refused",
    ]);
  });
});

describe("/signout — a client an administrator switched off", () => {
  const disabled = () => createFakeIssuerStores([{ ...NOTES, disabledAt: 5 }]);
  const answerOf = async (res: Response) => [
    res.status,
    res.headers.get("location"),
    readAttribute(await res.text(), "id", 'data-slot="auth-layout"'),
  ];

  it("refuses the confirm page and the submission on the refusal page, redirecting nowhere and keeping the session", async () => {
    const { browser, sessions } = await signedIn(disabled());
    const shown = await answerOf(await browser.get(toNotes));
    const submitted = await answerOf(await browser.post(toNotes, { [CSRF_FIELD_DEFAULT]: await browser.token() }));
    expect({ shown, submitted, sessions: sessions.rows.size }).toEqual({
      shown: [400, null, "issuer-refused"],
      submitted: [400, null, "issuer-refused"],
      sessions: 1,
    });
  });
});

describe("/signout — the submission", () => {
  it("deletes the parent session and lands on the exact registered post-logout URI", async () => {
    const { browser, sessions } = await signedIn();
    const res = await browser.submit(toNotes);
    expect([res.status, res.headers.get("location"), sessions.rows.size]).toEqual([303, POST_LOGOUT, 0]);
  });

  it("lands on the auth host's sign-in page when no app named a post-logout URI", async () => {
    const { browser, sessions } = await signedIn();
    const res = await browser.submit("/signout");
    expect([res.status, res.headers.get("location"), sessions.rows.size]).toEqual([303, "/auth/signin", 0]);
  });

  it("expires __Host-auth-return, so the next account on this browser is linked back to no app", async () => {
    const { browser } = await signedIn();
    const res = await browser.submit(toNotes);
    expect(res.headers.getSetCookie().filter((header) => header.startsWith("__Host-auth-return="))).toEqual([
      "__Host-auth-return=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure",
    ]);
  });

  it("leaves the visitor signed out, so the next /authorize sends them to sign in", async () => {
    const { browser } = await signedIn();
    await browser.submit("/signout");
    const res = await browser.get(authorizeUrl());
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe("/auth/signin");
  });

  it("refuses a post-logout URI swapped in after the page was served, keeping the session", async () => {
    const { browser, sessions } = await signedIn();
    const swapped = signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: "https://evil.example.test/" });
    const res = await browser.post(swapped, { [CSRF_FIELD_DEFAULT]: await browser.token() });
    expect([res.status, res.headers.get("location"), sessions.rows.size]).toEqual([400, null, 1]);
  });

  it("refuses a submission carrying no token, keeping the session", async () => {
    const { browser, sessions } = await signedIn();
    const res = await browser.post("/signout", {});
    expect([res.status, sessions.rows.size]).toEqual([403, 1]);
  });

  it("refuses a cross-origin submission, keeping the session", async () => {
    const { browser, sessions } = await signedIn();
    const res = await browser.post("/signout", { [CSRF_FIELD_DEFAULT]: await browser.token() }, "https://evil.example.test");
    expect([res.status, sessions.rows.size]).toEqual([403, 1]);
  });

  it("answers 503 and keeps the session when the client store is down", async () => {
    const { browser, sessions } = await signedIn(createFakeIssuerStores(undefined, undefined, "clients"));
    const res = await browser.post(toNotes, { [CSRF_FIELD_DEFAULT]: await browser.token() });
    expect([res.status, res.headers.get("location"), sessions.rows.size]).toEqual([503, null, 1]);
  });

  it("answers 503 rather than redirecting as signed out when the session row cannot be deleted", async () => {
    const held = createFakeAuthSessionStore([fixedAda]);
    const sessions = { ...held, remove: async () => err(new AuthStoreError("unavailable", "sessions.remove")) };
    const browser = issuerBrowser(mountIssuer({ sessions }).app);
    await browser.signIn();
    const res = await browser.submit(toNotes);
    expect([res.status, res.headers.get("location"), held.rows.size]).toEqual([503, null, 1]);
  });

  it("keeps options.auth.signOut: with keepVisitorData the session cookie is rotated, not cleared", async () => {
    const sessionCookie = (res: Response) => res.headers.getSetCookie().find((value) => value.startsWith("__Host-session=")) ?? "";
    const cleared = sessionCookie(await (await signedIn()).browser.submit("/signout"));
    const kept = sessionCookie(await (await signedIn(createFakeIssuerStores(), { signOut: { keepVisitorData: true } })).browser.submit("/signout"));
    const [keptPair = "", ...keptAttributes] = kept.split("; ");
    expect({ cleared, keptValue: keptPair !== "__Host-session=", keptAttributes }).toEqual({
      cleared: "__Host-session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure",
      keptValue: true,
      keptAttributes: ["HttpOnly", "Max-Age=15552000", "Path=/", "SameSite=Lax", "Secure"],
    });
  });

  it("sends no Clear-Site-Data, though options.auth.signoutClearsSiteData is set", async () => {
    const { browser } = await signedIn(createFakeIssuerStores(), { signoutClearsSiteData: true });
    const res = await browser.submit("/signout");
    expect([res.status, res.headers.get("clear-site-data")]).toEqual([303, null]);
  });
});

describe("/signout — options.views.refused", () => {
  const OWN_PAGE = '<main data-view="own">own page</main>';
  const unregistered = signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: `${POST_LOGOUT}x` });
  const unknown = signoutUrl({ client_id: "01920000-0000-7000-8000-0000000000ff", post_logout_redirect_uri: POST_LOGOUT });

  function headOf(res: Response) {
    return { status: res.status, location: res.headers.get("location"), names: [...new Set(res.headers.keys())].sort() };
  }

  it.each([
    ["unregistered-post-logout", unregistered, "This sign-out link can&#39;t be used"],
    ["unknown-client", unknown, "This app cannot sign you in here"],
  ] as const)(
    "serves the override for a %s refusal of the confirm page, under the default's 400 and headers, keeping the session",
    async (refusal, url, title) => {
      const refused = recordingView<AuthIssuerRefusedViewProps>();
      const fallback = await (await signedIn()).browser.get(url);
      const { browser, sessions } = await signedIn(createFakeIssuerStores(), {}, { refused: refused.View });
      const res = await browser.get(url);
      expect({ head: headOf(res), body: await res.text(), seen: refused.seen, sessions: sessions.rows.size }).toStrictEqual({
        head: { ...headOf(fallback), status: 400, location: null },
        body: issuerDocument(title, OWN_PAGE),
        seen: [{ refusal }],
        sessions: 1,
      });
    },
  );

  it("serves the override for a refused submission carrying a valid token, under the default's 400 and headers, keeping the session", async () => {
    const refused = recordingView<AuthIssuerRefusedViewProps>();
    const fallback = await signedIn();
    const fallbackRes = await fallback.browser.post(unregistered, { [CSRF_FIELD_DEFAULT]: await fallback.browser.token() });
    const { browser, sessions } = await signedIn(createFakeIssuerStores(), {}, { refused: refused.View });
    const token = await browser.token();
    const res = await browser.post(unregistered, { [CSRF_FIELD_DEFAULT]: token });
    expect({ head: headOf(res), body: await res.text(), seen: refused.seen, sessions: sessions.rows.size }).toStrictEqual({
      head: { ...headOf(fallbackRes), status: 400, location: null },
      body: issuerDocument("This sign-out link can&#39;t be used", OWN_PAGE),
      seen: [{ refusal: "unregistered-post-logout" }],
      sessions: 1,
    });
  });

  it("leaves an accepted confirm page and submission alone, calling the override for neither", async () => {
    const refused = recordingView<AuthIssuerRefusedViewProps>();
    const { browser, sessions } = await signedIn(createFakeIssuerStores(), {}, { refused: refused.View });
    const page = await browser.get(toNotes);
    const pageForm = formOf(await page.text());
    const res = await browser.submit(toNotes);
    expect([page.status, pageForm, res.status, res.headers.get("location"), sessions.rows.size, refused.seen]).toEqual([
      200,
      [toNotes, true],
      303,
      POST_LOGOUT,
      0,
      [],
    ]);
  });
});

describe("/signout — the post-logout origin in form-action", () => {
  it("lists the registered post-logout URI's origin on the confirm page that will redirect there", async () => {
    const { browser } = await signedIn();
    const res = await browser.get(toNotes);
    expect([res.status, formActionOf(res)]).toEqual([200, "form-action 'self' https://notes.example.test"]);
  });

  it("keeps form-action at 'self' alone on a confirm page with no client or post-logout URI", async () => {
    const { browser } = await signedIn();
    const res = await browser.get("/signout");
    expect([res.status, formActionOf(res)]).toEqual([200, "form-action 'self'"]);
  });

  it.each([
    ["an unregistered post-logout URI", signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: "https://evil.example.test/" })],
    ["a post-logout URI with no client", signoutUrl({ post_logout_redirect_uri: POST_LOGOUT })],
    ["an unknown client", signoutUrl({ client_id: "01920000-0000-7000-8000-0000000000ff", post_logout_redirect_uri: POST_LOGOUT })],
    ["a repeated parameter", `${toNotes}&client_id=${NOTES.id}`],
  ])("keeps form-action at 'self' alone when the confirm page refuses %s", async (_name, url) => {
    const { browser } = await signedIn();
    const res = await browser.get(url);
    expect([res.status, formActionOf(res)]).toEqual([400, "form-action 'self'"]);
  });

  it.each(["https://my_app.example.com", "https://example.com."])("lists the origin of a post-logout URI stored on %s", async (origin) => {
    const to = `${origin}/bye`;
    const { browser } = await signedIn(createFakeIssuerStores([{ ...NOTES, postLogoutUris: [to] }]));
    const res = await browser.get(signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: to }));
    expect([res.status, formActionOf(res)]).toEqual([200, `form-action 'self' ${origin}`]);
  });

  it("refuses a post-logout URI stored before its host was refused, adding no CSP directive", async () => {
    const to = "https://a;b.example/bye";
    const { browser } = await signedIn(createFakeIssuerStores([{ ...NOTES, postLogoutUris: [to] }]));
    const [res, plain] = [
      await browser.get(signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: to })),
      await browser.get(signoutUrl({ client_id: NOTES.id })),
    ];
    const directives = (answer: Response) =>
      (answer.headers.get("content-security-policy") ?? "").split(";").map((part) => part.trim().split(" ")[0]);
    expect([res.status, directives(res)]).toEqual([400, directives(plain)]);
  });

  it("leaves the submission's form-action at 'self' alone, its 303 to the post-logout URI unchanged", async () => {
    const { browser } = await signedIn();
    const res = await browser.submit(toNotes);
    expect([res.status, res.headers.get("location"), formActionOf(res)]).toEqual([303, POST_LOGOUT, "form-action 'self'"]);
  });
});
