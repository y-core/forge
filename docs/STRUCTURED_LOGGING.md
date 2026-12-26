---
title: Structured Logging
description: "The logging namespace: channels and their composable wrappers, the request logger, KV persistence, the log viewer, and the default redaction policy."
audience: consumer
defers:
  - src/logging/README.md
  - docs/ROUTING_AND_MIDDLEWARE.md
  - docs/SECURITY_HARDENING.md
  - docs/STORAGE_BINDINGS.md
  - warden/canon/libs/BOUNDARIES.md
---

# Structured logging

## 2. Log channels write and read entries

### 2a. LogChannel object interface

`LogChannel` is an object with a required `write` and an optional `read`; the viewer renders an empty table for a channel with no `read`. A channel
reads and writes under the one prefix it was built with.

**`readEntry` refuses a key outside that prefix.** The key comes from the viewer's `?detail=` parameter, so the caller chooses it. A viewer on a
shared KV namespace would otherwise read every key in it behind only the `access` check.

### 2d. Channel selection by environment

The channel list is a function of the request context, so it falls back to console-only when `LOGS_KV` is absent, as
[`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#5a-absent-bindings-in-local-dev) §5a has an app handle an absent binding. The code is the logging
README's [Sending records to more than one place](../src/logging/README.md#sending-records-to-more-than-one-place).

### 2e. Redaction is logger-wide and on by default

<!-- rule:forge-logging-redact-by-default --> Redaction is not a per-channel question. Every channel, a logger forge builds internally included,
receives the same already-redacted record, so a console stream is never dirtier than the KV store beside it. That is what
[`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes) §4a requires when it bans its field classes on any channel.

**The match over-captures on purpose.** A long stem matches as a substring of the normalized key, and a short one only as a whole key segment, so
`sig` does not take `design`. A missed field leaks silently, and a masked field a reader wanted fails loudly, which is the direction
[`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#5-security-dependencies-fail-closed) §5 chooses. `allow` pays for the over-capture. The default
set is `src/logging/redact.ts`'s, and `redact.test.ts` and `log-key.test.ts` pin the matching and each deliberate absence.

**The mask is a fixed literal, never derived from its value**, because a mask sized to its value leaks a password's length. `also` and `allow` take
bare key stems, not dotted paths: `data` is a flat merge of bindings and call-site data, so one field class arrives at several depths.

**forge spells its own record fields so an application's `also` cannot collide with them.** A stem matches at every depth, so a field forge invents
takes a name an application would not log. The names are `thrown` for a serialized error, `refusal` and `refusedBy` for a refusal, `cause` for a
skipped or over-budget record, and `routePattern`. The rule covers fields forge invents, not the request's own words: `createRequestLogger` keeps
`method`, `path`, `status` and `duration`, and an application that masks `path` reads `routePattern` instead.

**The opt-out is one greppable literal**, `redact: "allow-unredacted-logs"`, not an `"off"` member of `mode`. A security relaxation never shares an
option with a choice between two safe behaviors.

`withRedaction(channel, redact)` runs after the logger-wide floor, so it can hold one sink to a stricter standard and cannot loosen any. A
`createKvLogChannel` strips every `stack` from its copy unless `persistStack` is set.

<!-- rule:forge-log-persist-stack-short --> A stack persisted to KV lives as long as the retention window does, so only a namespace that expires
quickly is a safe home for one.

### 2f. Channel write failures and flush's error contract

<!-- rule:forge-logging-never-fails-work --> `createRequestLogger` flushes inside a `finally`, and a `finally` that throws replaces whatever was
propagating. A rejecting flush could therefore discard a successful response or mask the handler error being rethrown, so a failed write is absorbed
per channel, a synchronous throw included.

**`onChannelError` is the only observer of a failed write**, and of a failed redaction. With no hook, the logger writes one structured
`console.error` line, so a `LOGS_KV` outage shows in `wrangler tail` with no configuration. A failed redaction is reported there by its error type
alone, because its message and stack can quote the value the pass could not mask. The hook is attached at dispatch, so it also sees a write evicted
from the capped pending buffer, which `flush` never awaits. The cap trades that unawaited write for bounded memory on the request path;
`logger.test.ts` pins it.

### 2g. Log ordering — newest first by inverted key

<!-- rule:forge-log-newest-first --> KV lists keys in lexicographic order with no reverse option, so the order is a property of the key, not of the
reader. `createKvLogChannel` writes an inverted, fixed-width timestamp segment, and `kv-channel.test.ts` pins its form and its clamps.

**`read` filters the page it listed, never the whole store.** A paging loop would issue an unbounded number of billed `kv.list` subrequests in one
invocation, and `complete` would match no single call. An empty filtered page is therefore not an empty result, and the viewer says so.

### 2h. One value, one meaning across sinks

**Every channel receives one JSON-stable clone, built before the fan-out, and no channel receives a live instance.** The console stream is checked
in a local test and the KV record days later, so a shape that differs between them is a shape nobody checks. The one exception is
`"allow-unredacted-logs"`: with the pass off, no clone is built, and a third-party channel receives `data` as logged.

**A value's own `toJSON` decides its logged form**, so a domain object whose `toJSON` drops its secret drops it from every channel. A BigInt is
logged as its digits in a string, because `JSON.stringify` throws on one and would lose the whole record.

**A `URL` narrows to `origin + pathname`, and a string under a URL-named key is cut at its first `?` or `#`.** `URL.prototype.toJSON` returns the
full href, which would put a `?token=` magic link into the KV retention window; `BOUNDARIES.md` §4a bans that credential on the console too.
`log-value.test.ts` pins which keys and strings narrow.

## 3. `createRequestLogger` logs each request

### 3c. Ordering: createRequestIdMiddleware before createRequestLogger

<!-- rule:forge-request-id-before-logger --> Otherwise the `bindings` callback finds no id and every record carries none. `applyMiddlewareChain`
produces that order ([`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder) §3e).

### 3d. Forge's own records follow the request logger

These writers log to the context's request logger, resolved when they log, with `data.source` naming the writer:

| Writer | `data.source` |
| --- | --- |
| `definePage` | `"page"` |
| `defineAction` | `"action"` |
| The submission pipeline's Turnstile screen | `"pipeline"` |
| Every guard refusal, as `security.<guard>.refused` | `"security"` |
| The error boundary's `Unhandled error` and `onError override threw` | `"app"` |
| The factors and flows `createAuthRequestServices` builds, unless given its `logger` option | `"auth"` |
| The schema monitor and client a `defineD1Binding` given no `logger` mounts, and `resolveD1Client` given no `client.logger` | `"storage/db"` |

Without `createRequestLogger`, each falls back to a console logger of its own, and the error boundary to `createApp`'s `logger`, so a throw before
the chain runs is still recorded. A hand-built `createD1Client`, a KV store and an auth factor built directly take their logger from their own
options. There is no process-wide default channel to swap; capturing these records in a test is `src/testing/README.md`'s.

## 4. Log levels by HTTP status

### 4a. Level mapping convention

`createRequestLogger` takes each record's level from the response status: `info` below `400`, `warn` for a 4xx and `error` for a 5xx. A 4xx is
expected and not actionable by operations, so a `404` or a `422` does not page anyone. It never assigns `debug`.

**A route closed for maintenance is the one exception: its `503` is a `warn`**, because an operator planned it.

<!-- rule:forge-log-no-debug-in-production --> Production's volume is the status mapping's alone, so a production channel config that admits `debug`
adds records no alert or reader asked for.

### 4c. Silencing and level allowlists

`LogLevel` has no `"silent"` member, because a deployment variable carries a value, not a channel list. `withLevels(channel, levels)` names the
accepted set, and an empty set is the configured form of "off", which `parseLogLevels` reads from a variable.

`withLevels` wraps one channel rather than the logger, so one sink can go quiet while another stays complete. A test can silence the console and
keep the KV history a failure investigation reads back. The wiring is the same in every environment, and only the value differs. `read` and
`readEntry` still pass through an empty allowlist.

## 5. Log viewer (logging/viewer)

### 5a. loadLogViewer — auth-gated response for every path

`loadLogViewer(c, options)` answers every path with a `Response`, so one call in a `definePage` loader is the whole mount, and no view code is left
to get wrong. `access` runs first, and a throwing predicate reaches the error boundary, which fails closed. The record components are `@internal`,
so no record renders without passing `access`. `route.test.tsx` pins the order of the rest.

**Every answer is `Cache-Control: no-store`**, the `403` included. The viewer pushes filter URLs into history, so a cached page is the likely one to
resurface off the back button after the admin signs out.

### 5b. Why access and icon are required options

<!-- rule:forge-log-viewer-access --> Logs expose request paths, ids and error messages, so `access` is a required option rather than a default.

`icon` is required so `logging/viewer` renders its chevron without owning an icon set. That injected icon is its declared edge onto `ui/core`
([`NAMESPACES.md`](./NAMESPACES.md#4b-integration-namespace-rules) §4b).

## 6. No-PII rule and structured fields

The no-PII rule is [`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#4-no-pii-in-logs) §4's; its default implementation is §2e.

**forge scans no message string.** [`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#4b-structured-fields-over-string-interpolation) §4b concedes
that an interpolated value is out of reach of any redaction pass. A scanner would both miss and over-hit, and imply that a dynamic message is
covered. **forge hashes no value either:** an unkeyed digest of an email is reversible against a known user base, and a keyed one needs async
`crypto.subtle` where `dispatch` is synchronous. Log the opaque internal id the handler already holds.
