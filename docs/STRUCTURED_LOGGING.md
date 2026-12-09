---
title: Structured Logging
description: "The logging namespace: channels and their composable wrappers, the request logger, KV persistence, the log viewer, and the default redaction policy."
audience: consumer
---

# Structured logging

> Owns the logging namespace: the channel contract, the request logger, KV log storage, the log viewer (`logging/viewer`), and the default
> redaction policy that implements the no-PII rule. Owns the channel-selection ruling (§2d). The export list and every signature are owned by
> `src/logging/mod.ts` and `src/logging/README.md`.
>
> Reader: a developer who logs from a forge app, persists logs to KV, or mounts the log viewer.
>
> Defers to: [`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e for middleware ordering; [`SECURITY_HARDENING.md`][sh-5b] §5b for request-id correlation;
> [`STORAGE_BINDINGS.md`][sb-5] §5 for absent-binding policy; [`BOUNDARIES.md`][b-4] §4 for the no-PII rule.

---

## 0. Quick Reference

- §2 Log channels write and read entries: the `LogChannel` object and its wrappers
- §2a LogChannel object interface: `write` required, `read` optional
- §2c createKvLogChannel for production persistence: symmetric read/write over KV
- §2d Channel selection by environment: the absent-binding fallback
- §2e Redaction is logger-wide and on by default: the default policy, its controls, and `persistStack`
- §2f Channel write failures and flush's error contract: what absorbs a failed write, and who observes it
- §2g Log ordering — newest first by inverted key: the key format, the clamps, and what purge deletes
- §2h One value, one meaning across sinks: `toJSON`, a narrowed `URL` and one redacted clone, on every channel while redaction is on
- §3 `createRequestLogger` logs each request: the per-request child logger
- §3a Configuring and registering `createRequestLogger`: per-request channels and bindings
- §3c Ordering: createRequestIdMiddleware before createRequestLogger: why the order is load-bearing
- §3d Forge's own records follow the request logger: which writers reach the request logger, and which still take their own `logger`
- §4 Log levels by HTTP status: the alert-noise convention
- §4a Level mapping convention: status range to level
- §4b Debug is not emitted by createRequestLogger: why the level exists but never appears
- §4c Silencing and level allowlists: `withLevels`, and why "off" is a value not a shape
- §5 Log viewer (logging/viewer): the auth-gated mount
- §5a loadLogViewer — auth-gated response for every path: the ordered contract
- §5b Why access and icon are required options: the obligations the type enforces
- §6 No-PII rule and structured fields: pointer to the rule's owner, and the refused alternatives

---

## 2. Log channels write and read entries

### 2a. LogChannel object interface

`LogChannel` is an **object**, not a bare function. A channel with no backing store (like `createConsoleChannel`) omits the optional `read`, and the
viewer renders an empty table.

A channel uses the prefix captured at construction time for **both** write and read, so a `createKvLogChannel` configured with `prefix: "app-logs"`
always reads `app-logs||…` keys — never the default `logs||…` prefix.

**`readEntry` refuses a key outside that prefix.** The key reaches it from the viewer's `?detail=` parameter (§5a), so the caller chooses it. A
viewer mounted on a KV namespace that other data shares would otherwise be a read oracle for every key in that namespace, behind only the `access`
check.

### 2c. createKvLogChannel for production persistence

`createKvLogChannel` writes structured JSON log records to a Workers KV namespace and exposes a `read` method for the log viewer. It is usually
paired with `createConsoleChannel` for dual output, and §2d rules on selecting between them.

**The key format is §2g's**, and the viewer inherits its ordering from it.

### 2d. Channel selection by environment

**When `LOGS_KV` is absent (local dev without wrangler bindings), the list falls back to console-only**, which is how
[`STORAGE_BINDINGS.md`][sb-5a] §5a has an app handle an absent KV logging binding. `channels` is a function of the request context, so the
list resolves per request. The code is in the logging README's
[Sending records to more than one place][logging-readme-channels].

### 2e. Redaction is logger-wide and on by default

<!-- rule:forge-logging-redact-by-default --> **Every logger redacts every record, with no configuration.** `createLogger` applies
`defaultLogRedaction` once inside `dispatch`, between the bindings merge and the channel fan-out. So **redaction is not a per-channel question**:
every channel — built-in, third-party, or one of the loggers forge constructs internally — receives the same already-redacted record. A console
stream cannot be dirtier than the KV store it sits beside, which is what [`BOUNDARIES.md`][b-4a] §4a requires when it bans its field classes on
**any** channel.

**The match takes two passes over the key, applied recursively; the first is a substring.** A long stem is a substring over a normalized key: the
pass lowercases a key, drops `_` and `-`, and redacts the key when it **contains** the stem — so `email`, `emailAddress`, `user_email`, `USER-EMAIL`
and a nested `user.email` are one rule rather than five entries. Exact-key matching fails silently by leaking. Substring matching fails loudly by
masking a field a reader expected (`[redacted]` where a number was), which is the direction [`BOUNDARIES.md`][b-5] §5 (fail closed) chooses. The
over-capture is deliberate and pinned by test — `tokenCount` and `emailVerifiedAt` are masked — and `allow` is what pays for it. **A `Map`'s
string key is matched as a property name is**, so `new Map(request.headers)` logs `authorization` and `cookie` masked; a key of another type is
walked as a value. **An array of `[name, value]` pairs is not a `Map`**: `[...request.headers]` is walked as nested arrays of values, so its
`authorization` value is logged as written. Log headers as `new Map(headers)` or `Object.fromEntries(headers)`, which the key pass reaches.

**The second pass matches a short stem against a whole key segment.** A stem of three characters or fewer, and `auth`, `key` and `pass`, take this
pass, because as substrings they would take ordinary words with them (`key` in `monkey`, `sig` in `design`, `auth` in `authorName`, `pass` in
`bypass`), and over-capture there would cost every reader rather than a few. The original key is split at camelCase humps, acronym runs,
letter–digit boundaries and every non-alphanumeric run, then lowercased. An acronym run before a lowercase letter also counts whole, so
`SSNs`, `JWTs` and `IPv4` carry `ssn`, `jwt` and `ip`. A segment that is the stem plus a plural `s` (`pins`, `ssns`) matches too. The split is
linear in the key's length, so a long attacker-chosen key costs no more than reading it.

**A stem is classified by its own spelling.** Only a stem that splits into a single segment takes the segment pass, so `x-id` or `dOB` keeps the
substring match and still masks the key it was copied from. `otp` is the one short stem held on the substring pass (see the default set below).
`also` and `allow` stems follow the same rule as the built-in set.

**The default set covers the `BOUNDARIES.md` §4a field classes a library-wide stem can carry**, and is owned by `src/logging/redact.ts`. It is not
the whole of `BOUNDARIES.md` §4a, and the classes it leaves are the application's `also`. A bare `name` and a bare `message` are deliberately
**absent**, each pinned by a deletion check: `name` under substring matching would take `hostname` and `filename` with it, and masking every
`message` in the system is log destruction rather than redaction. An opaque user id is absent for the opposite reason: `BOUNDARIES.md` §4a directs
an application to log one, so a `userid` stem would redact the affordance that section sanctions.

**The set also carries the authentication material forge itself handles.** `csrf`, `recoverycode`, `sid`, `jwt`, `assertion` and `clientdatajson`
cover the tokens, codes and WebAuthn payloads of `auth`, and `recoverycode` takes its plural by substring; `codeverifier` covers a PKCE
`code_verifier`; `pwd` and `pass` cover the short spellings of a password; `hmac` covers a keyed digest such as `hmacSha256`, and `sessid` a
session id such as `PHPSESSID`; `ip` covers a client address, and `ipv` its lowercase `ipv4`/`ipv6` spelling;
`pin`, `mac`, `sig` and `auth` cover the short spellings of a secret, a digest, a signature and a credential header. `otp` is the one short stem
that keeps substring matching, so `smsotp`, `otpcode` and `totp` stay masked and `footprint` is masked with them. `code` is **absent**:
applications log error codes under it, and masking every one would destroy the record's meaning. `kid`, `challenge` and `nonce` are absent
because each is a public value; an application that treats one as sensitive adds it through `also`. A bare `key` is **absent** too, pinned by a
deletion check: it would mask `cacheKey`, `routeKey`, `idempotencyKey` and object keys, so an application that wants it adds `also: ["key"]`,
which already takes the whole-segment pass.

**Masking, never a length-preserving mask.** A redacted value becomes the fixed literal `LOG_REDACTED` (`"[redacted]"`), so a reader can tell "an
email was suppressed here" from "there is no email here". The mask is never derived from its value — no repeated `*`, no preserved character, no
`[redacted:17]` — because a mask sized to its value leaks a password's length and narrows an email by it. `mode: "remove"` deletes the key instead,
for a byte budget or a typed-column sink, and gives up that signal.

**The consumer controls are `also` and `allow`,** both bare key stems rather than dotted paths — `data` is a flat merge of bindings and
call-site data, so one field class arrives at both `email` and `user.email`, and a path is undefined for a key inside a `Map` or under a shifting
array index. Usage is in `src/logging/README.md`.

`allow` is consulted first, so it wins over both the built-in set and the application's own `also`. An `allow` entry that matches nothing is a no-op
rather than an error: validating it would forbid allowing back one's own `also`, and a throw at logger construction is a throw on the request path.

**Forge spells its own record fields so an application's `also` cannot collide with them.** A stem matches at every depth, and there is
no scoped form to reach past that — so a field forge writes into a record and a field an application writes are redacted by one rule.
`serializeError` therefore emits `{ type, detail, stack? }` rather than `{ name, message }`: `also: ["name", "message"]` masks the app's own two and
leaves the thrown value's type and text, which is the only place either survives.

**The rule covers the fields forge invents, not the request shape it reports.** `createRequestLogger` writes `method`, `path`, `status` and
`duration` (`src/logging/request-logger.ts`), and those spellings are the request's own. Renaming them to dodge a stem would cost every reader of a
log the words the HTTP request is described in, which is a worse trade than the collision. So the rule binds a field forge names for itself,
including `serializeError`'s fields and the summary's `routePattern`: if an application might plausibly log a field of that name, forge picks
another spelling. `routePattern` is not `route` for that reason — applications log a `route` of their own. A serialized error rides under `thrown`
rather than `error`, a refusal record names its reason under `refusal` rather than `reason` and its guard under `refusedBy` rather than
`guard`, and a skipped or over-budget record names why under `cause`, so an application's `also: ["error", "reason", "guard"]` masks its own
fields and leaves forge's.

**`path` is the accepted cost of the exception.** A URL carries ids and occasionally a token, so `also: ["path"]` is a stem an application may want
— and it masks `path` on `request.completed` and `request.failed` too. **That is the id-free recipe:** `also: ["path"]` plus `routePattern`, the
matched route's pattern source (`"/n/:nb"`, never `"/n/3f2a…"`), which still names the endpoint a request hit. `routePattern` is `null` when no
route matches the URL and method — a 404 or a 405 — so those records name no endpoint once `path` is masked; a request a guard refuses still carries
it. `allow` cannot separate forge's `path` from an application's own. So an application that wants to keep the first while masking the second writes
its own under a different name and leaves the stem off.

**A redaction that cannot run costs the payload, never the request.** Both halves of the pass execute caller-supplied code — the bindings merge
invokes a getter, the walk invokes a `toJSON` — and either can throw. A deep enough structure can also exhaust the walk's recursion. All of it is
inside the same guard `dispatch` puts around a channel write (§2f): the failure is reported through `onChannelError`, and the record is written with
its `data` replaced by the single field `LOG_REDACTION_FAILED`. Failing closed is the point — passing the half-walked payload through would publish
the values the pass exists to remove, and throwing would let a logging call fail the work it describes.

**The opt-out is one greppable literal**, `redact: "allow-unredacted-logs"` — after the log viewer's `"allow-unauthenticated"` precedent (§5a), and
not an `"off"` member of `mode`, because a security relaxation never shares an option with a choice between two safe behaviors. It disables the
pass for the whole logger.

**`withRedaction(channel, redact)` can only tighten.** It runs **after** the logger-wide floor, on a record whose masked values are already gone, so
it cannot restore one — the configuration where console is dirtier than KV is unrepresentable, and that is the point of the ordering. Its use is a
sink held to a **stricter** standard than the floor: a third-party destination, or dropping `body` on the persisting channel while console keeps it.

Independently, `createKvLogChannel` strips every `stack` from its own clone unless `persistStack` is set, so error stacks never enter the KV
retention window while `createConsoleChannel` keeps them.

<!-- rule:forge-log-persist-stack-short --> A stack persisted to KV lives as long as the retention window does, so only a namespace that expires
quickly is a safe home for one.

### 2f. Channel write failures and flush's error contract

<!-- rule:forge-logging-never-fails-work --> **`Logger.flush()` never rejects.** A channel write that fails is absorbed: the failure does not reach
the caller, and one failing channel does not hide the others' completion. This is the deliberate posture. It is load-bearing
at the one call site that matters: `createRequestLogger` flushes inside a `finally` (§3), and a `finally` that throws _replaces_ whatever was
propagating. So a rejecting flush could discard a successful response or mask the handler error being rethrown.

Absorbing the rejection removes the last place a persistence outage was visible, so **`LoggerOptions.onChannelError` is the only observer of a
failed write** — and of a failed redaction (§2e), absorbed the same way and for the same reason. Nothing else reports one: `flush` resolves,
`createConsoleChannel` writes synchronously and never sees the KV promise, and the handler attached at dispatch means the runtime sees no unhandled
rejection either. A `LOGS_KV` outage with no observer is an app that looks healthy over an empty log store.

**Failure reporting is on by default.** Without a hook, a failed write produces one structured `console.error` line in the shape
`createConsoleChannel` writes, so an outage is visible in `wrangler tail` with zero configuration. Supplying a hook replaces that line — route
failures to a counter, a health route, or an alerting channel. A hook that throws is swallowed, so reporting a logging failure never becomes a
second failure on the request path.

**The hook observes strictly more than `flush` does.** It is attached to the write as a sibling handler rather than a chain, so `flush` still awaits
the original write and its contract is unchanged; and because the observation happens at dispatch, it also covers writes evicted from the pending
buffer by its cap — writes `flush` never sees, and which would otherwise fail with nobody watching.

**The pending buffer holds the newest 1,000 writes, and `flush` covers only those.** A logger and its children share one buffer, and a logger
that is never flushed would otherwise grow it for the life of the isolate. A write past the cap evicts the oldest: that write still runs, and its
failure still reaches `onChannelError`, but `flush` does not await it, so a `waitUntil(log.flush())` does not hold the isolate open for it, and
the runtime may cancel it after the response is sent. One request that dispatches more than 1,000 asynchronous writes between flushes is where
this bites; it is accepted because the alternative is unbounded memory on the request path. `logger.test.ts` pins the eviction and the hook's
coverage of the evicted write. Usage is in `src/logging/README.md`.

**Both failure modes are absorbed, not only the asynchronous one.** A channel may fail two ways: by rejecting the promise it returned, or by
throwing before it returns one at all. `createConsoleChannel`'s `JSON.stringify` throws on a cyclic payload, which the logger's clone prevents
except on a hand-built record or under the `"allow-unredacted-logs"` opt-out. A synchronous throw has no promise to attach a sibling handler to, so
it is reported directly instead, and nothing enters the pending buffer for `flush` to await. The guard is per channel rather than around the
fan-out, so one channel throwing still leaves the rest to run.

`RequestLoggerOptions` mirrors the option and threads it into the per-request logger (§3a).

### 2g. Log ordering — newest first by inverted key

<!-- rule:forge-log-newest-first --> KV lists keys in lexicographic order with no reverse option, so the order is a property of the key, not of
the reader. `createKvLogChannel` writes

    `${prefix}||${inverted}||${rand}`,  inverted = String(999_999_999_999_999 - ms).padStart(15, "0")

**Width 15 covers every instant past the year 33000**, so the segment never changes length and lexicographic order over it equals numeric order over
the instant, reversed. Decimal rather than base36: a KV key is read in the dashboard and typed into fixtures, and five saved bytes do not pay for
the opacity.

**Both clamps are load-bearing.** An unclamped pre-1970 instant yields a **16**-digit string, and `"1000000000000000" < "999999999999999"` — it
would sort above every real record, at the top of the newest-first listing. A `NaN` timestamp falls back to `Date.now()`, so it lands with its
neighbors rather than at an arbitrary end.

**`purge` slices the other end.** Under an inverted key the head of a listing is the newest record, so `keys.slice(maxLogs)` is what may be deleted
— `keys.slice(0, deleteCount)` would delete what is worth keeping. No key is ever parsed: the ISO timestamp stays in the metadata and the value.
**The purge listing pages past KV's 1,000-key list cap**, because one page can never exceed a `highWater` of 1,000 or more, which the default
`highWater` reaches at a `maxLogs` of 834. It lists at most `maxLogs` plus 1,000 keys, or `highWater` plus one where that is more, so one sweep
deletes a bounded number of records and a larger backlog drains over later sweeps.

**Filtering stays per page.** `read` filters the page it listed, so an empty filtered page is not an empty result — the empty state says so rather
than claiming no matches. A paging loop is the alternative and is refused. It would issue an unbounded number of billed `kv.list` subrequests inside
one invocation, and would break the cursor contract, since `complete` would then correspond to no single call.

### 2h. One value, one meaning across sinks

**A value means the same thing on every channel.** `createConsoleChannel` and `createKvLogChannel` are verified in different places — the console
stream in a local test, the KV record days later in the viewer — so a shape that differs between them is a shape nobody checks. What makes them
agree is the `toJSON` rule, the `URL` rule, and §2e's redaction:

**Every channel receives one JSON-stable clone, built before the fan-out.** Redaction clones `data` inside `dispatch`, so what reaches `write` is
never the caller's live object: a `Date` is its ISO instant, a `Map` and a `Set` carry their tagged form, a repeated reference on its own path is
`"[circular]"`, and a `URL` is `origin + pathname`. `createConsoleChannel` prints exactly what `createKvLogChannel` stores, and **no channel
receives a live instance** — this is the contract, not an implementation detail. The one exception is the `"allow-unredacted-logs"` opt-out
(§2e): with the pass off no clone is built, and every channel receives the merged bindings and call-site data as logged.

**A value's own `toJSON` decides its logged form.** This is the standard "safe to log" pattern: give a domain object a `toJSON` that drops its
secret, and the secret is absent from the console line _and_ from the KV record. `createKvLogChannel` consults `toJSON` before its own `Map`/`Set`
forms, as `JSON.stringify` does, and then walks the result — so `persistStack: false` (§2e) still strips a `stack` the `toJSON` returned.

**A `URL` narrows to `origin + pathname` — never its query or fragment.** A `URL` is the one value where honoring `toJSON` would make things worse:
`URL.prototype.toJSON` returns the full href, so `log.info("redirecting", { to: url })` would put a `?token=…` magic link into the KV retention
window. Both channels drop everything after the path instead. [`BOUNDARIES.md`][b-4a] §4a bans a credential on **any** channel, console included, so
this is not a persistence-only concern.

**A URL string under a URL key narrows the same way.** A **string** narrows to `origin + pathname` when some segment of its key (split as §2e splits
it) is `url`, `href`, `location`, `referer` or `referrer`, or one of those plus a plural `s`, and `URL.canParse` accepts it without a base. A string
with a leading `/` or `\` narrows too, read as a browser reads it (leading spaces and control characters skipped, `\` as `/`), and is logged in
relative form: the path, or `//host` plus the path when it names a host. Each string in an array under a URL key narrows the same way, nested
arrays included, after an item's own `toJSON` has run. A string is rewritten only when a query, fragment or credentials would drop, so an
already-narrow string logs as written. The residual: a bare `?query` or a scheme-less relative path such as `login?next=…` is logged as
written. With redaction on, every channel receives the narrowed form, because the redacted clone is built once ahead of the fan-out. With
redaction off (`allow-unredacted-logs`) only the console and `createKvLogChannel` narrow, as they do a `URL`; a third-party channel receives `data`
as logged.

---

## 3. `createRequestLogger` logs each request

### 3a. Configuring and registering `createRequestLogger`

`createRequestLogger` is middleware. `applyMiddlewareChain` registers it with `app.use("*", …)` at the position
[`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e gives it. `channels` is called per request, for the selection §2d describes.

### 3c. Ordering: createRequestIdMiddleware before createRequestLogger

<!-- rule:forge-request-id-before-logger --> Otherwise the `bindings` callback finds no id and every record carries none. `applyMiddlewareChain`
produces that order ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

### 3d. Forge's own records follow the request logger

**These writers log to the context's request logger, resolved when they log, with `data.source` naming the writer:**

| Writer | `data.source` |
| --- | --- |
| `definePage` | `"page"` |
| `defineAction` | `"action"` |
| The submission pipeline's Turnstile screen | `"pipeline"` |
| Every guard refusal, a `createRateLimiter`'s included, as `security.<guard>.refused` | `"security"` |
| The error boundary's `Unhandled error` and `onError override threw` | `"app"` |
| The factors and flows `createAuthRequestServices` builds, unless given its `logger` option | `"auth"` |
| The schema monitor and client a `defineD1Binding` given no `logger` mounts, and `resolveD1Client` given no `client.logger` | `"storage/db"` |

Their records carry the request's bindings and reach the app's channels; the D1 client writes only at `warn` and above. Without
`createRequestLogger` each falls back to a console logger of its own, and the error boundary to `createApp`'s `logger`, which is how a throw before
`createRequestLogger` runs is still recorded.

**These take their logger from the options they are built with, and write to the console without one:** a `createD1Client` built by hand and
a KV store from `createKVStore` or `resolveKVStore`, each at `warn` and above, and an auth factor or flow constructed directly rather than through
`createAuthRequestServices`. The warning a `forge cf dev` build writes when it skips an absent rate-limit binding
([`SECURITY_HARDENING.md`][sh-4b] §4b) goes to the console and takes no logger.

There is no process-wide default channel to swap. Quieting and capturing these records in a test is `src/testing/README.md`'s.

---

## 4. Log levels by HTTP status

### 4a. Level mapping convention

`createRequestLogger` assigns each record a `LogLevel` from the handler's HTTP response status:

| Status range | Level | Meaning |
| --- | --- | --- |
| `< 400` | `info` | Successful requests |
| `4xx` | `warn` | Client errors — expected, not actionable by ops |
| `5xx` | `error` | Server errors — unexpected, ops-actionable |

This convention keeps alert noise low: 404s and 422s stay at `warn` and do not page on-call.

### 4b. Debug is not emitted by createRequestLogger

`debug` is available for explicit use through `createLogger`. `createRequestLogger` never assigns it, because its level comes entirely from the
status mapping in §4a.

<!-- rule:forge-log-no-debug-in-production --> Production's volume is the status mapping's alone, so a production channel config that admits
`debug` adds records no alert or reader asked for.

### 4c. Silencing and level allowlists

`LogLevel` has no `"silent"` member and `minLevel` has no "off" value, so without `withLevels` the only way to spell "log nothing" is structural —
`channels: () => []`, a different **shape** of config, and unreachable from a deployment variable: an env var can carry a value, not a channel list.

`withLevels(channel, levels)` closes that gap. It names the accepted set rather than a floor, and **an empty set is the configured form of "off"**,
which `parseLogLevels` reads from a deployment variable (`src/logging/README.md`).

These properties follow because `withLevels` is a **per-channel wrapper** rather than a logger-wide setting:

- **One sink can go quiet while another stays complete.** A test harness can silence the console stream — whose output is interleaved into a test
  runner's stdout — without losing the KV history that a failure investigation reads back. A logger-wide `minLevel` cannot express that, because it
  drops records before any channel sees them.
- **The wiring is identical in every environment; only the value differs.** Nothing is added to or removed from the channel list per environment, so
  there is no config shape that exists only locally and no drift for a deployment to reconcile.

`read` and `readEntry` pass through even when the allowlist is empty — writes are off, history stays readable.

**This argument does not reach `channels` itself, and `channels: (c) => LogChannel[]` is unchanged** — the one structural difference left in a
channel list turns on a **binding** (§2d), which no env var can carry. What each channel redacts is not a per-channel question at all (§2e).

---

## 5. Log viewer (logging/viewer)

### 5a. loadLogViewer — auth-gated response for every path

`loadLogViewer(c, options)` returns `Promise<Response>` for **every** path — it renders inside the loader rather than returning data for a view to
render. In order:

1. Evaluates the **required** `access` option first. A denial (`false`) returns `403 Forbidden` before the channel is touched; the literal
   `"allow-unauthenticated"` is the explicit, greppable opt-out for deliberately public (dev-only) mounts. A throwing `access` predicate propagates
   to the error boundary (fail closed).
2. For `?detail=<key>`, reads the full stored record via `channel.readEntry?.(key)` and returns the expanded detail `<tr>` fragment `Response`.
3. For a partial request (`isPartial`: an `HX-Request` whose `HX-Request-Type` is `partial`) carrying a `?cursor=`, returns the next page of
   rows. The rows are appended to the `<tbody>` and the load-more row is replaced out of band with the new cursor, so the rows already loaded
   survive. The "Load more" URL carries the active `?level=`/`?q=`, so the next page comes from the same filtered set.
4. For any other partial request, returns the `<tbody>` HTMX partial, filtered via `?level=` and `?q=`. An unrecognized `?level=` is dropped and the
   view renders unfiltered — the filter only narrows rows `access` has already permitted, so the fallback cannot widen exposure.
5. Otherwise, a boosted navigation and a history restore included, returns the viewer as a full document, rendered through the shell the app
   registered under the slot `{ mount: "logs", page: "logs", meta: { title: "Logs", robots: "noindex" } }` ([`ROUTING_AND_MIDDLEWARE.md`][ram-6]
   §6). The viewer takes no chrome options of its own, so a theme lives in one place for every mount.

**Every answer is `Cache-Control: no-store`**, the `403` included, so log rows come back neither off the back button nor out of a shared cache once
the admin signs out. The viewer pushes filter URLs into history, which makes a cached page the likely one to resurface.

**Auth by construction:** the record-rendering components are `@internal`, so records can never be rendered without first passing `access`. If the
channel has no `read` method, `loadLogViewer` renders an empty table rather than erroring.

**A single `loadLogViewer` call in a `definePage` loader is the entire mount.** Because a loader that returns a `Response` short-circuits rendering,
the page's `view` never executes — there is no HX-branch and no fragment call left for app code to get wrong.

### 5b. Why access and icon are required options

`LogViewerOptions` and `LogViewerAccess` are declared in `src/logging/viewer/types.ts`, which owns their fields and defaults.

The `channel` factory is called once per request, and §2a's prefix rule is what makes the viewer read the key space the logger writes to.

<!-- rule:forge-log-viewer-access --> Logs expose request paths, ids and error messages, so `access` is a required option rather than a default.

**`icon` is required**: the app injects its own bound `ForgeIcon<"chevron-down">` (from `@y-core/forge/ui/core`) so `logging/viewer` renders the
filter-bar chevron without owning an icon set. This is what makes `logging/viewer` a declared cross-namespace edge onto `ui/core` — see
[`NAMESPACES.md`][n-4b] §4b.

---

## 6. No-PII rule and structured fields

See [`BOUNDARIES.md`][b-4] §4 for the no-PII rule, the prohibited field classes, and the structured-fields-over-interpolation rule. The
default redaction policy that implements it, its consumer controls and its opt-out are §2e.

**Message-string scanning is not offered, and that is deliberate.** [`BOUNDARIES.md`][b-4b] §4b concedes that a value interpolated into a message
is unreachable by any redaction pass. A scanner would cost a regex over every message on the request path, corrupt the grep-friendly labels that
section exists to protect, both miss (`user at example dot com`) and over-hit, and — worst — imply that a dynamic message is covered. The control is
the call-site rule of `BOUNDARIES.md` §4b, and review. Hashing a value to correlate it without reading it is refused for a different reason. An
unkeyed digest of an email is reversible against a known user base, and a keyed one means `crypto.subtle`, which is async, while `dispatch` is
synchronous and every `Logger` method returns `void`. The answer of `BOUNDARIES.md` §4a is the one to use — log the opaque internal id the handler
already holds.

[b-4]: ../warden/canon/libs/BOUNDARIES.md#4-no-pii-in-logs
[b-4a]: ../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes
[b-4b]: ../warden/canon/libs/BOUNDARIES.md#4b-structured-fields-over-string-interpolation
[b-5]: ../warden/canon/libs/BOUNDARIES.md#5-security-dependencies-fail-closed
[logging-readme-channels]: ../src/logging/README.md#sending-records-to-more-than-one-place
[n-4b]: ./NAMESPACES.md#4b-integration-namespace-rules
[ram-3e]: ./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-6]: ./ROUTING_AND_MIDDLEWARE.md#6-the-page-shell
[sb-5]: ./STORAGE_BINDINGS.md#5-storage-degrades-when-bindings-are-absent
[sb-5a]: ./STORAGE_BINDINGS.md#5a-absent-bindings-in-local-dev
[sh-4b]: ./SECURITY_HARDENING.md#4b-a-missing-binding-under-forge-cf-dev
[sh-5b]: ./SECURITY_HARDENING.md#5b-logs-correlate-through-the-request-id
