---
title: Development Mail Transports
description: "Stand-ins for a MailTransport while developing and testing, published on a subpath a deployed Worker cannot resolve."
audience: consumer
---

# `@y-core/forge/services/mail/dev`

Use this subpath while you develop and test, never in a deployed Worker. It maps only the `forge-dev` and `bun` conditions, so a Worker
bundled without `forge-dev` fails to resolve it. Import it from your `*.dev.ts` module (your `#app/relax` dev side) or from a test.

```ts
import { createLoggingMailTransport, createRecordingMailTransport } from "@y-core/forge/services/mail/dev";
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

---

## See also

- [`src/services/mail/README.md`][mail-readme] — the transports these stand in for
- [`src/relax/README.md`][relax-readme] — what arms a build
- [`docs/NAMESPACES.md`][n-5o] §5o — why the stand-ins sit on their own subpath

[b-4a]: ../../../../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes
[mail-readme]: ../README.md
[n-5o]: ../../../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services
[relax-readme]: ../../../relax/README.md
