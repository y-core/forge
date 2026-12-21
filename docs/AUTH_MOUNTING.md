---
title: Auth Mounting
description: "What a consumer mounts to get forge's identity capability: the route groups and their guards, the middleware order, the seams forge does not ship, the bill, key rotation and central mode."
audience: consumer
---

# Auth mounting

> Owns what a consumer does to stand forge's identity capability up: the route builders and the order they go up in, the guard table every group is
> cut from, the seams forge deliberately ships no implementation for, what a store of your own shall keep, what mounting costs, how to place a
> single auth view inside a page you own, the standing obligation to rotate the key ring, the Turnstile challenge on the auth forms, and the two
> mounts of central mode.
>
> Owns the mount, not the flows. What each flow does once mounted is [`AUTH_FLOWS.md`][af], which also owns the limits this release carries.
>
> Reader: a developer who stands forge's auth up in an app and decides what to mount, what to supply and what it costs.
>
> Defers to: [`NAMESPACES.md`][n-5h] §5h for the `auth` / `auth/web` / `auth/client` split and the one-way edge;
> [`src/auth/README.md`][auth-readme] for how each of these is called, task by task; [`FORGE_ERRORS.md`][fe-5e] §5e for why resolution throws and
> operations return a `Result`; [`UI_CLIENT_RUNTIME.md`][ucr-3c] §3c for `resume()` and scope registration; and
> [`INPUT_VALIDATION.md`][iv-4a] §4a for Turnstile verification itself.

---

## 0. Quick Reference

- §1 The mount, in order: the builders, the one order that works, and the test that holds the mount itself
- §2 The route groups and their guards: where the group table lives, and why each group is guarded as it is
- §3 What forge does not ship: the mailer, the deferral, the origin of the unlock and confirm links, and the bindings
- §3a What a store of your own shall do: what each store method decides in one statement or batch, and the rules every method keeps
- §4 Why guards are wired separately from routes: one table, two readers, and why each stack mounts on route patterns, not on routes
- §5 What mounting costs you: the bindings, the fixtures they break, the session lifetimes against AAL1 and AAL2, the reads each request makes,
  the navbar items, and the pre-release caveat
- §6 Embedding an auth view in your own page: why the failure is a `Response`, the `guarded` claim, the shared CSRF policy, and the heading
- §7 Rotating the key ring: the per-key seal bound, what crossing it costs, the cadence, the cost of an early drop, and a suite change
- §8 Turnstile on the auth forms: which forms it covers, why it is a required `AuthWebOptions` field, who names the actions, what a refusal answers,
  and why the forms submit over htmx
- §9 Central mode: one auth host for every app: when to choose it over embedded mode, and the fixture that holds the working mount
- §9a Mounting the auth host: the two schemas, the issuer and admin groups, and the back channel's entrypoint with no `fetch`
- §9b Mounting a central-mode app: the relying schema, the `AUTH` binding, the client secret, the `createAuthRelying` kit, its nav's account
  link and the deletion cron
- §9c Registering an app with the auth host: `forge auth client add`, and why the redirect URI is exact
- §9d Running both Workers locally and in tests: `with` under `forge cf dev` and under `serveWorker`
- §9e Declaring the rate-limit binding every group spends: what the chain throws on at startup

---

## 1. The mount, in order

Every builder is optional: omit a capability by not calling its builder. `defineAuthRoutes` carries sign-in, sign-up, verification and the
enrollment a sign-in owes; `defineAccountRoutes` carries the signed-in self-service pages, adding a passkey among them; `defineAdminRoutes` carries
user management and the elevation bootstrap. `createAuthPaths` turns a built map into href builders, so no path literal is written twice — every
loader, action and view reads its targets off that map.

**The mount is [`src/auth/web/mount.test.ts`](../src/auth/web/mount.test.ts), and this page holds no copy of it.** It is the whole mount with every
name defined, and it is a test: it compiles against the real signatures and drives signup → code → enrollment → step-up → a guarded page, once per
step-up factor. Copy the wiring from there; [`src/auth/README.md`][auth-readme-mount], “Mounting the auth pages”, shows the common case. This
section rules on the order it follows.

**Order is load-bearing, and one order works: the session, then the `csrf` policy, then `globals`, then the guard groups, then the routes.**
`applyMiddlewareChain` takes the first four, the guard groups as the contribution `createAuthGuards` returns, and produces the chain order
[`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e states. `registerAuth`, `registerAccount` and `registerAdmin` mount the routes after it.

**CSRF is the chain's `csrf` policy, the app's single policy**, never a contribution's. The guard policy table sets where it arms, the order it
verifies in and how it refuses ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

**The `csrf` policy shall cover the whole mount, or the chain throws at registration.** Every auth page mints a token, so every group
`createAuthGuards` returns, and `approval.contribution`, carries a sample URL for every form it serves as `csrfCovers`; a group spread into an app's
own contribution keeps them. `applyMiddlewareChain` refuses a chain with no `csrf` policy, `paths` that miss one of them, or an `exclude` entry that
matches one. The error names the route, the contribution or guard group that lists it, and the `paths` or the entry. So keep `exclude` beside
the mount: `["/public/*"]` registers, and `["/members/*"]` over a mount at `/members` throws. The check tries those samples, not every value, so an
`exclude` that names an auth route at one value passes it: `/members/account/passkeys/abc` registers, and that passkey's page then answers `500`.

**`createAuthGuards` sends a CSRF-refused sign-out to its confirm page itself, with no hook passed.** A sign-out posted from a page open past
the token's life lands on the `GET` sign-out confirm page, or gets a `204` with `HX-Redirect` under htmx, not a bare 403 that leaves the session
alive. Both paths are read off `routes.auth`, so they move with the mount point. It answers even where an app's own group also covers the path,
since a contribution's groups register after the root's and the last-registered one answers.

**It sends a stale sign-in or sign-up form back to its own page the same way.** A form left open in one tab while another tab signed in,
signed out, or let the session lapse posts a token minted for a session id since replaced, so the policy refuses it as `subject-mismatch`. The
hook answers that refusal alone, whatever the session now holds, and only when the method is `POST` and the path is the sign-in or the sign-up
submit path. It answers with a `303`, or an htmx `204` with `HX-Redirect`, to that form's own page carrying the posted return-to after
`sanitizeRedirectPath`. That `GET` decides: it forwards a signed-in visitor on (§2), so the stale tab lands where it was going, and renders a
fresh form with a fresh token to anyone else. The hook runs before any guard, so it sees the session and not the identity: whether a token still
resolves is left to the `GET`, and a revoked one gets a fresh form. Every other CSRF reason and every non-CSRF refusal still gets the 403, and a
cross-site `POST` is refused earlier, at the origin check. The refused request never reaches the handler, so nothing signs in, creates an
account or sends a code.

**A refusal neither recovery answers goes to your hooks.** On the HTML groups it goes to the `onRefuse` passed to `createAuthGuards`; one that
hook declines by returning `undefined`, or any refusal when none is passed, goes on to the chain's `onRefuse`, then to forge's default
([`FORGE_ERRORS.md`][fe-3e] §3e). So the hook answers only what it owns, such as the admin page's `admin` refusal, and the rest of the app keeps
the chain's. The JSON groups, `ceremony` and `passkeyCeremony`, answer with `refuseAsProblem` whatever the app passes.

**Every store handed to `createAuthGuards` is a resolver, not a value.** On a Worker a store needs `c.env`, which exists only per request. The
factor registry is the same: the test's `factorRegistryFor` builds a `createFactorRegistry` over this request's factor store.

**On a deployment offering no passkey factor, both `settledPath`s can land on a 404.** `AuthWebOptions.settledPath` defaults to
`defineAccountRoutes`' `passkeys` page when it is omitted, and the guards' `enrollment.settledPath`, which has no default, is that same page as the
mount test sets it. That page answers **404**
wherever the factor registry offers no passkey factor, so on such a deployment a completed sign-in, and a settled visitor bounced off an enrollment
page, both land on a 404. Name a path the deployment serves, usually the account root, in both places, since each is read independently.

**Why that registry is per request, and whether it is the same one `resolveServices` holds.** §3 says the email-OTP and passkey factors are built
per request because their seams read a `UserStore`; the passkey factor also takes **this request's session id**, which is what the WebAuthn
challenge is bound to, so a registry built once at bootstrap issues challenges bound to nobody. `requireEnrollment` reads only `resolve`, and
`requireFreshStepUp` reads no registry at all, which means the guards' registry and `resolveServices`'s **need not be the same object**. What they
shall share is the `second` offering: which of its factors are mandatory is what decides what is owed, so two registries configured differently
leave `requireEnrollment` refusing a page the flow believes settled. Building one registry per request and handing it to both is the cheapest way
to make that true by construction.

<!-- rule:forge-session-single-mount --> **One `createAnonymousSession({ storage: "cookie" })` serves every path, anonymous and signed in.** The
session carries a visitor's own state and, once they sign in, the token naming their `auth_sessions` row; the identity is the row. So a signed-in
visitor keeps their identity on a route outside the auth groups, and an anonymous funnel on the same app needs no second session. A second mount on
a path the first also matches throws ([`src/session/README.md`][session-readme]). KV storage works too, and is the choice only for visitor state too
large for a cookie. The canonical mount test uses cookie storage.

**Under cookie storage, the address a visitor typed sits readable in their cookie until sign-in completes.** The cookie is signed, so nobody
can alter it, and httpOnly, so page JavaScript cannot read it. It is not encrypted, so anyone holding the device's cookie store can read the
address, and so can any log that captures request `Cookie` headers. Forge does not encrypt the address, because the verify page prints it to
whoever holds the cookie anyway.

<!-- rule:forge-no-cookie-header-log --> Such a log already holds the session's bearer token, which is the worse leak.

**Set the cookie's `maxAge` to at least the session's `absoluteLifetimeMs`.** A signed cookie expires `maxAge` after it was last written.
Sign-in and step-up write it, but the idle touch that keeps a session alive writes only D1, so a shorter `maxAge` ends an active session before
its row does. For the default lifetime that is `AUTH_SESSION_MAX_MS / 1000` seconds, which `createAnonymousSession`'s default `maxAge`
already clears. The row's absolute and idle bounds then decide when a session ends. The cost is that an abandoned sign-in leaves the
address in the cookie for up to `maxAge`. **The chain enforces it at build**: a `maxAge` shorter than the absolute lifetime, or none, throws at
registration once auth is mounted, naming both values ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h). The contribution `createAuthGuards`
returns carries the lifetime, read off `services.absoluteLifetimeMs`. The default idle bound, `AUTH_SESSION_IDLE_MS`, is over the 20 hours
WCAG 2.2.1 exempts; one shortened below that owes the visitor a warning before expiry and a way to extend.

<!-- rule:forge-session-regenerate-on-privilege --> **Sign-out deletes the row, then destroys the session.** `clearAuthSession` removes the D1 row
and calls `destroy()`, so the next request starts a fresh session with no visitor data, which is what a shared device needs. An app that keeps
visitor data across sign-out passes `signOut: { keepVisitorData: true }`, which drops only the auth keys and regenerates the id. Either way a token
bound to the old session id fails in another open tab, because the id changes. Sign-in rotates it the same way, so an id planted before sign-in
names nothing after it.

**The guards and the services share one session store.** `createAuthRequestServices` builds the auth session store once per request and holds it on
the context. The guards take that resolver as `services` and resolve the session through its store rather than building a second, and a guard
given none throws when it is built ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h).

<!-- rule:forge-session-anonymous-on-worker --> `createSessionMiddleware(storage, cookie)` takes both eagerly, and
`createKVSessionStorage` needs a KV binding that exists only per request; `createAnonymousSession` resolves both from `env` and
caches the middleware on `env` identity. Reach for `createSessionMiddleware` only where you already hold a `SessionStorage`.

**Building the storage yourself per request is not that case.** A middleware that constructs a `createKVSessionStorage` and a `createSignedCookie`
off `c.env` on every request and then calls `createSessionMiddleware` is `createAnonymousSession` written out by hand, minus the per-env caching —
and `cookieName`, `prefix` and `ttlSeconds` are all options, so the switch can keep byte-identical keying. Switch deliberately rather than blind:
the cookie name is part of the keying, and a `__Host-` prefix additionally constrains `Secure`, `Path=/` and the absence of `Domain`. If any part of
the keying differs, every live session is re-keyed silently: every signed-in visitor is anonymous on the next request, with no error anywhere.
Change it where you can verify a live session survives, not as a tidy-up.

`origin` and `rateLimit` on a group are **policy data the chain expands into middleware** ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e): spreading
`group.guards` alone mounts neither, and on a guard-less group mounts nothing at all.

**`origin` is required, and omitting it throws.** `createAuthGuards` refuses to return at all once any group it is wiring answers a state-changing
method with no allowlist behind it. The throw names the group, and it happens inside `app.use(…)`, which is isolate startup on a Worker. Forge
cannot pick your origins, and an absent allowlist is not an opt-out. The alternative would be mounting the sign-in, sign-up and sign-out POSTs
with no cross-origin defense at all and telling nobody. `admin` never reaches this check, because it is never emitted (§2).

**`rateLimit` is required, and keyed by the group's own dotted path** — the `path.join(".")` of each `AUTH_ROUTE_GROUPS` entry. Forge picks no
numbers and ships no binding, since a window right for the sign-in POST is wrong for the admin console. Omitting it throws: a guess budget bounds no
code mail ([`AUTH_FLOWS.md`][af-8] §8). **A group with no key of its own inherits its nearest keyed ancestor's limit, keyed per route**: every
options object, stacked ones included, gets the matched route pattern appended to its key (`deriveRouteKeySuffix`, or `${key(c)}:<pattern>` for a
custom `key`), so `auth.verify`'s and `auth.enroll`'s routes each spend a budget of their own and never the parent's, and a request is charged once
([`SECURITY_HARDENING.md`][sh-4e] §4e). `false` opts a group, and every keyless group under it, out of any limit. A group holding a route of its own
with no keyed ancestor throws, so a dropped key cannot leave a ceremony unlimited unnoticed. A guard-less group keyed a limit is emitted for the
limit alone. A missing group, a key naming no group, or a key on a route-less group that no subgroup inherits, throws at construction. Matching the
returned array by path and mutating it instead would be the second copy of the group table this design exists to prevent.

**`Forge` builds its dispatching router once, lazily, on the first request**, so an `app.use` after that request throws rather than register a stack
that would never run — everything above happens at bootstrap.

---

## 2. The route groups and their guards

**The groups, their guards and their media are read in `src/auth/web/routes.ts`, and nowhere else.** `AUTH_ROUTE_GROUPS` there is the
authoritative table: one entry per middleware group, each with the guards it carries and the medium it answers in. A group's `path` is a key path
into the maps `defineAuthRoutes`, `defineAccountRoutes` and `defineAdminRoutes` build — `["auth", "verify", "ceremony"]` is the `verify.ceremony`
branch of `defineAuthRoutes` — so the routes a group answers are the ones its builder declares under that key. This section rules on why the groups
are shaped as they are.

**A nested group exists only where its guards, its step-up exemption or its medium differ from its parent's** — that is what turns "these
routes answer JSON" and "these are deliberately not admin-gated" into structure rather than a comment. `auth.verify` runs the same
`resolve-auth` as `auth` and is kept apart by its `clearsStepUp`, and because `verify` is a map of its own, which needs a group (below).

**Every map holding a route needs a group of its own, and every admin one `require-admin`.** A group's stack covers only its own map's direct
leaves (§4), so a route a consumer adds straight into the `admin` map, or under a nested map no group names, would mount with no guard at all.
`createAuthGuards` therefore throws at registration on the first route under `auth`, `account` or `admin` whose map no group in the table names,
and on the first `admin` route whose group lists neither `require-admin` nor `require-approval`, naming the route and the fix
([`FORGE_ERRORS.md`][fe-5f] §5f). An `admin` group non-administrators are meant to reach says so with `admitsNonAdmins: true`. A group that lists
`require-approval`, as the shipped `admin.elevate` does, needs no `require-admin`: the approval guard gates it (below).

**The medium is not documentation — the guards refuse in it.** `createAuthGuards` hands each group's `medium` to the guards it wires, so an expired
session posting to `auth.enroll.ceremony` gets `401 {"error": "Not signed in."}` rather than an HTML redirect the controller would parse as a
ceremony response. On a JSON group `requireAuth` answers 401 and the enrollment guards 403.

**The elevation pair carries no `require-admin`, and that is the point** — it is the first-admin bootstrap, and re-reads the count at write time
rather than trusting the page. **It ends with `require-approval` instead**, so the claim belongs to whoever holds the administrator code rather than
to whoever posts first. That guard reads the session, not the identity, so `createAuthGuards` accepts it in a group with no `require-auth` before
it. **`auth.verify` admits an anonymous visitor and a signed-in one alike**, which is why it carries `resolve-auth`
rather than `require-auth`. The page serves two ceremonies that look the same — the second half of a sign-in, and a step-up a live session owes —
and only the identity tells them apart; `resolve-auth` establishes it when the session carries one and admits an anonymous request unchanged.
Without it every request there reads as a sign-in, `markAuthStepUp` never runs, and a deployment offering a second
factor loops between the enrollment guard and the page meant to satisfy it.

**`auth` carries `resolve-auth` too, so the sign-in and sign-up pages can see a visitor who is already signed in.** A signed-in `GET` of either
page is forwarded to the return-to it asked for, or to `settledPath` when it asked for none, for one that is not same-origin, or for the sign-in or
sign-up page, rather than showing the form again. A `POST` that re-renders the form after a refused submission is never forwarded. The guard
covers the whole map, sign-out and unlock included, because a group covers a map and `signin` is one of its leaves; only the sign-in and sign-up
pages act on the identity. To switch accounts, sign out first. An anonymous visitor costs nothing, since `resolve-auth` reads no store for a session
holding no token. A token holder costs one session-store read on every `auth` page, and gets a 503 there while that store is down, as on every
other page that resolves the identity ([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h). A `groups` table of your own adds `resolve-auth` to its
`auth` group for the forward; without it the sign-in and sign-up pages render their forms to everyone.

**`auth.verify.ceremony` runs every passkey step-up, including the second half of a sign-in** — no passkey ceremony establishes a session, so none
clears the mark a step-up writes. **`auth.enroll` carries a page per second factor**, because `enrollmentPaths` sends an owed enrollment
to the page of the first mandatory kind the user lacks, and `require-enrollment` refuses the `account` group while that enrollment is outstanding.

**`account.passkeyCeremony` is the settled user's passkey enrollment, nested under `account` for its JSON medium alone.** A nested group inherits
nothing from its parent, so it names every `account` guard again, and its POSTs get the origin check like every mutating leaf. Its
rate-limit key is `account.passkeyCeremony`, apart from `account`'s, so a limit set for the account pages does not reach the ceremony. Where its
`require-fresh-step-up` refusal sits in the flow is [`AUTH_FLOWS.md`][af-3a] §3a.

**`account.emailChangeConfirm` carries no guard, because the mailbox authorizes it.** It is the page an email-change link opens and the `POST`
that answers it, nested under `account` so that none of the account guards reaches it. The second link is opened in whatever browser reads the new
inbox, often with no session, and a completed move signs every session out anyway ([`AUTH_FLOWS.md`][af-5] §5). Its `POST` still gets the origin
check and the CSRF policy, and it inherits `account`'s limit per route unless `rateLimit` keys `account.emailChangeConfirm`. A `groups` table of
your own names it, or `createAuthGuards` refuses the route.

**`account` holds the hub and every page under it, `activity` included.** `/account/activity` reads the security events through
`AuthRequestServices.events`, which `createAuthRequestServices` builds and a `resolveServices` of your own shall supply. A settled write in the
group redirects to its parent page with an `AuthNotice` in the session's flash, so the session middleware has to run on every `account` route, as
§1's single session mount already does. The account pages remember the app `?client=` named in the `__Host-auth-return` cookie, which sign-out
clears; how the link is drawn is [`src/auth/README.md`][auth-readme], "The account pages".

**`require-fresh-step-up` gates only what changes something, and it is on unless you turn it off.** Every `POST`, `PATCH` or `DELETE` in a group
that carries it needs a step-up inside the window — what stands between a long-lived session and removing a second factor, moving the address, or
changing somebody's role. A `GET` is always admitted: reading the page that offers an action is not the action. The pages that hand out a way past
the second factor are the exception, and refuse a stale step-up in their handler even where no window was set: the authenticator-app page while an
enrollment is pending, its replacement page, and the account passkey page with its ceremony ([`AUTH_FLOWS.md`][af-3c] §3a, §3c, §4). Every account
and admin action that changes something measures the step-up in its handler too, so a route mounted under an app's own guards without
`require-fresh-step-up` sends the visitor to verify on every write rather than admitting a stale session. Omit `freshStepUpMaxAgeMs` and the window
is `AUTH_FRESH_STEP_UP_MS`; pass `null`, which is the only opt-out, and the guard demands nothing while the handlers still ask for a step-up in this
session, of any age.

**It asks every user, including one holding no second factor.** With the guard on, a session cookie alone cannot move the address, add a factor
or change a role, so a user whose resolution is `satisfied` is sent to the verify page too, where the primary factor's emailed code is the
re-proof. The code that signed such a user in counts as that proof, so a fresh sign-in is inside the window from its first request.

**`auth` carries no guards and is still emitted**, because `origin` is required and every mutating leaf of a group gets the allowlist check — its
sign-in and sign-up POSTs are exactly the mutations with no identity to check. A group with an empty `guards` array is dropped only where it has no
mutating leaf and no rate limit was named for it, and a limit named for a dropped group throws. `admin` never appears: its own level has no
direct leaf, because `users` and `elevate` register their own.

---

## 3. What forge does not ship

Every item here is a seam with a contract and no implementation, and the matching flow does not work until you supply it.

| You supply | Because |
| --- | --- |
| An `AuthNotifier` | Forge ships the delivery contract and no mailer. Nothing is emailed until you implement `send`. |
| An `AuthDeferral` — `executionCtx.waitUntil` in a Worker | Both signup and sign-in return before the credential is issued. Doing the work inline reopens the timing oracle the decoy exists to close. |
| `confirmUrl` and `unlockUrl` on `createAuthRequestServices` | Both links are absolute, and forge does not know your origin. Forge mounts both routes itself, `defineAccountRoutes`' `emailChangeConfirm` and `defineAuthRoutes`' `unlock`, so build each URL from its path: `paths.account.emailChangeConfirm.show(null, { searchParams: { token } })` and `paths.auth.unlock(null, { searchParams: { token } })` ([`AUTH_FLOWS.md`][af-5] §5, [`AUTH_FLOWS.md`][af-8] §8). |
| A D1 binding and the applied auth schema | Every auth store — the durable ones, the signed-in sessions, and the ephemeral ceremony pair, challenges and one-shot nonces. The package publishes `src/auth/schema.sql` and no SQL that runs: the app names that file by path in its own `forge db` host config, composes it into a migration of its own with `forge db migrate compose`, then applies it with `forge db migrate`. How that database is migrated, backed up and seeded is [`DATABASE_MANAGEMENT.md`][dm]. |
| A scheduled call to `purgeAuthEphemera` | SQLite keeps an expired row until something deletes it. Every read holds a row against the clock, so a dead one is already inert — a deployment that never purges is slower, not wrong, for those rows. Nothing else deletes an account that never verified its address or a security event past its retention. The purge leaves expired emailed codes in `auth_otp_state` alone: each issue first deletes the user's expired codes and holds at most `AUTH_OTP_MAX_PENDING` other browsers' codes beside its own, so the rows one user can leave behind are bounded, and deleting the user deletes them. One run deletes a bounded amount, names any table an app key's constraint blocked, and answers whether it reached every lapsed row, so how often to schedule it is the app's call; [`src/auth/README.md`][auth-readme]'s "Clearing expired challenges, nonces and sessions" reads the report. |
| The `AUTH_KEY` root | A hex key in each of the Worker secrets `AUTH_KEY_A` and `AUTH_KEY_B`, each held to [`SECURITY_HARDENING.md`][sh-8] §8's strength rule, and the var `AUTH_KEY_ACTIVE` naming the one that signs. Rotating it is an ongoing obligation, not a one-off (§7). |
| An `Approval` passed to `createAuthGuards` as `approval`, its `contribution` passed to `applyMiddlewareChain` and its prompt mapped with `registerApproval`, if this deployment claims its first admin through the page | The claim grants the administrator role, so it fails closed: with no approval passed, both routes under `defineAdminRoutes`' `elevate` send an anonymous visitor to sign-in and answer a signed-in one with **404** rather than offering an open endpoint — as they do when the approval's `code` reads `undefined` or `""`. `code` is a function of the request's context and is read on each request, because a Worker has no secret until a request carries bindings. |
| `EmailOtpOptions.address` | The address a code is sent to. It is a `UserStore` read, so build the factor per request alongside the stores. |
| `PasskeyFactorOptions.subject` | How the account is shown in the authenticator's own picker. Also a `UserStore` read, and also per request. |
| Session middleware — `createAnonymousSession` from [`@y-core/forge/session`][session-readme] | An action with no session throws by design rather than writing an identity nothing can read back. Back it with **`storage: "cookie"`**: the session carries only the row token and visitor state, so an anonymous request writes nothing server-side, and deleting the row ends a sign-in under either storage (§1). |
| A `csrf` policy on `applyMiddlewareChain`, taking [`@y-core/forge/form`][form-readme]'s `CsrfPolicyOptions` | `issueCsrfToken` has no minter without it, so every rendered form carries no token. Pass it as `csrf` on the chain, never in `globals`. |
| `import "@y-core/forge/auth/client"` before `resume()` | Nothing registers the passkey scope otherwise, and every ceremony button renders correctly and does nothing. |
| For `AuthWebOptions.turnstile`, which every mount sets: `import "@y-core/forge/ui/client/htmx"` before `resume()`, the `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` bindings, and a CSP that admits Cloudflare's challenge | Without that import nothing mounts the widget or holds the press, so no token reaches the server and every guarded form is refused (§8). Without either binding every guarded page answers 500 naming it. The CSP takes either `nonceKey` with `'strict-dynamic'` in `scriptSrc`, or `TURNSTILE_CSP` there, and `TURNSTILE_CSP` in `frameSrc` and `connectSrc` either way — [`src/security/README.md`][security-readme] section “Widening the policy for a third-party origin”. Where Trusted Types are enforced, the `trusted-types` directive lists `TURNSTILE_TRUSTED_TYPES_POLICY` beside `HTMX_TRUSTED_TYPES_POLICY` ([`SECURITY_HARDENING.md`][sh-2g] §2g). |
| `@import "@y-core/forge/auth/sources.css";` in your stylesheet | `forge.css` does not scan the auth views, so their utility classes are not generated in your build. The file carries the `@source` lines for `src/auth/` and the `--spacing-auth-frame` token the page frame's height reads; [`src/auth/README.md`][auth-readme] has the detail. |
| A `ForgeIcon<AuthIconName>` covering every name in that union | The views draw from **your** sprite, not a bundled one. Build it with `createIcon`, documented at [`src/ui/README.md`][ui-readme] section “Bind the icon sprite once”. Lucide covers the whole union, but names one glyph differently: its file is `triangle-alert.svg`, so map it to `alert` when you assemble the sprite. |

**`AuthIconName` owns its own membership.** The type in `src/auth/web/types.ts` is the machine-checked source and the register names it
([`SOURCE_OF_TRUTH.md`][sot-2d] §2d); read the union there rather than any prose, here or in [`src/auth/README.md`][auth-readme] — a second copy of
a glyph list drifts, and a drifted one is a page with a missing icon and no error.

### 3a. What a store of your own shall do

Every auth store is a contract with a shipped D1 adapter ([`NAMESPACES.md`][n-5h] §5h), and an app may back one with something else. The
caller checks none of the rules below: each flow relies on the store deciding them in the one statement or batch named, so an adapter that splits
one reopens the race it closes. How to build and wire one is [`src/auth/README.md`][auth-readme-store], “Backing a store contract yourself”.

| Method | What your statement shall do |
| --- | --- |
| `AuthSessionStore.resolve` | Hold the row against `expires_at > at`, the idle bound **and** a deactivated owner in the one statement that reads it, naming the owner's columns rather than selecting them all. Write `last_seen_at` back only when the row read shows the touch interval has passed, under a guard repeating that test, and resolve the identity even when that write fails. Correctness rests on the predicate, not on the purge |
| `AuthSessionStore.create` | Insert the row with an id of its own, `last_seen_at` set to the sign-in, and an expiry from the store's lifetime, and record `signed-in`, deleting the replaced row first, in one batch |
| `AuthSessionStore.rotate` | Move the row onto the new token with one in-place `UPDATE`, so every other column carries over, and record `stepped-up` only where that `UPDATE` moved a row |
| `AuthSessionStore.revoke` / `revokeOthers` | Delete the user's rows except the one `origin.sessionTokenHash` names, and record `sessions-revoked` in the batch. With `sessionTokenHash: null`, drop the `token_hash != ?` term rather than binding `NULL` into it, which matches no row and so deletes nothing |
| `UserStore.changeEmail` | Move the address, mark it verified, record `email-changed`, delete every session the user holds, the current one included, and revoke their unrevoked bearer tokens, in one batch — only while the row still holds `held`'s address key and request stamp. Otherwise answer `false`, recording nothing, deleting no session and revoking no token |
| `UserStore.claimEmailChange` | Stamp the request unless one was stamped inside `cooldownMs`, deciding in the one statement |
| `FactorStore.listConfirmedKinds` | Select the kind alone, of confirmed rows only. A signed-in request under `requireAuth` reads it, and a sealed secret shall not ride along |
| `FactorStore.confirm` | Confirm only a row not yet confirmed, answering `false` otherwise. For any kind but `passkey`, record `factor-added` and delete the user's other sessions in the same batch |
| `FactorStore.countAttempt` | Find the factor **and** spend one guess in the one statement, adding one to `failed_total` and reopening a budget spent longer ago than `lockoutMs`. A `null` factor is "no such factor, or the budget refusing". Where `budget.ceiling` is a number, refuse a row with `locked_at` set or `failed_total` at the ceiling. In the same batch and before the spend, stamp `locked_at` on a confirmed, unlocked row at the ceiling, record `factor-locked` only where that stamp landed, and answer `lockStarted` from it. Stamped after the spend, the lock would fall on the last admitted guess, which may carry the right code ([`AUTH_FLOWS.md`][af-4] §4) |
| `FactorStore.recordVerification` | Write the counter, cleared `failed_attempts`, `failed_total` and `locked_at`, `last_verified_at` **and** any `resealed` secret in the one statement, under the `last_counter <` guard **and** a `secret = frame` guard. Split across two, a replayed code re-seals a row it did not advance; without the frame guard, a code checked against a secret a concurrent replacement swapped out is accepted, and a re-seal riding it writes the old secret back. Where `guesses` is not `null`, record `factor-guesses` from `origin` in the same batch, guarded on that write landing, so a replayed code records nothing. Here and in `replaceSecret`, stamp `last_verified_at`, which `purgeStaleTotpSecrets` measures staleness by; which methods may write it is [`AUTH_FLOWS.md`][af-9b] §9b |
| `FactorStore.replaceSecret` | Update a confirmed `totp-app` row of that user in place — the secret, the counter, cleared `failed_attempts`, `failed_total` and `locked_at`, `last_verified_at` and `updated_at` — then record `factor-replaced` and delete the user's sessions but `origin.keep`, in one batch. Never delete and re-insert: that passes through zero second factors, which is the removal the minimum refuses |
| `FactorStore.countSecretsNotUnder` | Read the key id out of the secret's own first `KEY_RING_KID_BYTES` bytes ([`src/crypto/keyring/ring.ts`](../src/crypto/keyring/ring.ts)). A column holding it separately can disagree with the bytes that decide whether the secret opens |
| `FactorStore.remove` / `CredentialStore.removeForUser` | Decide the `floor` in the batch that deletes: probe, then guard the event, the session revocation and the delete on the user still holding a confirmed row of a `floor` kind afterwards. Answer `second-factor-required` where the guard refuses, writing nothing. A count read before the batch lets two concurrent removals take a user's last two second factors |
| `FactorStore.remove` | Delete the factor and, in the same batch, the user's recovery codes and `recovery-code` row once the user holds no confirmed factor that needs recovery codes beside it ([`AUTH_FLOWS.md`][af-9c] §9c). Where the factor was confirmed, record `factor-removed` and delete the user's other sessions in that batch too. Split, a failure between them leaves an account holding codes alone |
| `CredentialStore.create` / `removeForUser` | Insert or delete the credential, record `factor-added` or `factor-removed`, and delete the owner's other sessions, in one batch. How `removeForUser` scopes its delete to the owner is [`AUTH_FLOWS.md`][af-3c] §3c. In the same batch, after the credential goes, it deletes the owner's `passkey` factor row once no credential remains, and then the recovery codes and `recovery-code` row on the same condition as `FactorStore.remove`. Out of that order, the last passkey's factor row keeps the codes alive |
| `CredentialStore.recordUse` | In the batch that advances the sign count, record `factor-guesses` from `origin` where the owner's authenticator-app `failed_total` has reached `guessFloor`, then clear `failed_total` and `locked_at` on the owner's factors, each only where the sign-count update lands, so a replayed assertion records and clears nothing. Answer the count recorded |
| `RecoveryCodeStore.consume` | Spend a live, unused code, then record `recovery-code-used`, delete the user's other sessions, clear the factor's `failed_attempts`, record `factor-guesses` where the authenticator-app `failed_total` has reached `guessFloor`, clear `failed_total` and `locked_at` on every factor the user holds, and revoke the user's unrevoked bearer tokens, in one batch, answering the count recorded. Guard each clear and the revocation on this call's own spend, so a code already used clears and revokes nothing. A staged code, a used one or another user's never matches |
| `RecoveryCodeStore.commit` | Swap the staged set in for the live one and confirm the factor, recording `recovery-codes-issued` and deleting the user's other sessions, in one batch, so a failure leaves the old set working. Answer `false` when no staged set was there |
| `AdminUserStore.claimFirstAdmin` | Take the role only while no administrator exists, then record `admin-granted`, then move the claimant's session per `rotation`, each guarded on the write before it, in one batch |
| `AdminUserStore.setAdmin` / `setDeactivated` | Match only an account not already in the asked-for state, and record the event naming `adminId`; answer `unchanged` for an account already there. Deactivating deletes the user's sessions in the same batch, and only when the deactivation landed, so a refused last-admin deactivation signs nobody out |
| `AdminUserStore.resetFactors` | Delete the user's factors, credentials, recovery codes and sessions, clear the user's email-code `failed_total` and `locked_at`, revoke their unrevoked bearer tokens and record `factors-reset`, in one batch. Keep the user's security events |
| `AdminUserStore.clearLocks` | In one batch, record `locks-cleared` naming `adminId` only where the user holds a locked factor, locked email codes, or emailed codes whose `failed_total` reached `AUTH_OTP_GUESS_CEILING`, then clear `failed_total` and `locked_at` on exactly those rows. Write nothing where nothing is locked, and answer `unchanged` |
| `AdminUserStore.remove` | Delete the user and every row of theirs in the auth tables, sessions and security events among them, in one transaction, and answer `referenced` — not an error — when a foreign-key, `NOT NULL` or `CHECK` constraint refuses the user row's delete, leaving every child in place. The shipped adapter deletes the user row alone and the schema's `ON DELETE CASCADE` removes the rest |
| `IdentityLinkStore.unlink` | Carry the owner in the `WHERE`, so a link id belonging to somebody else unlinks nothing |
| `OtpStateStore.discard` / `clear` | `discard` deletes **that named code** and no other, and gives the account's cooldown back only when that code was its last issue, so an undelivered issue neither wipes nor frees a racing one that did send. It leaves the browser's window with its code, gone with the row, and the account's `failed_total` and `locked_at` as they are. `clear` first records `factor-guesses` from `origin` where `failed_total` less one reaches `guessFloor`, then drops every code and the budget row, which resets both, and answers the count it recorded |
| `OtpStateStore.issue` | Decide in one batch whose every check is the condition of the write it guards, in this order: prune expired codes; claim the cooldown and `budget.maxPending` in the budget upsert; write the code only where that claim landed **and** the account's `locked_at` is unset and `failed_total` is below `budget.ceiling`, keeping a resent browser's `attempts` and `window_started_at`; stamp `locked_at` with the issue's instant on an unlocked row at the ceiling whose claim this was; record `otp-locked` from `origin` only where that stamp landed; read `locked_at`. Answer `issued` where the code was written, `locked` with the stamp where the claim landed on a locked or ceiling account, and `refused` otherwise. A read then a write hands every parallel request a second mail |
| `OtpStateStore.countAttempt` | In one batch, in this order: add one to `failed_total` only below `budget.ceiling + (budget.maxPending + 1) × budget.maxAttempts`, and only where `binding` holds a live code whose own window has room; spend that code's window only where the count landed, opening a new one where `budget.windowMs` has passed and `failed_total` is below `budget.ceiling`, so past the ceiling a live code spends what its current window has left, or its first window, and opens no new one; read the spent code back, answering `ceilingReached` `true` only for a refused live code whose account's `failed_total` is at `budget.ceiling` or above, and `false` on an admitted guess or no live code. Stamp no lock and record no event: a guess never starts the lock, which would otherwise fall on a guess that may carry the right code ([`AUTH_FLOWS.md`][af-8] §8) |
| `OtpStateStore.unlock` | Clear `failed_total` and `locked_at`, and record `locks-cleared`, in one batch and only while `locked_at` equals the stamp given, so a spent link or one from an earlier lock clears and records nothing. Leave each browser's guess window as it is |
| `OtpStateStore.issue` / `countAttempt` / `read` | Key each code by the account and `binding`. `issue` replaces only that binding's code, refuses inside `cooldownMs` of the account's last issue under any binding, and refuses a new binding while `budget.maxPending` others hold live codes. Each binding's guess window lives on its code and a resend keeps it; `failed_total` is the account's, spans every binding and window, and neither an issue nor `discard` resets it. `countAttempt` and `read` match the binding, so another browser's guess spends nothing of this one's window |
| `AccessTokenStore.recordUse` | Decide the throttle in the one conditional statement: stamp `last_used_at` only where none landed after `at - intervalMs`, and report whether it did |
| `AccessTokenStore.findByHash` | Answer `null` for a token whose owner is deactivated, so a deactivated account's tokens stop verifying without being revoked |
| `AuthClientStore.setAccess` | Write the policy and the default role in the one statement, clearing the default role for `invite`, so no row is left `open` without a role or `invite` holding one ([`AUTH_CENTRAL.md`][ac-2b] §2b), and record `client-access-changed` in its batch. Answer `false` when there is no such client |
| `AuthClientGrantStore.grantOpenDefault` | Insert the grant from the client row itself, only where it is `open` and not disabled, in its `default_role`, and never over a grant already held; record `grant-auto` with no administrator only where that insert landed; then read the grant back, all in one batch. Answer `null` where none is held. Taking the policy or the role from a read made earlier lets a request in flight grant access after a switch to `invite` or a disable ([`AUTH_CENTRAL.md`][ac-2b] §2b) |
| Every `AuthClientStore` and `AuthClientGrantStore` write | Record one `auth_client_events` row naming `stamp.adminId`, in the batch of the change and only where it matched a row, so a failed write, or one that matched nothing, records nothing ([`AUTH_CENTRAL.md`][ac-11] §11). `put` writes the event before its upsert, so the event reads the grant as it stood; `grantOpenDefault` records no administrator |
| `AuthClientSessionStore.removeParent` | Record `sessions-revoked`, naming the parent, from the child the client holds under the hash, then delete that parent, in one batch, so the event lands only where a parent goes and the delete reads the same child. Delete every child with it; the shipped adapter deletes the parent alone and the schema's `ON DELETE CASCADE` removes the children |

Every method keeps these rules:

- **Not-found is `data: null`, never an error** — the same shape `KVStore.get` and `D1Client.queryOne` already answer with.
- **I/O failure is one `AuthStoreError`**, carried in the `Result` and never thrown across the boundary. A domain rule refusing is a reason union
  on the service that owns the rule, not this class.
- **A security event lands in the batch of the change it records, and only where the change did.** Guard the `auth_security_events` insert with
  `changes() > 0` directly after the statement it reads, or with the predicate the change itself uses, so a refused write records nothing and a
  failed batch takes the row with it. A deletion of the user's other sessions chains off the event the same way.
- **Every write reports whether it changed a row** — `false`, or an `AdminUserOutcome` naming which guard refused — so a write against an id that
  is not there is never mistaken for one that landed.

`ChallengeStore` and `NonceStore` are shapes rather than tables, and both are load-bearing: `ChallengeStore.take` is **read-and-delete**,
`ChallengeStore.peek` reads the same live row and leaves it in place, and `NonceStore.markConsumed` reports `true` **only the first time**.

---

## 4. Why guards are wired separately from routes

`registerAuth` / `registerAccount` / `registerAdmin` mount handlers and **wire no guards.** The middleware stacks come from `createAuthGuards`,
which reads the same `AUTH_ROUTE_GROUPS` table the `register*` functions cut their `app.map` calls along. A second copy of that table would drift,
and a drifted copy is an unguarded admin page that looks guarded. `createAuthGuards` refuses a group that lists an identity-reading guard before
`require-auth`.

**The public credential POSTs fail closed without those stacks.** Each `createAuthGuards` group ends its stack with a marker, and the sign-in,
sign-up, verify, resend and unlock POSTs `registerAuth` mounts throw, naming the route, on a request no group's stack admitted. They carry no
identity, so the origin check and the rate limit are their only defence. An app that guards these routes itself sets `guards: false` on
`AuthWebOptions`.

**That is also why each group's stack is mounted with `app.use` on the group's own route patterns, not attached to its routes through
fetch-router's `map(target, { middleware })`.** `createAuthGuards` gives each group the exact `pattern.source` of every direct leaf of its map — no
path prefix, and no nested group's leaves, which carry a stack of their own. The table is wider than `register*`: a consumer passes `groups` of its
own, cut from maps it mounts itself, so guards carried on the routes would leave those unguarded or need a second wiring path, and one reader is
what lets `createAuthGuards` throw at bootstrap on a guarded group whose map is missing or holds no route of its own (§1). A guard on a pattern
covers the URL, where route middleware covers one dispatched entry, so a route the app registers at a guarded pattern outside `register*` would
dispatch with no guard. And fetch-router runs route middleware only once a route has matched the method, so an anonymous `PUT /admin/users/1` would
get the 404, or the 405 with `Allow`, that [`ROUTING_AND_MIDDLEWARE.md`][ram-1e] §1e describes, instead of the sign-in redirect — the disclosure
stops at the guard line only because the guard runs before dispatch.

**`rateLimit` is keyed by the group's dotted path rather than declared on `AuthRouteGroup`** (§1), so the group table stays the one description of
what a group is and a consumer never restates it.

**Mounting the session middleware is yours.** `createAuthGuards` takes no `session` option: an option can only be checked for presence, and a
middleware other than the one actually mounted satisfies that check while protecting nothing. At bootstrap the chain refuses the guards'
contribution with no session slot, or with a slot whose cookie lifetime is shorter than it needs (§1). The check that the session is set runs
per request — `requireAuth` throws when the request carries no session, naming what to mount. So: session middleware first, then the guard
chain — a special case of the order [`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e states, which `applyMiddlewareChain` produces from both.

---

## 5. What mounting costs you

None of this is a defect. It is the cost of mounting auth, listed so that you pay it knowingly.

**New non-optional bindings, and a wider config.** The D1 binding in §3 is required, and your app config grows the secrets that go with
it. Every test fixture that builds an env or a config **object literal** stops compiling the moment they are added — not because anything broke,
but because the type now demands fields that a literal did not name before. Expect to touch every such fixture in one pass. Building fixtures
through a factory with defaults rather than as bare literals is what makes the next binding cost one line instead of one edit per fixture.

**Every signed-in visitor signs in again, and the defaults are set for AAL1, not AAL2.** These bounds decide how long a sign-in and a step-up last:

| Bound | Default | Set with |
| --- | --- | --- |
| Absolute lifetime, from sign-in | `AUTH_SESSION_MAX_MS` | `sessionOptions.absoluteLifetimeMs` on `createAuthRequestServices` |
| Idle bound, from the last request | `AUTH_SESSION_IDLE_MS` | `sessionOptions.idleTimeoutMs` on `createAuthRequestServices`; `null` for none |
| How long a step-up satisfies a second-factor demand | `AUTH_STEP_UP_MAX_MS` | `stepUpMaxAgeMs` on the guards; `null` lasts the session |
| How recent a step-up a state-changing request needs | `AUTH_FRESH_STEP_UP_MS` | `freshStepUpMaxAgeMs` (§2) |
| The session cookie, from its last write | `createAnonymousSession`'s default `maxAge` | `maxAge` on `createAnonymousSession`; at least `AUTH_SESSION_MAX_MS / 1000` (§1) |

The absolute lifetime is not a window activity extends: the row records its expiry at sign-in and nothing moves it, because a session an
attacker took could otherwise be kept alive forever. NIST SP 800-63B-4 asks AAL1 to re-authenticate at least every 30 days, which the defaults
meet. AAL2 asks for re-authentication at least every 24 hours and after an hour unused, which they do not. A deployment that demands a second
factor and wants AAL2's bounds sets both of the first two rows above: an absolute lifetime of 24 hours at most, and an idle bound of an
hour at most.

**Set the bounds once, on `createAuthRequestServices`, and hand its resolver to the guards as `services`.** The one store it builds per request
sets a new session's expiry, lists the sessions page and decides whether a request is still signed in. A second store, configured apart,
would give a session its lifetime from one and its idle bound from the other. An auth host hands the same resolver to
`createAuthBackChannelService` as `services`, so an app's child resolves only while its parent is live under these bounds (§9a). The resolver is
in [`src/auth/README.md`][auth-readme] section “Getting started”.

**What one signed-in request reads.** It reads its session row joined to the owner's id, address and administrator flag. Under `requireAuth` it
also reads which second factors the owner has confirmed — their kinds, never a secret — but only where the registry offers a second factor;
`requireEnrollment` reuses that answer on the same request. `resolveAuth`, `requireFreshStepUp` and `requireAdmin` read
nothing more. The session read writes the row's `last_seen_at` back only once the row shows the touch interval has passed, so an active session
costs at most one write per interval. An anonymous request reads and writes nothing. The test `src/auth/web/guards.test.ts` "requireAuth — the
statements one signed-in request issues" holds the order: inside the interval, the session read then the confirmed-kinds read; past it, the
session read, the `last_seen_at` touch, then the confirmed-kinds read.

**A Sessions item in your navbar.** `defineAccountRoutes` carries a `sessions` page, where a user sees their live sessions and signs one out, or
every other one; what it shows and guards is [`AUTH_FLOWS.md`][af-7] §7. `renderAuthNav` links no account page, so add a Sessions item to your own
`Navbar` definition, as you do for passkeys, the authenticator app and recovery codes. The factors page links it too.

**A stylesheet rebuild.** The `sources.css` import in §3 changes what Tailwind scans, so your CSS build depends on the installed package's contents
as well as on your lockfile.

**A browser bundle entry.** `import "@y-core/forge/auth/client"` shall reach the browser before `resume()`, which for most apps means a new entry
point or an addition to an existing one.

**The namespace is pre-release, and its signatures move.** Pin the version rather than tracking a branch; and when this page and a signature
disagree, **the signature wins** — check it against [`src/auth/web/mount.test.ts`](../src/auth/web/mount.test.ts), which compiles, rather than
against prose, which does not.

---

## 6. Embedding an auth view in your own page

`resolveAuthView` gives you one auth page's data, and the node built from it, inside a page you own. It is the same resolution forge's own loaders
run, so what you place is what forge's own sign-in page serves — the same paths, the same path-bound CSRF token, the same refusals.

**It returns a `Result`, and the failure channel is a `Response`.** Most pages can answer a redirect, a 404 or a 503 instead of props — a credential
store that is down has no passkey list to render, and a function that could only return a node would have nowhere to put the 503. Return
`view.error` as it stands; it is already the refusal forge's own route would have given. A success carries `status` too: the one the state asked
for, or `422` for an unlock or email-change page whose link has no token or one the flow refuses. Answer with it, so a dead link never answers
`200`.

**A guarded page needs `guarded`, and the field is a claim you are making.** Most pages render data that only a guard establishes;
`AUTH_VIEW_GUARDS` names, per page, which guards that is, and names none for a page that needs no guard. Passing
`guarded: AUTH_VIEW_GUARDS.adminUsers` says _this route runs those guards_.

The compiler holds you to the exact list, in order, because `AUTH_VIEW_GUARDS` is `as const`. A guarded name with no `guarded` **throws** — a wiring
mistake, not a request to refuse, so it 500s rather than rendering. An unguarded name types as `readonly []`, so the field stays inert there.

**`require-auth`, `require-admin` and `require-approval` are re-checked here and are not taken on trust.** `require-auth` reads the identity off
`authCtx` and nowhere else, and only once `requireAuth` admitted the request. A route that never ran `requireAuth` gets the sign-in redirect, and
so does a route where only `resolveAuth` established the identity: `resolveAuth` never judges an owed step-up. `require-admin` re-reads `isAdmin`
off that admitted identity and refuses as `requireAdmin` does ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).
`require-approval` reads `approvalCtx`, which only an admitting `requireApproval` sets, so an `adminElevate` embed on a route that skips it answers
404 rather than showing the claim form to a visitor who never presented the code; the claim's own handler refuses the same way.
**The other guards are taken on trust.** `resolve-auth` admits every request. `require-fresh-step-up` admits every safe-method request, so forge's
own route serves a page on a stale step-up too, the admin user list included, and a form's POST meets the guard at its own route; the account
passkey and authenticator-app pages judge staleness themselves. `require-pending-enrollment` and `require-enrollment` would cost a factor-registry
round trip per render. For all four `guarded` is the whole check, so a host that claims them without mounting them lies about its own route.

**The sign-in, sign-up, sign-out confirm and unlock views are guarded by `resolve-auth`**, as the `auth` group they render under is (§2), so an
embed of any of them passes `guarded: AUTH_VIEW_GUARDS.<name>`. The sign-in and sign-up views read the identity `resolveAuth` set: a signed-in
`GET` resolves to the forward `view.error` carries rather than to props. A route that runs no `resolveAuth` leaves no identity there, and the
view renders the form.

**Your route needs the same CSRF configuration the path the form posts to is verified with.** The token a rendered auth form carries is minted for
the action path — `defineAuthRoutes`' `signinSubmit` for the sign-in view — and CSRF binds a token to its subject as well as its path. So a route
embedding an auth view shall sit inside the chain `csrf` policy's `paths` and outside its `exclude`: a route the policy does not cover has no
minter, and `issueCsrfToken` throws before anything renders. The policy covers every path unless its `paths` narrow it, and widening them is the
whole fix.

**A page you route yourself that serves auth content sets `Cache-Control: no-store` and `robots: "noindex"`.** forge's own auth pages default
to both, so that no cache keeps one visitor's account page and no search result lands on one ([`ROUTING_AND_MIDDLEWARE.md`][ram-6d] §6d). The
header is merged rather than imposed, so a page that names its own still wins.

**There is no way to suppress the heading.** The views use it as the accessible name of the surface they render, so an embed sets the heading's
`level` instead. Placing the view and reading what the call returns is [`src/auth/README.md`][auth-readme-embed], “Placing one auth page inside a
page of your own”.

---

## 7. Rotating the key ring

**Every seal draws a fresh random 96-bit nonce, and that bounds how much one key may do.** NIST SP 800-38D, section 8.3, holds a key used with
random nonces to under 2^32 invocations, past which the chance of drawing a nonce twice stops being negligible. The budget is spent per
`(kid, purpose)` subkey rather than per secret: the token purposes `identity` and `verify` and the internal `unlock` and `totpWrap` each have
their own, so a busy purpose consumes nobody else's.

**Crossing it is not a degradation, it is a collapse.** A nonce drawn twice under one key discloses the XOR of the two plaintexts, and — the worse
half — leaks the GCM authentication subkey. That subkey is what makes a tag unforgeable, so losing it forfeits forgery resistance for **every**
message ever sealed under that key, retroactively rather than from the collision onwards. This is what makes the cadence below a requirement and
not hygiene.

**Rotate at 2^32 seals under any one purpose, or annually, whichever comes first.** One emailed sign-in code is one seal, so roughly 4.3×10⁹ is
years of moderate volume away — distant, but reachable by a deployment that runs long enough. The calendar leg is the one that carries the
obligation in practice, because nothing counts the other one.

<!-- rule:forge-cf-rotate-check-max-age --> **The calendar leg is checked from outside the Worker**, by `forge cf secret rotate --check` in a
scheduled pipeline, because the Worker keeps no record of when its selector last changed and Cloudflare's deployment history does. The
check fails rather than warns because a scheduled job turns a failure into an alert, so an overdue root is noticed without anyone reading the
report.

**The 2^32 bound is documented and not enforced, and that is a decision rather than an omission.** Forge holds no durable counter to enforce it
with: a Worker isolate is stateless and the ring is resolved per request, so any count forge kept would reset silently — and a counter that lies
about how much budget is left is worse than none at all. A deployment that wants the bound enforced counts seals in a store of its own, where the
count survives.

**A retired secret stays in the ring until nothing is sealed under it.** For a token purpose that means the longest TTL a token of yours carries:
drop the secret sooner and tokens still in flight stop opening. A wrapped TOTP secret carries **no TTL at all**, so a calendar is no answer for it —
it is sealed at enrollment and opened by the kid in its own frame, however old that kid is.

**A `totpWrap` secret is droppable once no factor is sealed under it, and that is a condition you can test.** A successful verification re-seals the
secret under the active kid when its frame names an older one, riding the write that already records the verification — so the population under a
retiring key shrinks as its holders sign in. `checkAuthKeysRetirable`, asked about `totp-app`, is true exactly when that population is empty;
`FactorStore.countSecretsNotUnder` is the same figure for a dashboard.

**Dropping the secret early costs each affected user a recovery code and a replacement of their app, not the account.** Their authenticator app
stops being checkable: the verify page says so, offers their other methods, and logs `auth.factor.unusable`. They step up with a passkey or a
recovery code and replace the app in place ([`AUTH_FLOWS.md`][af-3c] §3c). Put the secret back in the ring before they do, and every enrollment
still under it works again ([`AUTH_FLOWS.md`][af-9] §9).

**Bounding the wait is `purgeStaleTotpSecrets`, and it is yours to call.** A user who never signs in is never re-sealed, so the count can sit above
zero on somebody who may never return. The purge drops `totp-app` rows still under an older kid whose last _accepted_ code is older than a window
you name, from your own scheduled handler, and keeps the row of any user it would leave nothing to step up with; its report counts both
([`AUTH_FLOWS.md`][af-9b] §9b). A user whose row goes is asked to enroll the app again only because it is mandatory, so the purge is **refused
unless your deployment offers `totp-app` as mandatory**: where it is optional, nothing asks them to replace what was dropped. It takes the ring
rather than a key id, because it deletes the complement of the active key and a wrong id would take the live enrollments. It takes the offered kinds
and the mandatory ones as plain values rather than the registry, because a scheduled handler has no request to build factor services from.

**A cipher-suite change is migrated exactly as a rotation.** A successor suite arrives as a key id under a new label
([`CRYPTOGRAPHY.md`][c-7b] §7b owns that ruling), so everything made under the old suite names a key id other
than the active one. A verification re-seals the TOTP secret, `countSecretsNotUnder` and `checkAuthKeysRetirable` measure what is left,
`purgeStaleTotpSecrets` bounds the wait, and the session middleware re-signs each cookie that names an old key id, signed expiry included
([`src/session/README.md`][session-rotate] "Rotating a signing secret"). The tests that pin today's auth labels are `src/auth/keys/ring.test.ts`
"deriveAuthKeyId — the known answer", `src/auth/keys/token.test.ts` "the auth token known answer", `src/auth/web/guards.test.ts` "the approval
digest known answer", and `src/auth/factors/totp-secret.test.ts` "a TOTP frame sealed before the keyring namespace existed", which opens an old TOTP
frame byte for byte.

The mechanism of a rotation, and what `importAuthKeyRing` demands of each secret, is [`src/auth/README.md`][auth-readme] section “Rotating the
signing secret”.

<!-- rule:forge-cf-sync-secrets-create-only --> **An overwritten slot is a key dropped early**: the retired key in it still opens every token
in flight and every row sealed under it, which is the early drop this section prices. Cloudflare never returns a secret's value, so forge cannot
tell whether a write keeps a key that something still needs. Sync therefore fills only an empty slot, and refreshing a slot that holds a key is
`forge cf secret rotate`'s ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d), behind the root's guards ([`CRYPTOGRAPHY.md`][c-7c] §7c).

<!-- rule:forge-cf-adopt-absent-slot-only --> **A key from before the migration moves into an empty slot, never over one.** A key's id is
derived from its bytes, so the same key in `{ROOT}_A` opens everything sealed under it. `--adopt` fills only an absent slot and takes one key,
so a ring of three or more keys is re-sealed down to two first.

<!-- rule:forge-cf-rotate-writes-inactive-slot --> **The deployed Worker, not `wrangler.jsonc`, says which slot is safe to overwrite.** The slot
its selector names holds the key that seals and signs now, and a committed file can name a flip that never deployed. The fresh value is made in
memory and sent straight to Cloudflare, so no key passes through a file, a terminal or the disk of the machine that rotates. One write deploys
one version, so the fresh key verifies and opens at once, and signs only once the flip deploys.

<!-- rule:forge-cf-sync-deletes-only-undeclared --> **An emptied slot is a key dropped too**, so `sync --commit` deletes a stale name only when
the operator types it: `--prune NAME`, or `--prune-key NAME` for a `{ROOT}_A`/`_B` slot or a `*_KEY_RING`, which `--prune` refuses. A
declared slot is never deleted, and no pipeline deletes one unattended.

---

## 8. Turnstile on the auth forms

**`AuthWebOptions.turnstile` is required, and it puts a Cloudflare Turnstile challenge on every auth form that mails a code or a link, or spends
a guess at one.** A mount without it fails to type-check, and the action factories throw at registration naming the option. How to set it is
[`src/auth/README.md`][auth-readme] section “Challenging bots on the sign-in and sign-up forms”; what the page around the forms shall supply is §3.

**It covers sign-in, sign-up, the verify page's code form and resend form, and the email-change request — the keys of `AUTH_TURNSTILE_ACTIONS`
in `src/auth/web/options.ts`.** Anyone who knows an address could otherwise re-issue its code, killing the one the owner is waiting on, or spend
its guesses and lock email sign-in for the attempt window. A solved challenge per try is the cost that closes it. A per-address or per-IP limit is
no substitute: Cloudflare's rate-limit binding counts per location and approximately, and an IP is shared or cheap to rotate. No option narrows
the list. Exempt:

- **Sign-out**, which issues no credential and sends no mail.
- **Every passkey JSON ceremony**, because WebAuthn's own user-presence check already proves a person at an authenticator.
- **Every other page behind `require-auth`**, because only a signed-in session reaches one. The mail such a page sends is a notice carrying no
  code, to an address an account already holds, never to one the visitor types.

**The approval prompt is held to the same rule.** `ApprovalOptions.turnstile` is required, `defineApproval` throws without it, and the prompt binds
an action of its own, so a token solved on an auth form cannot pass it.

**The option is a field of `AuthWebOptions` because that one object reaches both halves of a guarded form.** The loader renders the widget with the
site key and the action verifies the token with the secret, and both read the same options, so they cannot disagree about which forms are guarded.
A view embedded through `resolveAuthView` (§6) resolves through those options too, and renders the widget wherever the forge route would. **It is
not middleware**, because a Turnstile token is a field of the form, and a guard that decides from the body is not expressible as middleware
([`INPUT_VALIDATION.md`][iv-1d] §1d). **It is not on the route builders**, because they declare paths and receive no options, so a flag there
would reach neither the loader nor the action.

**Forge names each form's Turnstile action and the token field, and the consumer names neither.** A widget's `action` and the server's
`expectedAction` work only as a pair, and set apart they let a token solved on one form verify at another ([`INPUT_VALIDATION.md`][iv-4a] §4a).
Forge renders the widget and runs the check, so it sets both halves of each pair itself: `AUTH_TURNSTILE_ACTIONS` in `src/auth/web/options.ts`
binds one action per flow, and the token is read from `TURNSTILE_FIELD_DEFAULT`. That is why `AuthTurnstileOptions.verify` leaves out
`tokenField` and `expectedAction`. It may set `expectedCData`, which only a view replaced through `views` that renders the widget's `cData`
can satisfy. The token field is dropped before the schema runs only on a request the check ran on, the rule
[`INPUT_VALIDATION.md`][iv-1d] §1d states for every guard.

**Forge reads the keys and pins the token too, so `turnstile: {}` is a complete configuration.** The keys come from `readTurnstileKey`, each read
only where it is used, the hostname from the request and, under the chain's `trustCfHeaders: true`, the remote address from `CF-Connecting-IP`
— the defaults [`INPUT_VALIDATION.md`][iv-4a] §4a states for every Turnstile check, including when a testing secret is accepted. `keys` and
`verify` are overrides for a deployment that differs, and neither carries a relaxation. The approval prompt reads its own `turnstile` the same way.

**A refused token is the flow's ordinary failure, and it never reaches the flow.** Sign-in, sign-up, the code form and the email-change request
answer `422` naming the schema's first declared field, the shape every guard refusal takes; the residual oracle that leaves is
[`INPUT_VALIDATION.md`][iv-4b] §4b's. The copy is "The security check did not pass. Try again." rather than that field's own, because a
visitor whose challenge fails has typed nothing wrong, and telling them to fix the field sends them to correct what is already correct. So the
words tell a refused challenge from a malformed field, which that shape alone is built not to do; the status and the named field still match.

A resend refused by the challenge answers `422` with the verify page re-rendered under the same copy, a resend whose body cannot be read answers
it under the submission copy, and neither issues a code. On the sign-in path, only the outcomes that depend on the account share the `resent`
redirect, because a challenge's result depends on the client and tells nothing about the address. A signed-in step-up's resend is told what its
request met ([`AUTH_FLOWS.md`][af-2b] §2b). The check runs before the flow is called, so a refusal spends no
verification attempt, starts no cooldown and mails nothing. The reason is logged at `warn` and is sent nowhere else.

**The covered forms submit over htmx.** The widget runs with `challenge="submit"`, which holds the press at an htmx request and needs an htmx form
to hold it on ([`UI_CLIENT_RUNTIME.md`][ucr-2h] §2h). Each form keeps its native `action`, so it still posts without JavaScript. A success answers
`204` with `HX-Redirect`, so htmx navigates rather than swapping the next page into the form. An email-change request that went out answers its
page re-rendered, which swaps in the same way. A refusal answers the re-rendered view as a fragment, which replaces the card: each form targets its
view's root, whose id is `AUTH_SIGNIN_ID`, `AUTH_SIGNUP_ID`, `AUTH_VERIFY_ID`, `AUTH_EMAIL_CHANGE_ID` or `AUTH_APPROVAL_ID`, and a `422` of
HTML swaps by [`UI_CLIENT_RUNTIME.md`][ucr-4a] §4a.

---

## 9. Central mode: one auth host for every app

**Embedded mode, §1 to §8, stays the default, and central mode is opt-in.** Choose central mode when several apps in one Cloudflare account
share one set of accounts, so a visitor signs in once and an administrator grants each app's access in one place. Stay embedded for a single app,
or for apps in different accounts, which no service binding can join. What central mode does is [`AUTH_CENTRAL.md`][ac-1] §1.

**The working mount is the fixture in `tests/fixtures/auth-central/`**: an auth host in `issuer/`, and one app in `app/` served as two Workers by
`notes/` and `books/`. `tests/workerd/auth-central.workerd.ts` drives sign-in, step-up, both sign-outs and a deletion through it, over real D1 and
real service bindings. Copy the wiring from there; how each call is made is [`src/auth/issuer/README.md`][issuer-readme] and
[`src/auth/relying/README.md`][relying-readme].

### 9a. Mounting the auth host

1. **Compose both auth schemas, base first**: `deriveForgeSchemaSpecifier("auth")`, then `deriveForgeSchemaSpecifier("auth/issuer")`, in
   the `schemas` of your host config ([`DATABASE_MANAGEMENT.md`][dm] §8). The issuer schema's child sessions reference `auth_sessions`.
2. **Mount embedded auth as §1 sets it.** The auth host is an embedded deployment that also answers the apps.
3. **Add the front channel and the admin pages to the same chain**: `createAuthIssuerGuards` and `createAuthIssuerAdminGuards` as
   contributions, then `registerAuthIssuer` and `registerAuthIssuerAdmin` after the embedded routes. Set `AuthWebOptions.journey` to
   `createAuthIssuerJourney` over the same routes and stores, so the sign-in pages name the registered app ([`AUTH_CENTRAL.md`][ac-2c] §2c).
4. **Serve the back channel from the class `createAuthBackChannelEntrypoint` builds over `WorkerEntrypoint`**, exported under a name of
   your choosing, and over the service `createAuthBackChannelService` builds with §1's `createAuthRequestServices` resolver as `services`,
   which sets its session bounds (§5).
5. **Register the shell with `theme: resolveThemeHint`**, from `@y-core/forge/auth/web`, so each page paints in the theme the app sent
   ([`AUTH_CENTRAL.md`][ac-2f] §2f). A host whose `AuthWebOptions` name a `returnParam` passes `createThemeHintResolver(webOptions)` instead.
   The `__Host-theme` cookie needs nothing more: forge sets it where it renders the auth pages.
6. **Name the host with `AuthWebOptions.brand`**, `{ name, logo? }`, which the top bar of every page forge frames in `AuthLayout` draws,
   rather than rendering a brand header in your shell above each page, and hand `defineApproval` the same value as `brand` for the approval
   prompt ([`src/auth/README.md`][auth-readme]).

**The entrypoint's export name is part of every app's binding**, so keep that name after an app binds to it. The class declares one method
per call of the service and nothing else, for the reason [`AUTH_CENTRAL.md`][ac-3] §3 gives, and forge adds a method when it adds a call.

### 9b. Mounting a central-mode app

1. **Compose only `deriveForgeSchemaSpecifier("auth/relying")`** beside your own schema, and keep a user's id as a plain `user_id`.
   `forge db lint` refuses a foreign key to any `auth_` table in the app's schema files and migrations as `auth-key-without-auth-schema`
   ([`src/tooling/db/README.md`][db-readme-apply]), because the rows it would reference live on the auth host.
2. **Bind the auth host's entrypoint as `AUTH`**, and declare the client secret and two vars. `service` is the auth host's `name`.
   `forge cf gen env` types `AUTH` as a `Fetcher`, so type it as `AuthBackChannelBinding` in your `Env`
   ([`src/tooling/cf/README.md`][cf-readme-entrypoint]):

   ```jsonc
   {
     "services": [{ "binding": "AUTH", "service": "auth-forge", "entrypoint": "AuthBackChannel" }],
     "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "AUTH_CLIENT_SECRET"] },
     "vars": { "APP_KEY_ACTIVE": "A", "AUTH_ISSUER": "https://auth.example.com", "AUTH_CLIENT_ID": "<the client id>" },
   }
   ```

3. **Declare `AUTH_CLIENT_SECRET` as a `provided` secret** in your secrets declaration, as `tests/fixtures/auth-central/app/secrets.ts` does. The
   auth host generates it, and `forge auth client add` sets it on the app (§9c).
4. **Mount central mode with `createAuthRelying`.** Pass its `contribution` in `contributions`, mount `resolveSignedIn()` on `*` and then call
   `register(app)` after the chain, and guard your pages with `requireSignedIn()` and `requireRole(roles)`. `clientId` and `issuer` are values, not
   resolvers, so the fixture's `worker.ts` builds the app once per isolate from the first request's `env`. The kit hands the one `issuer` to the
   services, which the routes and the guards both read; the guards contribute its origin to every page's `form-action`, so a sign-out or a guarded
   form can reach the auth host ([`AUTH_CENTRAL.md`][ac-10] §10). The parts it composes stay exported for a mount the kit cannot express
   ([`src/auth/relying/README.md`][relying-readme]).
5. **Pull the deletion feed from a cron.** Add a cron trigger, and call the kit's `scheduled(env)` from `scheduled`, with a `deletions.onDeletions`
   that removes the listed users' rows. Throw on a `failed` report, so the run reads as failed; the cursor stays where the last handled page left
   it ([`AUTH_CENTRAL.md`][ac-7] §7).

**The kit's `nav` is `renderAuthNav` with the sign-out route and the auth host's account page set.** `renderAuthNav` links an account page only
when `accountHref` is given, which the kit always passes; an embedded mount passes it when it has an account page to link. A public page shows the
signed-in viewer only behind `resolveSignedIn()`, since `nav` reads the identity a guard established. `nav: { account: { newTab: true } }`
opens the account page in a new tab, with `rel="noopener"`, so the app's page stays where it was.

### 9c. Registering an app with the auth host

**Register each app with `forge auth client add`, run from the auth host's root.** It writes the client to the auth host's database, sets
`AUTH_CLIENT_SECRET` on the app that `--app` names, and prints the client id to set as `AUTH_CLIENT_ID`:

```bash
forge auth client add task-forge --app ../task-forge --name "Task Forge" \
  --redirect-uri https://task-forge.devbox.test:8443/auth/callback \
  --post-logout-uri https://task-forge.devbox.test:8443/
```

**A redirect URI matches character for character, the scheme and the port included** ([`AUTH_CENTRAL.md`][ac-2] §2). Register the https
origin the browser reaches the app on; [the CLI README][auth-cli] says which URIs are accepted. The callback is `/auth/callback` under the
base `defineAuthRelyingRoutes` was given, and the post-logout URI is the app's `signedOutPath`, `/` by default. Updating a client's URIs in place,
rotating it and disabling it is [`src/tooling/auth/README.md`][auth-cli].

**A client admits only the accounts granted access, unless `--policy open --default-role <role>` lets anyone with an account sign in** and
grants them that role on their first sign-in ([`AUTH_CENTRAL.md`][ac-2b] §2b).

### 9d. Running both Workers locally and in tests

**Under `forge cf dev`, run the auth host and each app as its own process on its own `port`, auth host first.** Put neither in the other's
`with`: wrangler gives a `with` Worker no port and forge arms only the primary ([`cf/README.md`][cf-readme-settings]), so an auth host there
is unreachable and refuses the Turnstile testing keys (§8), and an app's callback there goes unserved. Apart, both are armed and served,
and `AUTH` reaches the entrypoint over wrangler's dev registry. Under `--env dev` the auth host is `<name>-dev` unless its `env.dev` names it, and
under `forge cf dev --tests`, which serves `env.test`, it is `<name>-test`, so each relying environment names its own:

```jsonc
{
  "env": {
    "dev": { "services": [{ "binding": "AUTH", "service": "auth-forge-dev", "entrypoint": "AuthBackChannel" }] },
    "test": { "services": [{ "binding": "AUTH", "service": "auth-forge-test", "entrypoint": "AuthBackChannel" }] },
  },
}
```

**In a workerd spec, pass the auth host to `serveWorker` under `with`**, as `tests/workerd/auth-central.workerd.ts` does: it registers each
client, sets `AUTH_CLIENT_ID` with `setVars`, and reads each binding again after the reload ([`src/testing/README.md`][testing-workerd]).

### 9e. Declaring the rate-limit binding every group spends

**Every guard group's `rateLimit` binding shall be declared in its chain, or `applyMiddlewareChain` throws at startup.** The chain refuses a binding
name unless a contribution's binding specs or its `bindings` schema declares it, and again unless it is a key of `rateLimits`, so each chain
opens its contributions with `{ bindings: [{ name: "LIMITER", … }] }` and passes the generated `RATELIMITS`
([`src/app/README.md`][app-readme-chain]). **A limit with no `key` of its own counts per client IP**, which the chain reads only under
`trustCfHeaders: true`, so a chain without it throws at registration.

[ac-1]: ./AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ac-10]: ./AUTH_CENTRAL.md#10-every-page-declares-its-form-destinations
[ac-11]: ./AUTH_CENTRAL.md#11-every-client-and-grant-write-is-recorded
[ac-2]: ./AUTH_CENTRAL.md#2-the-front-channel-is-a-code-with-pkce
[ac-2b]: ./AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in
[ac-2c]: ./AUTH_CENTRAL.md#2c-the-sign-in-pages-name-a-registered-app-only
[ac-2f]: ./AUTH_CENTRAL.md#2f-the-auth-host-paints-in-the-apps-theme
[ac-3]: ./AUTH_CENTRAL.md#3-the-back-channel-runs-over-a-service-binding
[ac-7]: ./AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed
[af]: ./AUTH_FLOWS.md
[af-2b]: ./AUTH_FLOWS.md#2b-what-the-visitor-is-told
[af-3a]: ./AUTH_FLOWS.md#3a-enrollment-covers-every-owed-factor
[af-3c]: ./AUTH_FLOWS.md#3c-managing-passkeys-from-the-account-page
[af-4]: ./AUTH_FLOWS.md#4-authenticator-app-totp
[af-5]: ./AUTH_FLOWS.md#5-email-change-takes-two-links
[af-7]: ./AUTH_FLOWS.md#7-sessions-and-security-events
[af-8]: ./AUTH_FLOWS.md#8-limits-in-this-release
[af-9]: ./AUTH_FLOWS.md#9-recovery-never-locks-out-or-weakens-an-account
[af-9b]: ./AUTH_FLOWS.md#9b-a-held-factor-is-passed-before-any-enrollment
[af-9c]: ./AUTH_FLOWS.md#9c-recovery-codes-sit-beside-second-factors
[app-readme-chain]: ../src/app/README.md#wiring-the-middleware-chain
[auth-cli]: ../src/tooling/auth/README.md
[auth-readme]: ../src/auth/README.md
[auth-readme-embed]: ../src/auth/README.md#placing-one-auth-page-inside-a-page-of-your-own
[auth-readme-mount]: ../src/auth/README.md#mounting-the-auth-pages
[auth-readme-store]: ../src/auth/README.md#backing-a-store-contract-yourself
[c-7b]: ./CRYPTOGRAPHY.md#7b-a-frame-carries-no-version-byte
[c-7c]: ./CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[cf-readme-entrypoint]: ../src/tooling/cf/README.md#binding-another-workers-entrypoint
[cf-readme-settings]: ../src/tooling/cf/README.md#overriding-a-profile-in-forgesettingsjson
[ct-1d]: ./CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed
[db-readme-apply]: ../src/tooling/db/README.md#applying-migrations
[dm]: ./DATABASE_MANAGEMENT.md
[fe-3e]: ./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[fe-5e]: ./FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[fe-5f]: ./FORGE_ERRORS.md#5f-configuration-knobs--asserted-where-they-are-accepted
[form-readme]: ../src/form/README.md
[issuer-readme]: ../src/auth/issuer/README.md
[iv-1d]: ./INPUT_VALIDATION.md#1d-defineaction--the-schema-contract
[iv-4a]: ./INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha
[iv-4b]: ./INPUT_VALIDATION.md#4b-guard-refusal-shape-and-its-residual-oracle
[n-5h]: ./NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[ram-1e]: ./ROUTING_AND_MIDDLEWARE.md#1e-the-unmatched-url
[ram-3e]: ./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-3h]: ./ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot
[ram-6d]: ./ROUTING_AND_MIDDLEWARE.md#6d-the-meta-descriptor
[relying-readme]: ../src/auth/relying/README.md
[security-readme]: ../src/security/README.md
[session-readme]: ../src/session/README.md
[session-rotate]: ../src/session/README.md#rotating-a-signing-secret
[sh-2g]: ./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
[sh-4e]: ./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[sot-2d]: ./SOURCE_OF_TRUTH.md#2d-ui-contracts-and-data-tables
[testing-workerd]: ../src/testing/README.md#running-a-suite-in-the-real-workers-runtime
[ucr-2h]: ./UI_CLIENT_RUNTIME.md#2h-turnstile--what-submit-mode-does-not-hold
[ucr-3c]: ./UI_CLIENT_RUNTIME.md#3c-resume-hydrates-registered-scopes-only
[ucr-4a]: ./UI_CLIENT_RUNTIME.md#4a-which-responses-swap-html-4xx-and-marked-5xx
[ui-readme]: ../src/ui/README.md
