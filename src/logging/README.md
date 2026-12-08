---
title: Structured Channel-Based Logging
description: "Fans each log record out to one or more channels, with request-logging middleware and an optional viewer for persisted logs."
audience: consumer
---

# `@y-core/forge/logging`

A log line on Workers is only useful if something kept it. This namespace gives you a structured record, a set of **channels** to fan it out to —
`console` for a `wrangler tail`, KV for anything you want to read back tomorrow — and a middleware that records every request without you writing
the call.

```ts
import { createConsoleChannel, createLogger } from "@y-core/forge/logging";
```

---

## Getting started

`createLogger` returns a logger with one method per level — `debug`, `info`, `warn`, `error` — each taking a static message and an optional field
bag. Its first argument, the prefix, labels every record the logger writes.

```ts
import { createConsoleChannel, createLogger } from "@y-core/forge/logging";

const log = createLogger("billing", {
  channels: [createConsoleChannel()],
  bindings: { region: "weur" }, // merged into every record
});

log.info("invoice issued", { invoiceId: "inv_1" });
log.warn("retrying webhook", { attempt: 2 });

await log.flush(); // settle the writes already started
```

Every record carries `level`, `prefix`, `message`, an ISO `timestamp`, and whatever `data` you passed merged over the logger's `bindings`. Keep the
message a static, greppable label and put the variable part in fields ([`BOUNDARIES.md`][b-4] §4).

`child(bindings)` clones a logger with extra fields, sharing its channels and its pending-write queue. This is how per-request context travels:

```ts
const requestLog = log.child({ requestId: "req_abc" });
requestLog.info("handler entered"); // record.data carries requestId
```

An asynchronous channel write does not block the call; `flush()` awaits what the logger is holding.

---

## Sending records to more than one place

A logger writes to every channel in its list, and neither waits for the other. The usual production pair is console plus KV: the console stream is
what you watch live, the KV stream what you read back.

Resolve the list from the request context so a missing binding degrades instead of throwing — locally, without `wrangler`, `LOGS_KV` is unbound.
[`STRUCTURED_LOGGING.md`][sl-2d] §2d rules on that fallback:

```ts
import { createConsoleChannel, createKvLogChannel, createRequestLogger } from "@y-core/forge/logging";

createRequestLogger<AppEnv>({
  channels: (c) => (c.env.LOGS_KV ? [createConsoleChannel(), createKvLogChannel(c.env.LOGS_KV)] : [createConsoleChannel()]),
});
```

`createConsoleChannel()` is write-only: one JSON line per record, with `level`, `prefix`, `message` and `timestamp` winning over anything of the
same name in your `data`, so a caller cannot forge them. `createKvLogChannel` is read/write — the same object the log viewer reads back through.

---

## Persisting logs to KV

`createKvLogChannel` persists each record under a time-ordered key, newest first. The key format and what a purge deletes are
[`STRUCTURED_LOGGING.md`][sl-2g] §2g's.

```ts
import { createKvLogChannel } from "@y-core/forge/logging";

const channel = createKvLogChannel(c.env.LOGS_KV, { prefix: "app-logs", maxLogs: 1000 });
```

The options are two independent decisions.

**How long an entry may live.** `defaultTtl` is a hard per-entry expiry — the backstop, always enforced. `maxLogs` is a soft cap on how many entries
you want to keep around; the channel trims towards it on a small, random fraction of writes (`purgeProbability`), and only once the stored count
passes `highWater`. Raising `maxLogs` buys history at the cost of a longer listing per sweep; lowering `defaultTtl` is the only change that
_guarantees_ an entry is gone.

**Which key space it is.** `prefix` is captured once and used for **both** write and read, so a channel built with `prefix: "app-logs"` never reads
the default space. Apps that share one KV namespace and one prefix share one key space: each lists the others' records, and a
purge trims them all.

`persistStack` is the one option whose default reverses what you might expect: it is `false`, so `stack` is stripped from a _clone_ of `record.data`
before the put — a stack embeds argument values and file paths, and a persisted log outlives a console line. Your record is untouched, so the
console still shows the full stack. Set `persistStack: true` only for a short-retention debug namespace ([`STRUCTURED_LOGGING.md`][sl-2e] §2e).

The defaults for all of these live in `src/logging/kv-channel.ts`.

---

## Controlling how much each channel keeps

Cut the stream at the logger or at a single channel; the two places answer different questions.

**`minLevel` on the logger** drops a record before any channel sees it. Children inherit it. Use it when the record should not exist at all.

**A wrapper on one channel** lets the same record reach one sink and not another. Use it when the console should stay verbose while KV stays cheap:

```ts
import { createConsoleChannel, createKvLogChannel, withMinLevel } from "@y-core/forge/logging";

const channels = [createConsoleChannel(), withMinLevel(createKvLogChannel(c.env.LOGS_KV), "warn")];
```

`withMinLevel` names a floor. `withLevels` names the set outright, which buys two things a floor cannot express — a
non-contiguous selection, and silence from an empty array. Why "off" is a _value_ here rather than a different config shape is
[`STRUCTURED_LOGGING.md`][sl-4c] §4c's.

```ts
import { createConsoleChannel, createKvLogChannel, LOG_LEVELS, parseLogLevels, withLevels } from "@y-core/forge/logging";

// Failures only on the console; the KV history stays complete.
const channels = [withLevels(createConsoleChannel(), ["warn", "error"]), createKvLogChannel(c.env.LOGS_KV)];

// LOG_LEVEL="warn,error" → failures only; "none" → silent; unset or unrecognized → the fallback.
const fromEnv = [withLevels(createConsoleChannel(), parseLogLevels(c.env.LOG_LEVEL, LOG_LEVELS))];
```

`parseLogLevel` is the single-level form, for a `minLevel` driven by a `LOG_LEVEL` variable. Both parsers are case-insensitive and
fall back rather than failing, so a typo degrades to the configured default instead of to silence.

Both wrappers pass `read` and `readEntry` through untouched — writes go quiet, history stays readable.

---

## Logging every request

`createRequestLogger(options)` gives every request its own child logger and one summary record, flushing through `executionCtx.waitUntil` so the
response is never held up. Handlers read the logger back with `requestLog`.

Register `createRequestIdMiddleware()` **before** it, or the `bindings` callback has no id to read ([`STRUCTURED_LOGGING.md`][sl-3c] §3c):

```ts
import { createConsoleChannel, parseLogLevel, requestLog, createRequestLogger } from "@y-core/forge/logging";
import { createController, get, route } from "@y-core/forge/router";
import { createRequestIdMiddleware, requestIdCtx } from "@y-core/forge/security";

app.use("*", createRequestIdMiddleware());
app.use(
  "*",
  createRequestLogger<AppEnv>({
    channels: () => [createConsoleChannel()], // or the per-request list from "Sending records to more than one place"
    bindings: (c) => ({ requestId: requestIdCtx.getOptional(c) }),
    minLevel: (c) => parseLogLevel(c.env.LOG_LEVEL, "info"),
  }),
);

const routes = route({ orders: get("/orders") });
app.map(
  routes,
  createController(routes, {
    actions: {
      orders: (c) => {
        const log = requestLog.get(c);
        log.info("listing orders", { count: 12 });
        return Response.json([]);
      },
    },
  }),
);
```

The summary record's message is the static label `request.completed`, or `request.failed` when a throw escaped `next()`. It carries `method`, `path`
(no query string), `routePattern`, `status` and `duration` in milliseconds, plus your `bindings`. Its level comes from the response status, so 404s
and 422s do not page anyone; the mapping is [`STRUCTURED_LOGGING.md`][sl-4a] §4a's.

`prefix` defaults to `"request"` if you do not set one, and `minLevel` may be a level or a per-request function of the context.

**A 500 persists as two correlated records.** The summary shows `status: 500` and no error detail; the app's error boundary publishes the detail
separately on the same per-request logger, as an `error` record with the message `Unhandled error` carrying the serialized error under
`data.thrown`. Nothing deduplicates the pair — `message === "Unhandled error"` tells them apart.

**Forge's own handler records ride the same logger.** `definePage`, `defineAction`, the Turnstile screen and `createRateLimiter` look up the request
logger when they log and tag each record with `data.source`. Without `createRequestLogger` they write to the console
([`STRUCTURED_LOGGING.md`][sl-3d] §3d).

**To log requests without the ids in their URLs, mask `path` and read `routePattern`.** `routePattern` is the pattern of the route the request
matched — `"/orders/:id"` where `path` is `/orders/8c1e…` — even when a guard refused it, and `null` when no route matches the URL and method: a 404
or a 405.

```ts
import { createConsoleChannel, defineLogRedaction, createRequestLogger } from "@y-core/forge/logging";

createRequestLogger<AppEnv>({
  channels: () => [createConsoleChannel()],
  redact: defineLogRedaction({ also: ["path"] }),
});
```

Why forge keeps `path` and spells the pattern field that way is [`STRUCTURED_LOGGING.md`][sl-2e] §2e's.

---

## Logging a caught error

`serializeError(err)` turns any thrown value — including a thrown string, number or `null` — into a JSON-safe `{ type, detail, stack? }`. It never
throws, so it is safe directly on a `catch` binding:

```ts
import { serializeError } from "@y-core/forge/logging";

try {
  await risky();
} catch (err) {
  log.error("import: parse failed", { error: serializeError(err) });
  throw err;
}
```

---

## Keeping sensitive data out of logs

The field classes that are kept out of every record, and why console output counts as a retained log exactly as KV does, are
[`BOUNDARIES.md`][b-4] §4's. **You get most of it by writing nothing.**

**Every logger redacts every record, on every channel, with no configuration.** A long stem matches by normalized substring — lowercased, `_` and
`-` dropped — so `email`, `emailAddress`, `user_email` and a nested `user.email` are all masked, at any depth, inside arrays and `Map`s too. The
masked value becomes the fixed literal `"[redacted]"`, never a length-preserving one.

**A short stem matches only a whole key segment.** A stem of three characters or fewer, or `auth` or `key`, takes this rule. The key is split at
camelCase humps, acronym runs, digit boundaries and any non-alphanumeric character, and an acronym run before a lowercase letter also counts whole;
a segment that is a stem plus a plural `s` matches it. So `ip` takes `clientIp`, `cf-connecting-ip`, `IPAddress` and `clientIPv4` but not `zip`, and
`pin` leaves `pinnedAt`.

**Your `also` and `allow` stems follow the same rules, judged on how you spell them.** A stem that is itself one segment matches by segment, and one
that spans several (`x-id`, `dOB`) or is `otp` matches by substring.

**The default set is `BUILT_IN_STEMS` in `src/logging/redact.ts`, and it does not cover the whole of §4a.** A bare `name` and a bare `message` are
deliberately absent ([`STRUCTURED_LOGGING.md`][sl-2e] §2e), so an application whose own fields are spelled that way adds them through `also`. Doing
so is safe for error records: `serializeError` emits `type` and `detail`, and forge files a serialized error under `thrown`, a refusal's reason and
guard under `refusal` and `refusedBy`, and a skip's or budget warning's why under `cause`, so no forge record field collides with `name` or
`message` — nor with an application's own `error`, `reason` or `guard`.

The controls that adjust it are both bare key stems:

```ts
import { createLogger, defineLogRedaction } from "@y-core/forge/logging";

const log = createLogger("billing", {
  // `also` adds a stem; `allow` keeps one the default set would have taken, and wins over both.
  redact: defineLogRedaction({ also: ["invoice"], allow: ["tokenCount"] }),
});
```

The default set over-captures on purpose — `tokenCount` and `emailVerifiedAt` are masked — and `allow` is the hatch for the ones you miss.
`mode: "remove"` drops the key instead of masking it, at the cost of the signal that something was suppressed.
`redact: "allow-unredacted-logs"` turns the pass off for the whole logger, and is spelled that way so it is greppable in review.

**If the redaction itself fails, you lose the fields and keep the line.** A getter that throws, a `toJSON` that throws, or a structure too deep to
walk is reported through `onChannelError`, and the record is written with its `data` replaced by `{ redactionFailed: true }` — the exported
`LOG_REDACTION_FAILED`. Your logging call never throws, and a half-redacted payload is never written.

**`withRedaction(channel, redact)` can only tighten.** It runs after the logger-wide pass, on a record whose masked values are already gone, so it
cannot put one back — use it to hold one sink to a stricter standard than the rest:

```ts
import { createConsoleChannel, createKvLogChannel, withRedaction } from "@y-core/forge/logging";

// Both channels are already redacted; KV additionally keeps no request path.
const channels = [
  createConsoleChannel(),
  withRedaction(createKvLogChannel(c.env.LOGS_KV), (r) => (r.data ? { ...r, data: { ...r.data, path: undefined } } : r)),
];
```

**`createKvLogChannel` strips stacks by default**, independently of any wrapper ([Persisting logs to KV][kv-section]).

The call-site half is yours, and it is the one no wrapper can fix — a value interpolated into the message is inside an opaque string no redaction
pass can reach into:

```ts
function reportFailure(err: Error, userId: string, requestId: string) {
  // BAD — the id is now part of the message
  log.error(`process failed for ${userId}: ${err.message}`);

  // GOOD — static label, variable data in fields
  log.error("contact: process failed", { requestId, error: err.message });
}
```

---

## Knowing when a log write failed

`flush()` **never rejects**, and that is deliberate: logging describes work, so it never fails the work it describes. The consequence is that
`onChannelError` is the only thing that ever sees a failed write — the full contract is [`STRUCTURED_LOGGING.md`][sl-2f] §2f's.

A default hook is built in. With no hook configured, a failed write prints a single structured `console.error` line, so a `LOGS_KV` outage shows up
in `wrangler tail` with no setup at all. Pass a hook when you want it somewhere else — a counter, a health route, an alerting channel:

```ts
import { createConsoleChannel, createLogger, createKvLogChannel, serializeError } from "@y-core/forge/logging";

let droppedWrites = 0;

const log = createLogger("billing", {
  channels: [createConsoleChannel(), createKvLogChannel(c.env.LOGS_KV)],
  onChannelError: (error) => {
    droppedWrites++;
    console.error(JSON.stringify({ event: "log_write_failed", error: serializeError(error) }));
  },
});
```

`createRequestLogger` takes the same option and threads it into the per-request logger. A hook that throws is swallowed, so reporting a logging
failure cannot become a second failure on the request path.

---

## Mounting the log viewer

A single call to `loadLogViewer` in a `definePage` loader is the entire mount — a loader returning a `Response` short-circuits rendering, so the
`view` never runs:

```ts
import { createHandlerFactory } from "@y-core/forge/app";
import { createKvLogChannel } from "@y-core/forge/logging";
import { loadLogViewer } from "@y-core/forge/logging/viewer";
import { sessionCtx } from "@y-core/forge/session";

import { routes } from "./routes"; // logs: get("/admin/logs")
import { chevronDownIcon } from "./ui/icons";

const { definePage } = createHandlerFactory<AppEnv, AppConfig>();

export const logsPage = definePage(routes.logs, {
  loader: (c) =>
    loadLogViewer(c, {
      channel: (cc) => createKvLogChannel(cc.env.LOGS_KV!),
      access: (cc) => isAdmin(sessionCtx.getOptional(cc)), // required — 403 when false
      icon: chevronDownIcon, // required — your own ForgeIcon<"chevron-down">
      basePath: "/admin/logs",
    }),
  // Unreachable: the loader always returns a Response.
  view: () => new Response(null, { status: 404 }),
});
```

`access` and `icon` are required rather than defaulted, for the reasons [`STRUCTURED_LOGGING.md`][sl-5b] §5b gives; a deliberately public mount opts
out with the greppable literal `"allow-unauthenticated"`. `basePath` is the URL the viewer is mounted at, and what its own HTMX requests target.

The loader answers every path itself — the page, the filtered `<tbody>`, the next page of rows, the expanded detail row — in the order
[`STRUCTURED_LOGGING.md`][sl-5a] §5a sets out, each marked `Cache-Control: no-store`. A channel with no `read` renders an empty table rather than
an error, and a `read` that _rejects_ is drawn in place as an alert with a retry, the reason withheld because a channel error can name a binding or
a key prefix.

The viewer renders into the shell you registered with `createApp({ shell })` ([`ROUTING_AND_MIDDLEWARE.md`][ram-6] §6) and builds no document of its
own, so it sits inside your nav and your theme. Its root is a `<div>`: the shell supplies the `<main>` landmark around it, and the skip link's
target with it. With no shell registered it renders bare and unstyled.

The table fills the viewport instead of growing the page only when the shell's content is a direct child of a flex column that goes _definite_:

```html
<body class="flex min-h-dvh flex-col has-[[data-fill-viewport]]:h-dvh has-[[data-fill-viewport]]:overflow-hidden"></body>
```

A `<main>` between the body and the viewer is an item of that column and a column itself, as `<main class="flex min-h-0 flex-1 flex-col">`.
`min-h-dvh` alone is not enough — an indefinite column takes its height from its content, so a long table grows the document. Any other layout still
renders correctly; the table falls back to a `max-h-dvh` box.

The viewer's markup is Tailwind-classed and `forge.css` does not scan it. Import the namespace's `@source` lines in your own stylesheet with
`@import "@y-core/forge/logging/sources.css";`. Without them every class renders unstyled.

A failed request's alert is spoken through `announce()`. It reaches a screen reader only when **the shell renders `<Announcer />` from
`@y-core/forge/ui/core`** and the client entry imports `@y-core/forge/ui/client/htmx` and `@y-core/forge/ui/core/client` before `resume()`.
Without them the alert still renders and says nothing.

---

## Writing your own channel

A channel is an object, not a function. `write` is the only required member; implement `read` and `readEntry` when there is a store behind it and
you want the viewer to show it. The full contract is [`STRUCTURED_LOGGING.md`][sl-2a] §2a's.

**The `record.data` you receive is already redacted and already a JSON-stable clone** — never the caller's live object, in the forms
[`STRUCTURED_LOGGING.md`][sl-2h] §2h gives each value. Do not write a channel that expects a live instance. Do not mutate what you are handed:
every channel gets the same object.

```ts
import type { LogChannel } from "@y-core/forge/logging";

const channel: LogChannel = {
  write(record) {
    return fetch(SINK, { method: "POST", body: JSON.stringify(record) }).then(() => undefined);
  },
};
```

**Return a promise that covers every operation the write started**, maintenance included. `flush()` awaits that promise and nothing else, so an
operation left outside it can be canceled when the isolate suspends. A rejection reaches `onChannelError` as a failed write, which is how
`createKvLogChannel` reports a failed purge.

`LogRow`, `LogQuery` and `LogReadResult` describe the read side and are exported from `@y-core/forge/logging`, not from `logging/viewer`. A read
lists a page, applies `level` and `q` to that page, and returns `complete` plus a `cursor` when more remain.

---

## Gotchas

**A filtered read can come back short, or empty, with matches still ahead.** Filtering happens per listed page, not across the store, so a narrow
`level` or `q` may match nothing on page one. Follow the cursor. The viewer's empty state says this rather than claiming there were no
matches.

**`flush()` settles the writes already started — it is not a barrier.** Anything dispatched after it belongs to the next flush. It covers at most
the newest 1,000 pending writes; an older one is evicted, still runs and still reports a failure to `onChannelError`, but nothing holds the
isolate open for it ([`STRUCTURED_LOGGING.md`][sl-2f] §2f).

**A selected purge is inside the `write` promise, not detached**, so `flush()` and `waitUntil()` hold the isolate open until the sweep finishes. On
the small fraction of writes that trigger one, that window covers a `list` and a series of delete batches, post-response under `waitUntil`. A
purge that fails rejects that write — a failed delete only once every batch has run — so it reaches `onChannelError` rather than vanishing.

**A value's own `toJSON` decides its logged form, on every channel.** Give a domain object a `toJSON` that drops its secret, and what you verified
on the console is what persists. A `URL` is the exception: it logs as `origin + pathname`, so log a query parameter you need as its own named field.
A URL string under a `url`, `href`, `location`, `referer` or `referrer` key segment, or its plural, logs the same way when it parses as an absolute
URL; one with a leading `/` or `\` keeps only its path, or `//host` plus the path, and each string in an array under such a key narrows too. Both
narrow on every channel while redaction is on, but under `allow-unredacted-logs` only on the console and `createKvLogChannel`; a third-party channel
then receives the value as logged ([`STRUCTURED_LOGGING.md`][sl-2h] §2h).

**Row metadata is bounded by KV's limit, not by your message.** A long message is truncated, then the prefix, then the request id is dropped — the
list view degrades, the full record in the value does not.

**`readEntry` refuses a key outside the channel's prefix** and returns `null` for it ([`STRUCTURED_LOGGING.md`][sl-2a] §2a).

---

## See also

- [`docs/STRUCTURED_LOGGING.md`][sl] — the rulings behind channels, flushing, `createRequestLogger` and the viewer
- [`BOUNDARIES.md`][b-4] §4 — the no-PII rule, the prohibited field classes, and structured fields over interpolation
- [`docs/ROUTING_AND_MIDDLEWARE.md`][ram-6] §6 — the shell the viewer renders into

[b-4]: ../../warden/canon/libs/BOUNDARIES.md#4-no-pii-in-logs
[kv-section]: #persisting-logs-to-kv
[ram-6]: ../../docs/ROUTING_AND_MIDDLEWARE.md#6-the-page-shell
[sl]: ../../docs/STRUCTURED_LOGGING.md
[sl-2a]: ../../docs/STRUCTURED_LOGGING.md#2a-logchannel-object-interface
[sl-2d]: ../../docs/STRUCTURED_LOGGING.md#2d-channel-selection-by-environment
[sl-2e]: ../../docs/STRUCTURED_LOGGING.md#2e-redaction-is-logger-wide-and-on-by-default
[sl-2f]: ../../docs/STRUCTURED_LOGGING.md#2f-channel-write-failures-and-flushs-error-contract
[sl-2g]: ../../docs/STRUCTURED_LOGGING.md#2g-log-ordering--newest-first-by-inverted-key
[sl-2h]: ../../docs/STRUCTURED_LOGGING.md#2h-one-value-one-meaning-across-sinks
[sl-3c]: ../../docs/STRUCTURED_LOGGING.md#3c-ordering-createrequestidmiddleware-before-createrequestlogger
[sl-3d]: ../../docs/STRUCTURED_LOGGING.md#3d-forges-own-records-follow-the-request-logger
[sl-4a]: ../../docs/STRUCTURED_LOGGING.md#4a-level-mapping-convention
[sl-4c]: ../../docs/STRUCTURED_LOGGING.md#4c-silencing-and-level-allowlists
[sl-5a]: ../../docs/STRUCTURED_LOGGING.md#5a-loadlogviewer--auth-gated-response-for-every-path
[sl-5b]: ../../docs/STRUCTURED_LOGGING.md#5b-why-access-and-icon-are-required-options
