---
title: Development Mail Transports
description: "Stand-ins for a MailTransport while developing and testing, published on a subpath a deployed Worker cannot resolve."
audience: consumer
---

# `@y-core/forge/services/mail/dev`

Use this subpath in a `*.dev.ts` module or a test to stand in for a mail transport. A Worker bundled without the `forge-dev` condition cannot
resolve it.

```ts
import { createDevMailbox, createLoggingMailTransport, createRecordingMailTransport, registerDevMailbox } from "@y-core/forge/services/mail/dev";
```

## Getting started

### The logging transport

`createLoggingMailTransport({ logger? })` delivers each message as one `mail.deliver` log record, so a dev run reads a sign-in code from the log. In
an armed build the record shows the message; unarmed, it holds only the recipient count and size
([`docs/NAMESPACES.md`](../../../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services) §5o).

### The recording transport

`createRecordingMailTransport({ from? })` keeps each message for a test to assert on:

```ts
import { createRecordingMailTransport } from "@y-core/forge/services/mail/dev";

const mail = createRecordingMailTransport();
mail.scriptOutcomes("unavailable"); // the next send fails; later ones answer "sent"

await signIn(mail);
expect(mail.sent[0]?.to).toEqual(["user@example.com"]);
```

`sent` holds each message answered `sent`, and `attempts` holds every call.

### The dev mailbox

`createDevMailbox({ capacity? })` keeps the last messages an armed build sent, so an integration suite reads them over HTTP. Keep one instance at
module scope in `relax.dev.ts`, wrap the logging transport with it, and map its route behind a token:

```ts
// src/app/relax.dev.ts
import type { Forge } from "@y-core/forge/app";
import type { MailTransport } from "@y-core/forge/services/mail";
import { createDevMailbox, createLoggingMailTransport, registerDevMailbox } from "@y-core/forge/services/mail/dev";

const mailbox = createDevMailbox();

export const mailTransport = (): MailTransport => mailbox.transport(createLoggingMailTransport());
export const registerDevRoutes = (app: Forge<Env>): void => registerDevMailbox(app, mailbox, { token: (c) => c.env.DEV_MAILBOX_TOKEN });
```

`GET /__dev/mail?to=<address>` with `Authorization: Bearer <token>` answers
`{ "messages": [{ "to": [...], "subject": "...", "text": "..." | null, "sentAt": "<ISO time>" }] }`. Declare `DEV_MAILBOX_TOKEN` as a secret your
app provides in dev, and give the reading suite the same value. Extract the code from `text` with your own pattern.

- Mail is sent after the response, so poll until the message arrives.
- Any failed check answers 404, like an unmapped path. Unarmed, the mailbox records nothing and maps no route.
- A live reload empties the mailbox.

## See also

- [`src/relax/README.md`](../../../relax/README.md) — what arms a build
