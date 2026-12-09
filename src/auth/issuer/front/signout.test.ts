import { describe, expect, it } from "bun:test";

import { CSRF_FIELD_DEFAULT } from "../../../form/constants";
import { readAttribute } from "../../../testing/markup";
import type { AuthSessionStore } from "../../types";
import { authorizeUrl, createFakeIssuerStores, issuerBrowser, mountIssuer, NOTES, tokenIn } from "./front.fixture";
import type { IssuerMountOptions } from "./front.fixture";

const POST_LOGOUT = NOTES.postLogoutUris[0] ?? "";

function signoutUrl(fields: Record<string, string>): string {
  return `/signout?${new URLSearchParams(fields).toString()}`;
}

const toNotes = signoutUrl({ client_id: NOTES.id, post_logout_redirect_uri: POST_LOGOUT });

async function signedIn(stores = createFakeIssuerStores(), web: IssuerMountOptions<AuthSessionStore>["web"] = {}) {
  const mounted = mountIssuer({ stores, web });
  const browser = issuerBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  expect(mounted.sessions.rows.size).toBe(1);
  return { ...mounted, browser };
}

function formOf(html: string): [string, boolean] {
  return [(/action="([^"]*)"/.exec(html)?.[1] ?? "").replaceAll("&amp;", "&"), tokenIn(html) !== ""];
}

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
    expect([res.status, res.headers.get("location"), readAttribute(await res.text(), "data-ref", 'data-slot="card"')]).toEqual([
      400,
      null,
      "issuer-refused",
    ]);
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
