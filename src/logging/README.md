---
title: Structured Channel-Based Logging
description: "Fans each log record out to one or more channels, with request-logging middleware and an optional viewer for persisted logs."
audience: consumer
---

# `@y-core/forge/logging`

Use this subpath to write structured log records to one or more channels, such as the console and KV, and to log every request.

```ts
import { createConsoleChannel, createLogger } from "@y-core/forge/logging";
```

## Getting started

`createLogger(prefix, options)` returns a logger with `debug`, `info`, `warn` and `error`, each taking a static message and an optional field bag.

```ts
import { createConsoleChannel, createLogger } from "@y-core/forge/logging";

const log = createLogger("billing", { channels: [createConsoleChannel()], bindings: { service: "checkout" } });
log.info("invoice issued", { invoiceId: "inv_1" }); // log.child({ requestId }) adds fields; await log.flush() settles writes
```

Keep the message a static label, and put the variable part in fields ([`BOUNDARIES.md`](../../warden/canon/libs/BOUNDARIES.md#4-no-pii-in-logs) §4).

## Sending records to more than one place

A logger writes to every channel in its list. Resolve the list per request, so an unbound `LOGS_KV` falls back to the console:

```ts
import { createConsoleChannel, createKvLogChannel, createRequestLogger } from "@y-core/forge/logging";

createRequestLogger<AppEnv>({
  channels: (c) => (c.env.LOGS_KV ? [createConsoleChannel(), createKvLogChannel(c.env.LOGS_KV)] : [createConsoleChannel()]),
});
```

## Persisting logs to KV

`createKvLogChannel(namespace, { prefix, maxLogs, defaultTtl, persistStack })` stores records newest first for the viewer to read. `defaultTtl`,
`maxLogs` and `persistStack` (default `false`) are on `KvLogChannelOptions`. Apps that share a namespace and a `prefix` share one key space, purges
included.

## Controlling how much each channel keeps

`minLevel` on the logger drops a record before any channel sees it. A wrapper on one channel lets the record reach one sink and not another:

```ts
import { createConsoleChannel, createKvLogChannel, withMinLevel } from "@y-core/forge/logging";

const channels = [createConsoleChannel(), withMinLevel(createKvLogChannel(c.env.LOGS_KV), "warn")];
```

`withLevels(channel, levels)` takes a set instead, and `parseLogLevels(c.env.LOG_LEVEL, LOG_LEVELS)` reads one from a variable (`"none"` silences).

## Logging every request

`createRequestLogger` gives each request a child logger, read back with `requestLog`, and writes one summary record. Register
`createRequestIdMiddleware()` before it, so `bindings` has an id to read:

```ts
import { createConsoleChannel, createRequestLogger, parseLogLevel, requestLog } from "@y-core/forge/logging";
import { createRequestIdMiddleware, requestIdCtx } from "@y-core/forge/security";

app.use("*", createRequestIdMiddleware());
app.use(
  "*",
  createRequestLogger<AppEnv>({
    channels: () => [createConsoleChannel()],
    bindings: (c) => ({ requestId: requestIdCtx.getOptional(c) }),
    minLevel: (c) => parseLogLevel(c.env.LOG_LEVEL, "info"),
  }),
);
requestLog.get(c).info("listing orders", { count: 12 }); // in a handler
```

The summary is `request.completed`, at the level [`STRUCTURED_LOGGING.md`](../../docs/STRUCTURED_LOGGING.md#4a-level-mapping-convention) §4a gives
its status, or `request.failed` when a throw escaped. `request-logger.test.ts` pins its fields.

To log requests without the ids in their URLs, pass `redact: defineLogRedaction({ also: ["path"] })` and read `routePattern`, which is `null` on a
404 or 405.

## Logging a caught error

`serializeError(err)` turns any thrown value into a JSON-safe `{ type, detail, stack? }` and never throws:
`log.error("import failed", { error: serializeError(err) })`.

## Keeping sensitive data out of logs

Every logger redacts every record on every channel by default: a key that matches a stem of the default set, at any depth, logs as `"[redacted]"`.
`src/logging/redact.ts` holds the set. A bare `name` or `message` is not in it.

To read `x-forwarded-host` or `x-forwarded-proto`, which are masked by default, name them in `allow`.

```ts
import { createLogger, defineLogRedaction } from "@y-core/forge/logging";

const log = createLogger("billing", { redact: defineLogRedaction({ also: ["invoice"], allow: ["tokenCount"] }) }); // allow wins
```

`mode: "remove"` drops the key instead of masking it, and `redact: "allow-unredacted-logs"` turns redaction off. If redaction fails, the record is
written with `data` replaced by `LOG_REDACTION_FAILED`. `withRedaction(channel, redact)` adds a stricter pass to one channel.

## Knowing when a log write failed

`flush()` never rejects, so pass `onChannelError: (error) => …` to `createLogger` or `createRequestLogger` to see a failed write. With no hook, a
failure prints one `console.error` line.

## Mounting the log viewer

Call `loadLogViewer` in a `definePage` loader. It answers every viewer path itself, so the `view` never runs:

```ts
import { createKvLogChannel } from "@y-core/forge/logging";
import { loadLogViewer } from "@y-core/forge/logging/viewer";
import { sessionCtx } from "@y-core/forge/session";

export const logsPage = definePage(routes.logs, {
  loader: (c) =>
    loadLogViewer(c, {
      channel: () => createKvLogChannel(logsKv), // your LOGS_KV binding
      access: (cc) => isAdmin(sessionCtx.getOptional(cc)), // required — 403 when false
      icon: chevronDownIcon, // required — your own ForgeIcon<"chevron-down">
      basePath: "/admin/logs",
    }),
  view: () => new Response(null, { status: 404 }), // unreachable
});
```

A deliberately public mount passes `access: "allow-unauthenticated"`. The viewer renders into the shell from `createApp({ shell })`.

- To style it, add `@import "@y-core/forge/logging/sources.css";` to your stylesheet.
- To let the table fill the viewport, give `<body>` the classes
  `flex min-h-dvh flex-col has-[[data-fill-viewport]]:h-dvh has-[[data-fill-viewport]]:overflow-hidden`, and any `<main>` between
  `flex min-h-0 flex-1 flex-col`.
- To have screen readers announce a failed request, render `<Announcer />` from `@y-core/forge/ui/core` in the shell, and import
  `@y-core/forge/ui/client/htmx` and `@y-core/forge/ui/core/client` before `resume()`.

## Writing your own channel

A channel is an object with a required `write`. Add `read` and `readEntry` for the viewer to show it; `LogRow`, `LogQuery` and `LogReadResult` type
them.

```ts
import type { LogChannel } from "@y-core/forge/logging";

const channel: LogChannel = {
  write(record) {
    return fetch(SINK, { method: "POST", body: JSON.stringify(record) }).then(() => undefined);
  },
};
```

`record.data` arrives redacted and cloned, and every channel gets the same object: do not mutate it. Return a promise that covers every operation
the write starts, because `flush()` awaits only that.

## Gotchas

- A filtered read can come back short or empty with matches still ahead. Follow the cursor.
- `flush()` covers the writes already started, not later ones.
- To keep a secret out of a domain object's record, give the object a `toJSON` that omits it. A URL loses its query
  ([`STRUCTURED_LOGGING.md`](../../docs/STRUCTURED_LOGGING.md#2h-one-value-one-meaning-across-sinks) §2h), so log a parameter you need as a field.
- Log headers as a `Map` or an object, never as `[...headers]`. `new Map(request.headers)` or `Object.fromEntries(request.headers)` logs
  `authorization` and `cookie` masked; an array of pairs logs them as written.

## See also

- [`docs/STRUCTURED_LOGGING.md`](../../docs/STRUCTURED_LOGGING.md) — the rulings behind channels, redaction, flushing and the viewer
