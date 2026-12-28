import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../../storage/db/client";
import { convertUuidToBytes, generateUuidv7 } from "../../../storage/db/uuid";
import { createTestContext, nullLogger } from "../../../testing/context";
import { findElement, readAttribute, readAttributeValues, readInnerMarkup } from "../../../testing/markup";
import { createSharedFactorRegistry } from "../../factors/registry";
import { createFactorStore } from "../../stores/factors";
import { countRoundTrips } from "../../stores/round-trips.fixture";
import { openAuthSqlite } from "../../stores/schema.fixture";
import type { AuthSqlite } from "../../stores/schema.fixture";
import { createAuthSessionStore } from "../../stores/sessions";
import type { AuthSessionStore } from "../../types";
import { authCtx } from "../../web/identity";
import { createFakeAuthWebOptions, createFakeFactorRegistry, createFakeFactorStore } from "../../web/web.fixture";
import { createAuthClientStore } from "../stores/clients";
import { createAuthCodeStore } from "../stores/codes";
import { createAuthClientGrantStore } from "../stores/grants";
import { createAuthorizeAction } from "./authorize";
import {
  fixedAda,
  authorizeUrl,
  CHALLENGE,
  createFakeIssuerStores,
  issuerBrowser,
  issuerDocument,
  mountIssuer,
  NOTES,
  recordingView,
} from "./front.fixture";
import type { IssuerMountOptions } from "./front.fixture";
import type { AuthIssuerDeniedViewProps, AuthIssuerRefusedViewProps } from "./types";

const CALLBACK = NOTES.redirectUris[0] ?? "";

const UNREGISTERED_REDIRECT_PAGE =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>This sign-in link can&#39;t be used</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/assets/app.css"></head><body>' +
  '<main id="issuer-refused" data-slot="auth-layout" class="flex min-h-dvh w-full justify-center bg-muted sm:items-start">' +
  '<div data-slot="auth-layout-frame" class="sm:min-h-auth-frame sm:rounded-auth-frame flex min-h-dvh w-full max-w-md flex-col bg-card sm:my-10 sm:border sm:border-border sm:shadow-sm">' +
  '<header data-slot="auth-top-bar" class="flex h-14 shrink-0 items-center justify-between gap-4 px-6"><span></span></header>' +
  '<div data-slot="auth-layout-column" class="flex flex-1 flex-col gap-8 px-6 pt-4 pb-10">' +
  '<section data-slot="auth-step" class="flex flex-col gap-6"><div class="flex flex-col gap-2">' +
  '<h1 class="text-xl font-semibold tracking-tight text-balance text-foreground">This sign-in link can&#39;t be used</h1>' +
  '<p data-slot="auth-step-description" class="text-sm text-pretty text-muted-foreground">' +
  "The app that sent you here asked to return to an address it has not registered.</p>" +
  "</div></section></div></div></main></body></html>";

function descriptionOf(html: string): string {
  return readInnerMarkup(findElement(html, "p", 'data-slot="auth-step-description"'));
}

async function signedIn(options: Pick<IssuerMountOptions<AuthSessionStore>, "stores" | "stepUpAt" | "views" | "publicOrigin" | "web"> = {}) {
  const mounted = mountIssuer(options);
  const browser = issuerBrowser(mounted.app);
  expect((await browser.signIn()).status).toBe(204);
  return { ...mounted, browser };
}

async function refusalOf(res: Response): Promise<[number, string | null, string]> {
  const html = await res.text();
  return [res.status, res.headers.get("location"), /<main id="(issuer-[a-z-]+)"/.exec(html)?.[1] ?? ""];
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
    ["an unsupported prompt", authorizeUrl({ prompt: "login" })],
    ["prompt=none beside another value", authorizeUrl({ prompt: "none create" })],
    ["an unsupported response_type", authorizeUrl({ response_type: "token" })],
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

  it("without a grant is offered the top bar's link back to the app's registered origin", async () => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores([NOTES], []) });
    const res = await browser.get(authorizeUrl());
    const html = await res.text();
    expect([
      res.status,
      readAttribute(html, "href", 'data-ref="auth-top-link"'),
      readInnerMarkup(findElement(html, "a", 'data-ref="auth-top-link"')),
    ]).toEqual([403, "https://notes.example.test", '<span aria-hidden="true">‹</span> Back to Notes']);
  });

  it("without a grant is linked to the client's first registered origin, never the one the request's redirect_uri named", async () => {
    const twoOrigins = { ...NOTES, redirectUris: ["https://a.example.test/cb", "https://b.example.test/cb"] };
    const { browser } = await signedIn({ stores: createFakeIssuerStores([twoOrigins], []) });
    const res = await browser.get(authorizeUrl({ redirect_uri: "https://b.example.test/cb" }));
    const html = await res.text();
    expect([res.status, readAttributeValues(html, "href"), readAttributeValues(html, "action")]).toEqual([
      403,
      ["/assets/app.css", "https://a.example.test", "/signout"],
      [],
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

describe("/authorize — the auth host's brand", () => {
  const BRAND = { name: "Acme ID" };
  const brandOf = (html: string) => readInnerMarkup(findElement(html, "span", 'data-ref="auth-brand"'));

  it("draws AuthWebOptions.brand in the top bar of a refusal", async () => {
    const { browser } = await signedIn({ web: { brand: BRAND } });
    const res = await browser.get("/authorize");
    expect([res.status, brandOf(await res.text())]).toEqual([400, '<span class="text-sm font-semibold text-foreground">Acme ID</span>']);
  });

  it("draws AuthWebOptions.brand in the top bar of the access-denied page", async () => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores([NOTES], []), web: { brand: BRAND } });
    const res = await browser.get(authorizeUrl());
    expect([res.status, brandOf(await res.text())]).toEqual([403, '<span class="text-sm font-semibold text-foreground">Acme ID</span>']);
  });
});

describe("/authorize — the iss on the code redirect", () => {
  async function issOf(publicOrigin?: IssuerMountOptions<AuthSessionStore>["publicOrigin"], requests = 1): Promise<(string | null)[]> {
    const { browser } = await signedIn(publicOrigin === undefined ? {} : { publicOrigin });
    const seen: (string | null)[] = [];
    for (let i = 0; i < requests; i++)
      seen.push(new URL((await browser.get(authorizeUrl())).headers.get("location") ?? "").searchParams.get("iss"));
    return seen;
  }

  it("is the configured publicOrigin, though the request reached the Worker at http://localhost", async () => {
    expect(await issOf("https://auth.example.test")).toEqual(["https://auth.example.test"]);
  });

  it("asks a publicOrigin function on every request", async () => {
    const answers = ["https://one.example.test", "https://two.example.test"];
    expect(await issOf(() => answers.shift() ?? "", 2)).toEqual(["https://one.example.test", "https://two.example.test"]);
  });

  it("is the request's own origin without publicOrigin", async () => {
    expect(await issOf()).toEqual(["http://localhost"]);
  });

  it("throws at registration on a publicOrigin with a trailing slash", () => {
    expect(() => mountIssuer({ publicOrigin: "https://auth.example.test/" })).toThrow(
      new Error(
        'registerAuthIssuer: `publicOrigin` must be the https origin browsers reach this Worker on, such as "https://example.com", with no path or trailing slash (got "https://auth.example.test/").',
      ),
    );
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

  it("carries the return-to of a forced step-up under the web options' return parameter", async () => {
    const { browser } = await signedIn({ web: { returnParam: "return" } });
    const res = await browser.get(authorizeUrl({ max_age: "0" }));
    const { pathname, searchParams } = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect([pathname, Object.fromEntries(searchParams)]).toEqual(["/auth/verify", { return: authorizeUrl() }]);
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

describe("/authorize — a client's access policy", () => {
  const OPEN: typeof NOTES = { ...NOTES, access: { policy: "open", defaultRole: "guest" } };
  const MEMBER = { userId: fixedAda.id, clientId: NOTES.id };

  function codeTarget(res: Response) {
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    return [res.status, `${location.origin}${location.pathname}`, location.searchParams.has("code")];
  }

  it("grants a visitor with no grant the open client's default role, once, and sends them on with a code", async () => {
    const stores = createFakeIssuerStores([OPEN], []);
    const { browser } = await signedIn({ stores });
    const before = Date.now();
    const res = await browser.get(authorizeUrl());
    const after = Date.now();
    const [call] = stores.grants.opened;
    const held = await stores.grants.find(MEMBER);
    expect({
      target: codeTarget(res),
      opened: stores.grants.opened.map(({ member }) => member),
      stampedNow: call !== undefined && call.at >= before && call.at <= after,
      held: held.ok && held.data?.role,
      codes: stores.codes.issued.size,
    }).toEqual({ target: [302, CALLBACK, true], opened: [MEMBER], stampedNow: true, held: "guest", codes: 1 });
  });

  it("reads the grant the first visit wrote on the next one, writing nothing more", async () => {
    const stores = createFakeIssuerStores([OPEN], []);
    const { browser } = await signedIn({ stores });
    const first = await browser.get(authorizeUrl());
    const second = await browser.get(authorizeUrl());
    expect([codeTarget(first), codeTarget(second), stores.grants.opened.length, stores.codes.issued.size]).toEqual([
      [302, CALLBACK, true],
      [302, CALLBACK, true],
      1,
      2,
    ]);
  });

  it("leaves a grant already held on an open client alone, its role kept rather than the default", async () => {
    const stores = createFakeIssuerStores([OPEN], [OPEN.id]);
    const { browser } = await signedIn({ stores });
    const res = await browser.get(authorizeUrl());
    const held = await stores.grants.find(MEMBER);
    expect([codeTarget(res), stores.grants.opened, held.ok && held.data?.role]).toEqual([[302, CALLBACK, true], [], "member"]);
  });

  it("denies a visitor with no grant on an invite client, writing no grant and issuing no code", async () => {
    const stores = createFakeIssuerStores([NOTES], []);
    const { browser } = await signedIn({ stores });
    expect([await refusalOf(await browser.get(authorizeUrl())), stores.grants.opened, stores.codes.issued.size]).toEqual([
      [403, null, "issuer-denied"],
      [],
      0,
    ]);
  });

  it("refuses a disabled open client before reading its policy, writing no grant", async () => {
    const stores = createFakeIssuerStores([{ ...OPEN, disabledAt: 5 }], []);
    const { browser } = await signedIn({ stores });
    expect([await refusalOf(await browser.get(authorizeUrl())), stores.grants.opened, stores.codes.issued.size]).toEqual([
      [400, null, "issuer-refused"],
      [],
      0,
    ]);
  });

  it.each([
    { name: "switched to invite", now: { ...NOTES, access: { policy: "invite" } } },
    { name: "disabled", now: { ...OPEN, disabledAt: 5 } },
  ] as const)(
    "denies a visitor whose open read went stale because the client was $name before the write, writing no grant and issuing no code",
    async ({ now }) => {
      const stores = createFakeIssuerStores([now], []);
      const stale = { ...stores, clients: { findById: async () => ({ ok: true as const, data: OPEN }) } };
      const { browser } = await signedIn({ stores: stale });
      const res = await browser.get(authorizeUrl());
      const held = await stores.grants.find(MEMBER);
      expect([await refusalOf(res), stores.grants.opened, held, stores.codes.issued.size]).toEqual([
        [403, null, "issuer-denied"],
        [{ member: MEMBER, at: expect.any(Number) }],
        { ok: true, data: null },
        0,
      ]);
    },
  );

  it.each([
    { name: "an invite", client: NOTES },
    { name: "an open", client: OPEN },
  ])("admits an invited visitor to $name client in the invited role, trying no default role", async ({ client }) => {
    const stores = createFakeIssuerStores([client], [], null, { [NOTES.id]: "editor" });
    const { browser } = await signedIn({ stores });
    const res = await browser.get(authorizeUrl());
    const held = await stores.grants.find(MEMBER);
    expect([codeTarget(res), stores.grants.opened, held.ok && held.data?.role]).toEqual([[302, CALLBACK, true], [], "editor"]);
  });

  it("answers 503 when an invitation cannot be read, falling back to no default role and issuing no code", async () => {
    const stores = createFakeIssuerStores([OPEN], [], "claim");
    const { browser } = await signedIn({ stores });
    const res = await browser.get(authorizeUrl());
    expect([res.status, res.headers.get("location"), stores.grants.opened, stores.codes.issued.size]).toEqual([503, null, [], 0]);
  });

  it("answers 503 when the grant cannot be written, redirecting nowhere and issuing no code", async () => {
    const stores = createFakeIssuerStores([OPEN], [], "open");
    const { browser } = await signedIn({ stores });
    const res = await browser.get(authorizeUrl());
    expect([res.status, res.headers.get("location"), stores.grants.opened.length, stores.codes.issued.size]).toEqual([503, null, 1, 0]);
  });

  it("writes the grant before demanding a step-up for max_age=0, issuing no code until it is done", async () => {
    const stores = createFakeIssuerStores([OPEN], []);
    const { browser } = await signedIn({ stores, stepUpAt: Date.now() - 1 });
    const res = await browser.get(authorizeUrl({ max_age: "0" }));
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    const held = await stores.grants.find(MEMBER);
    expect([res.status, location.pathname, stores.grants.opened.length, held.ok && held.data?.role, stores.codes.issued.size]).toEqual([
      302,
      "/auth/verify",
      1,
      "guest",
      0,
    ]);
  });
});

describe("/authorize — a store that cannot answer", () => {
  it.each(["clients", "grants", "codes"] as const)("answers 503 when the %s store is down, redirecting nowhere", async (failing) => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores(undefined, undefined, failing) });
    const res = await browser.get(authorizeUrl());
    expect([res.status, res.headers.get("location")]).toEqual([503, null]);
  });
});

describe("/authorize — an untrusted client while the grant store is down", () => {
  it.each([
    ["an unknown client", { client_id: "01920000-0000-7000-8000-0000000000ff" }],
    ["an unregistered address", { redirect_uri: "https://evil.example.test/cb" }],
  ])("refuses %s rather than answering 503", async (_name, overrides) => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores(undefined, undefined, "grants") });
    expect(await refusalOf(await browser.get(authorizeUrl(overrides)))).toEqual([400, null, "issuer-refused"]);
  });
});

describe("/authorize — mounted without createAuthIssuerGuards", () => {
  it.each([
    ["nobody is signed in", undefined],
    [
      "an identity was resolved but never admitted",
      {
        userId: fixedAda.id,
        email: fixedAda.email,
        isAdmin: false,
        sessionId: "01920000-0000-7000-8000-0000000000bb",
        stepUpAt: null,
        stepUpKind: null,
      },
    ],
  ])("throws naming the guards where %s, issuing no code", async (_name, identity) => {
    const stores = createFakeIssuerStores();
    const c = createTestContext(new Request(`https://auth.example.test${authorizeUrl()}`));
    if (identity !== undefined) authCtx.set(c, identity);
    const action = createAuthorizeAction({ auth: createFakeAuthWebOptions(), stores: () => stores }, "/auth/signout");
    await expect(Promise.resolve(action(c))).rejects.toThrow(
      "authorize: no identity on this request — mount `createAuthIssuerGuards`, whose guards establish it, ahead of the route.",
    );
    expect(stores.codes.issued.size).toBe(0);
  });
});

function callbackOf(res: Response) {
  const location = new URL(res.headers.get("location") ?? "", "http://localhost");
  return {
    status: res.status,
    cache: res.headers.get("cache-control"),
    at: `${location.origin}${location.pathname}`,
    params: Object.fromEntries(location.searchParams),
  };
}

const answered = (error: string) => ({ status: 302, cache: "no-store", at: CALLBACK, params: { error, state: "s-123", iss: "http://localhost" } });

const UNTRUSTED = [
  { name: "an unknown client", overrides: { client_id: "01920000-0000-7000-8000-0000000000ff" }, client: NOTES },
  { name: "a disabled client", overrides: {}, client: { ...NOTES, disabledAt: 5 } },
  { name: "an unregistered redirect_uri", overrides: { redirect_uri: "https://evil.example.test/auth/callback" }, client: NOTES },
] as const;

describe("/authorize — an app that asks for its denials", () => {
  it("gets access_denied on its callback with the state and iss, uncached, and no code", async () => {
    const stores = createFakeIssuerStores([NOTES], []);
    const { browser } = await signedIn({ stores });
    expect([callbackOf(await browser.get(authorizeUrl({ denial: "redirect" }))), stores.codes.issued.size]).toEqual([answered("access_denied"), 0]);
  });

  it("gets a code for a visitor holding a grant, as without asking", async () => {
    const { browser } = await signedIn();
    expect(Object.keys(callbackOf(await browser.get(authorizeUrl({ denial: "redirect" }))).params)).toEqual(["code", "state", "iss"]);
  });

  it.each(UNTRUSTED)("is sent nothing for $name", async ({ overrides, client }) => {
    const { browser } = await signedIn({ stores: createFakeIssuerStores([client], []) });
    expect(await refusalOf(await browser.get(authorizeUrl({ denial: "redirect", ...overrides })))).toEqual([400, null, "issuer-refused"]);
  });
});

describe("/authorize — prompt=none", () => {
  const url = authorizeUrl({ prompt: "none" });

  async function visit(target: string, options: Parameters<typeof mountIssuer>[0] = {}, signIn = true) {
    const stores = createFakeIssuerStores();
    const browser = issuerBrowser(mountIssuer({ stores, ...options }).app);
    if (signIn) expect((await browser.signIn()).status).toBe(204);
    return { res: await browser.get(target), stores };
  }

  it("issues a visitor who owes nothing a code", async () => {
    const { res, stores } = await visit(url);
    const { status, at, params } = callbackOf(res);
    expect([status, at, Object.keys(params), [...stores.codes.issued.keys()]]).toEqual([
      302,
      CALLBACK,
      ["code", "state", "iss"],
      [params["code"] ?? ""],
    ]);
  });

  it("answers login_required to a visitor not signed in", async () => {
    const { res, stores } = await visit(url, {}, false);
    expect([callbackOf(res), stores.codes.issued.size]).toEqual([answered("login_required"), 0]);
  });

  it.each([
    ["an enrollment", { factors: createFakeFactorRegistry(["totp-app"], ["totp-app"]) }, url],
    ["a step-up", { factors: createFakeFactorRegistry(["totp-app"], ["totp-app"], createFakeFactorStore(["totp-app"])) }, url],
    ["the step-up max_age asks", { stepUpAt: Date.now() - 600_000 }, authorizeUrl({ prompt: "none", max_age: "300" })],
  ])("answers interaction_required to a visitor owing %s, issuing no code", async (_owed, options, target) => {
    const { res, stores } = await visit(target, options);
    expect([callbackOf(res), stores.codes.issued.size]).toEqual([answered("interaction_required"), 0]);
  });

  it("answers access_denied to a visitor without a grant, whether or not the app asked for denials", async () => {
    const seen = [];
    for (const denial of [null, "redirect"]) {
      const { res } = await visit(authorizeUrl({ prompt: "none", denial }), { stores: createFakeIssuerStores([NOTES], []) });
      seen.push(callbackOf(res));
    }
    expect(seen).toEqual([answered("access_denied"), answered("access_denied")]);
  });

  it.each([
    ["signed out", {}, false],
    ["owing an enrollment", { factors: createFakeFactorRegistry(["totp-app"], ["totp-app"]) }, true],
    ["signed in", {}, true],
  ] as const)("sends a visitor %s nowhere for an untrusted client or redirect_uri", async (_who, options, signIn) => {
    const seen = [];
    for (const { overrides, client } of UNTRUSTED) {
      const { res } = await visit(
        authorizeUrl({ prompt: "none", ...overrides }),
        { ...options, stores: createFakeIssuerStores([client], []) },
        signIn,
      );
      seen.push(await refusalOf(res));
    }
    expect(seen).toEqual(UNTRUSTED.map(() => [400, null, "issuer-refused"]));
  });

  it.each([
    ["none with another value", authorizeUrl({ prompt: "none create" })],
    ["none listed second", authorizeUrl({ prompt: "login none" })],
    ["a repeated prompt", `${authorizeUrl({ prompt: "create" })}&prompt=none`],
  ])("refuses a signed-out visitor's %s as malformed, redirecting nowhere", async (_name, target) => {
    const { res } = await visit(target, {}, false);
    expect(await refusalOf(res)).toEqual([400, null, "issuer-refused"]);
  });

  it("answers 503 and redirects nowhere when the factor store cannot say what is owed", async () => {
    const { res, stores } = await visit(url, {
      factors: createFakeFactorRegistry(["totp-app"], ["totp-app"], createFakeFactorStore([], { down: true })),
    });
    expect([res.status, res.headers.get("location"), stores.codes.issued.size]).toEqual([503, null, 0]);
  });
});

describe("/authorize — options.views", () => {
  const OWN_PAGE = '<main data-view="own">own page</main>';

  function headOf(res: Response) {
    return { status: res.status, location: res.headers.get("location"), names: [...new Set(res.headers.keys())].sort() };
  }

  it.each([
    ["malformed", authorizeUrl({ state: null }), "This sign-in link can&#39;t be used"],
    ["unknown-client", authorizeUrl({ client_id: "01920000-0000-7000-8000-0000000000ff" }), "This app cannot sign you in here"],
    ["unregistered-redirect", authorizeUrl({ redirect_uri: "https://evil.example.test/auth/callback" }), "This sign-in link can&#39;t be used"],
  ] as const)(
    "serves views.refused for the %s refusal with exactly its props, under the default page's 400 and headers",
    async (refusal, url, title) => {
      const refused = recordingView<AuthIssuerRefusedViewProps>();
      const denied = recordingView<AuthIssuerDeniedViewProps>();
      const fallback = await (await signedIn()).browser.get(url);
      const res = await (await signedIn({ views: { refused: refused.View, denied: denied.View } })).browser.get(url);
      expect({ head: headOf(res), body: await res.text(), refused: refused.seen, denied: denied.seen }).toStrictEqual({
        head: { ...headOf(fallback), status: 400, location: null },
        body: issuerDocument(title, OWN_PAGE),
        refused: [{ refusal }],
        denied: [],
      });
    },
  );

  it("serves views.denied to a visitor holding no grant with exactly its props, under the default page's 403 and headers, issuing no code", async () => {
    const refused = recordingView<AuthIssuerRefusedViewProps>();
    const denied = recordingView<AuthIssuerDeniedViewProps>();
    const fallback = await (await signedIn({ stores: createFakeIssuerStores([NOTES], []) })).browser.get(authorizeUrl());
    const stores = createFakeIssuerStores([NOTES], []);
    const res = await (await signedIn({ stores, views: { refused: refused.View, denied: denied.View } })).browser.get(authorizeUrl());
    expect({
      head: headOf(res),
      body: await res.text(),
      refused: refused.seen,
      denied: denied.seen,
      codes: stores.codes.issued.size,
    }).toStrictEqual({
      head: { ...headOf(fallback), status: 403, location: null },
      body: issuerDocument("You do not have access to Notes", OWN_PAGE),
      refused: [],
      denied: [
        { clientName: "Notes", email: "ada@example.com", signoutPath: "/signout", returnTo: { name: "Notes", href: "https://notes.example.test" } },
      ],
      codes: 0,
    });
  });

  it("still sends a visitor holding a grant to the redirect_uri with a code, calling neither override", async () => {
    const refused = recordingView<AuthIssuerRefusedViewProps>();
    const denied = recordingView<AuthIssuerDeniedViewProps>();
    const stores = createFakeIssuerStores();
    const res = await (await signedIn({ stores, views: { refused: refused.View, denied: denied.View } })).browser.get(authorizeUrl());
    const location = new URL(res.headers.get("location") ?? "");
    expect([res.status, `${location.origin}${location.pathname}`, stores.codes.issued.size, refused.seen, denied.seen]).toEqual([
      302,
      CALLBACK,
      1,
      [],
      [],
    ]);
  });
});

describe("/authorize — its round trips to the database, against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite({ issuer: true });
  });

  afterAll(() => sqlite.dispose());

  beforeEach(() => sqlite.d1.reset());

  async function granted() {
    const [userId, clientId] = [generateUuidv7(), generateUuidv7()];
    await sqlite.signUp(userId);
    await sqlite.verify(userId);
    const counted = countRoundTrips(sqlite.d1.binding);
    const client = createD1Client(counted.binding, { logger: nullLogger });
    const [clients, grants, factors] = [createAuthClientStore(client), createAuthClientGrantStore(client), createFactorStore(client)];
    const stamp = { at: Date.now(), adminId: null };
    const written = [
      await clients.create(
        {
          id: clientId,
          slug: "notes",
          name: "Notes",
          redirectUris: NOTES.redirectUris,
          postLogoutUris: [],
          secretHash: new Uint8Array(32),
          access: { policy: "invite" },
        },
        stamp,
      ),
      await grants.put({ userId, clientId }, "member", stamp),
      await factors.enroll({ userId, kind: "totp-app", secret: new Uint8Array(40), confirmedAt: 1 }, 1),
    ];
    expect(written.map((result) => result.ok)).toEqual([true, true, true]);
    const { app } = mountIssuer({
      stores: { clients, grants, codes: createAuthCodeStore(client) },
      sessions: createAuthSessionStore(client),
      factors: createFakeFactorRegistry(["totp-app"], [], factors, createSharedFactorRegistry),
      userId,
      stepUpAt: Date.now(),
    });
    const browser = issuerBrowser(app);
    await browser.signIn();
    counted.take();
    return { userId, clientId, browser, take: counted.take };
  }

  it("answers a member holding a second factor in three: the session with the factors, the client beside the grant, the code", async () => {
    const { clientId, browser, take } = await granted();
    const answer = await browser.get(authorizeUrl({ client_id: clientId }));
    expect([new URL(answer.headers.get("location") ?? "").searchParams.has("code"), take()]).toEqual([true, [3, 4]]);
  });

  it("refuses an unregistered address to a member whose grant was read beside the client", async () => {
    const { clientId, browser } = await granted();
    const refused = await browser.get(authorizeUrl({ client_id: clientId, redirect_uri: "https://evil.example.test/cb" }));
    expect(await refusalOf(refused)).toEqual([400, null, "issuer-refused"]);
  });

  it("sends a member whose session owes the step-up to verify, from the kinds the session was read with", async () => {
    const { userId, clientId, browser } = await granted();
    await sqlite.d1.binding.prepare("UPDATE auth_sessions SET step_up_at = NULL WHERE user_id = ?").bind(convertUuidToBytes(userId)).run();
    const owing = await browser.get(authorizeUrl({ client_id: clientId }));
    expect(new URL(owing.headers.get("location") ?? "", "http://localhost").pathname).toBe("/auth/verify");
  });
});
