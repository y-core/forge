---
title: Development Mail Transports
description: "Stand-ins for a MailTransport while developing and testing, published on a subpath a deployed Worker cannot resolve."
audience: consumer
---

# `@y-core/forge/services/mail/dev`

Use this subpath while you develop and test, never in a deployed Worker. It maps only the `forge-dev` and `bun` conditions, so a Worker
bundled without `forge-dev` fails to resolve it. Import it from your `*.dev.ts` module (your `#app/relax` dev side) or from a test.

```ts
import { createDevMailbox, createLoggingMailTransport, createRecordingMailTransport, registerDevMailbox } from "@y-core/forge/services/mail/dev";
```

---

## Getting started

### The logging transport

`createLoggingMailTransport({ logger? })` delivers each message by writing one `mail.deliver` record. Your dev run reads a sign-in code
from the log instead of a mailbox, and nobody is mailed by accident.

**In an armed build, the record shows the recipients, subject, text and html, and the attachment filenames.** It is an exception to
[`BOUNDARIES.md`][b-4a] §4a, and [`docs/NAMESPACES.md`][n-5o] §5o records it and the conditions it holds under.

**In an unarmed run, the record holds only the recipient count and the message size.** The transport routes through `whenArmed`, so if a
strict path reaches it by mistake, it reveals nothing. A test run defines no `__FORGE_DEV__`, so it is unarmed too.

### The recording transport

`createRecordingMailTransport({ from? })` keeps each message for a test to assert on, in place of a stubbed `globalThis.fetch` or a
hand-rolled outbox:

```ts
import { createRecordingMailTransport } from "@y-core/forge/services/mail/dev";

const mail = createRecordingMailTransport();
mail.scriptOutcomes("unavailable"); // the next send fails; later ones answer "sent"

await signIn(mail);
expect(mail.sent[0]?.to).toEqual(["user@example.com"]);
```

`sent` holds each message answered `sent`, and `attempts` holds every call. Both transports refuse an invalid message as a real one does,
and reject when your signal is aborted.

### The dev mailbox

`createDevMailbox({ capacity? })` keeps the last messages an armed build sent, 50 by default, newest first, so an integration suite reads a
sign-in message over HTTP instead of scraping the log. Keep the one instance at module scope in your `relax.dev.ts`, wrap the logging transport
with it, and map its route behind a token:

```ts
// src/app/relax.dev.ts
import type { Forge } from "@y-core/forge/app";
import type { MailTransport } from "@y-core/forge/services/mail";
import { createDevMailbox, createLoggingMailTransport, registerDevMailbox } from "@y-core/forge/services/mail/dev";

const mailbox = createDevMailbox();

export const mailTransport = (): MailTransport => mailbox.transport(createLoggingMailTransport());
export const registerDevRoutes = (app: Forge<Env>): void => registerDevMailbox(app, mailbox, { token: (c) => c.env.DEV_MAILBOX_TOKEN });
```

**`GET /__dev/mail?to=<address>` answers the messages sent to that address**, or every kept message without `?to=`, as
`{ "messages": [{ "to": [...], "subject": "...", "text": "..." | null, "sentAt": "<ISO time>" }] }` with `Cache-Control: no-store`. The path
is `registerDevMailbox`'s `path` option. Forge extracts no code: match it in the text with your own pattern. Mail is sent after the response, so
poll until the message arrives.

**It answers only a request that sends `Authorization: Bearer <token>`** with the value `token` returns,
compared in constant time, because the messages carry sign-in codes. Declare `DEV_MAILBOX_TOKEN` as a secret your app provides in dev, and give
the reading suite the same value. A missing or wrong token, the token in the query string, or a `token` that returns nothing or an empty string
answers 404 like an unmapped path. The token is never logged.

**Unarmed, it is inert.** `transport` hands back your transport unwrapped and records nothing, and `registerDevMailbox` maps no route, so the path
answers 404 like any unmapped one. The ring lives in the isolate, so a live reload empties it. [`docs/NAMESPACES.md`][n-5o] §5o records why this
module-scope state and this unguarded route are allowed.

---

## See also

- [`src/services/mail/README.md`][mail-readme] — the transports these stand in for
- [`src/relax/README.md`][relax-readme] — what arms a build
- [`docs/NAMESPACES.md`][n-5o] §5o — why the stand-ins sit on their own subpath, and the conditions the dev mailbox holds under

[b-4a]: ../../../../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes
[mail-readme]: ../README.md
[n-5o]: ../../../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services
[relax-readme]: ../../../relax/README.md
