import { describe, expect, it } from "bun:test";

import { findElement, readAttribute, readInnerMarkup } from "../../../testing/markup";
import type { AuthSessionStore } from "../../types";
import { fixedAda, authorizeUrl, CHALLENGE, createFakeIssuerStores, issuerBrowser, mountIssuer, NOTES } from "./front.fixture";
import type { IssuerMountOptions } from "./front.fixture";

const CALLBACK = NOTES.redirectUris[0] ?? "";

const UNREGISTERED_REDIRECT_PAGE =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>This sign-in link is not valid</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/assets/app.css"></head><body>' +
  '<div data-slot="card" class="flex flex-col rounded-box border-field border-border bg-card text-card-foreground shadow-sm mx-auto w-full max-w-md" data-ref="issuer-refused">' +
  '<div data-slot="card-header" class="grid auto-rows-min grid-cols-[1fr_auto] items-start gap-1.5 border-b border-border px-6 py-5">' +
  '<div data-slot="card-title" class="col-start-1 leading-none font-semibold text-card-foreground"><h1 class="text-xl">This sign-in link is not valid</h1></div>' +
  '<div data-slot="card-description" class="col-start-1 text-sm text-muted-foreground">' +
  "The app that sent you here asked to return to an address it has not registered.</div>" +
  "</div></div></body></html>";

function descriptionOf(html: string): string {
  return readInnerMarkup(findElement(html, "div", 'data-slot="card-description"'));
}

async function signedIn(options: Pick<IssuerMountOptions<AuthSessionStore>, "stores" | "stepUpAt"> = {}) {
  const mounted = mountIssuer(options);
  const browser = issuerBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  return { ...mounted, browser };
}

async function refusalOf(res: Response): Promise<[number, string | null, string]> {
  const html = await res.text();
  return [res.status, res.headers.get("location"), /data-ref="(issuer-[a-z-]+)"/.exec(html)?.[1] ?? ""];
}

describe("/authorize — a visitor not signed in", () => {
  it("is sent to sign-in carrying the whole /authorize request as its return-to", async () => {
    const res = await issuerBrowser(mountIssuer().app).get(authorizeUrl());
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect([location.pathname, location.searchParams.get("next")]).toEqual(["/auth/signin", authorizeUrl()]);
  });
});

describe("/authorize — refusals before the redirect_uri is trusted render here and redirect nowhere", () => {
  it.each([
    ["a missing code_challenge", authorizeUrl({ code_challenge: null })],
    ["the plain challenge method", authorizeUrl({ code_challenge_method: "plain" })],
    ["a missing state", authorizeUrl({ state: null })],
    ["a max_age that is not whole seconds", authorizeUrl({ max_age: "1.5" })],
    ["a repeated parameter", `${authorizeUrl()}&state=other`],
  ])("refuses %s as malformed", async (_name, url) => {
    const { browser } = await signedIn();
    expect(await refusalOf(await browser.get(url))).toEqual([400, null, "issuer-refused"]);
  });

  it("refuses an unknown client", async () => {
    const { browser } = await signedIn();
    expect(await refusalOf(await browser.get(authorizeUrl({ client_id: "01920000-0000-7000-8000-0000000000ff" })))).toEqual([
      400,
      null,
      "issuer-refused",
    ]);
  });

  it("refuses a disabled client as it refuses an unknown one", async () => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores([{ ...NOTES, disabledAt: 5 }]) });
    const res = await browser.get(authorizeUrl());
    const html = await res.clone().text();
    expect([await refusalOf(res), descriptionOf(html)]).toEqual([
      [400, null, "issuer-refused"],
      "The app that sent you here is not registered with this sign-in service.",
    ]);
  });

  it.each([
    ["a path under the registered one", `${CALLBACK}/x`],
    ["the registered one with a query", `${CALLBACK}?next=/`],
    ["another host", "https://evil.example.test/auth/callback"],
    ["plain http", CALLBACK.replace("https:", "http:")],
  ])("refuses %s without redirecting to it or echoing it", async (_name, redirectUri) => {
    const { browser } = await signedIn();
    const res = await browser.get(authorizeUrl({ redirect_uri: redirectUri }));
    expect([res.status, res.headers.get("location"), await res.text()]).toEqual([400, null, UNREGISTERED_REDIRECT_PAGE]);
  });
});

describe("/authorize — a signed-in visitor", () => {
  it("without a grant sees the access-denied page naming the app and the account, and is sent nowhere", async () => {
    const stores = createFakeIssuerStores([NOTES], []);
    const { browser } = await signedIn({ stores });
    const res = await browser.get(authorizeUrl());
    const html = await res.clone().text();
    expect([
      await refusalOf(res),
      readInnerMarkup(findElement(html, "h1")),
      descriptionOf(html),
      readAttribute(html, "href", 'data-ref="issuer-switch-account"'),
      stores.codes.issued.size,
    ]).toEqual([
      [403, null, "issuer-denied"],
      "You do not have access to Notes",
      "You are signed in as ada@example.com. Ask an administrator of Notes for access, or sign in with another account.",
      "/signout",
      0,
    ]);
  });

  it("with a grant is sent to the exact redirect_uri with a code, the state and the auth host as iss", async () => {
    const stores = createFakeIssuerStores();
    const { browser } = await signedIn({ stores });
    const res = await browser.get(authorizeUrl());
    expect([res.status, res.headers.get("cache-control")]).toEqual([302, "no-store"]);
    const location = new URL(res.headers.get("location") ?? "");
    const code = location.searchParams.get("code") ?? "";
    expect([`${location.origin}${location.pathname}`, location.searchParams.get("state"), location.searchParams.get("iss")]).toEqual([
      CALLBACK,
      "s-123",
      "http://localhost",
    ]);
    expect([code.length, code.replaceAll(/[A-Za-z0-9_-]/g, "")]).toEqual([43, ""]);
  });

  it("binds the code to the client, the redirect_uri, the challenge and the parent session", async () => {
    const stores = createFakeIssuerStores();
    const { browser, sessions } = await signedIn({ stores });
    const location = new URL((await browser.get(authorizeUrl())).headers.get("location") ?? "");
    const parent = [...sessions.rows.values()][0];
    expect(stores.codes.issued.get(location.searchParams.get("code") ?? "")).toEqual({
      clientId: NOTES.id,
      userId: fixedAda.id,
      sessionId: parent?.id ?? "",
      redirectUri: CALLBACK,
      codeChallenge: CHALLENGE,
    });
  });

  it("mints a fresh code on every request", async () => {
    const stores = createFakeIssuerStores();
    const { browser } = await signedIn({ stores });
    await browser.get(authorizeUrl());
    await browser.get(authorizeUrl());
    expect(stores.codes.issued.size).toBe(2);
  });

  it("ignores a nonce, since no ID token carries one", async () => {
    const { browser } = await signedIn();
    expect((await browser.get(authorizeUrl({ nonce: "n-1" }))).status).toBe(302);
  });
});

describe("/authorize — max_age", () => {
  it("max_age=0 forces a step-up even on a session stepped up a moment ago, returning to /authorize without it", async () => {
    const stores = createFakeIssuerStores();
    const { browser } = await signedIn({ stores, stepUpAt: Date.now() - 1 });
    const res = await browser.get(authorizeUrl({ max_age: "0" }));
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect([location.pathname, location.searchParams.get("next"), stores.codes.issued.size]).toEqual(["/auth/verify", authorizeUrl(), 0]);
  });

  it("forces a step-up on a session that never stepped up", async () => {
    const { browser } = await signedIn();
    const res = await browser.get(authorizeUrl({ max_age: "3600" }));
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe("/auth/verify");
  });

  it("admits a step-up inside the window and issues the code", async () => {
    const { browser } = await signedIn({ stepUpAt: Date.now() - 1_000 });
    const res = await browser.get(authorizeUrl({ max_age: "300" }));
    expect(new URL(res.headers.get("location") ?? "").searchParams.has("code")).toBe(true);
  });

  it("forces a step-up older than the window", async () => {
    const { browser } = await signedIn({ stepUpAt: Date.now() - 600_000 });
    const res = await browser.get(authorizeUrl({ max_age: "300" }));
    expect(new URL(res.headers.get("location") ?? "", "http://localhost").pathname).toBe("/auth/verify");
  });

  it("checks the grant before demanding a step-up, so a visitor without one is not sent to verify first", async () => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores([NOTES], []) });
    expect((await browser.get(authorizeUrl({ max_age: "0" }))).status).toBe(403);
  });
});

describe("/authorize — a store that cannot answer", () => {
  it.each(["clients", "grants", "codes"] as const)("answers 503 when the %s store is down, redirecting nowhere", async (failing) => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores(undefined, undefined, failing) });
    const res = await browser.get(authorizeUrl());
    expect([res.status, res.headers.get("location")]).toEqual([503, null]);
  });
});
