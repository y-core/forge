---
title: Sending Email
description: "One MailTransport contract over the Cloudflare send_email binding and MailChannels, each send returning a Result whose failure class says whether a retry is safe."
audience: consumer
---

# `@y-core/forge/services/mail`

Use this subpath to send email from a Worker through the Cloudflare `send_email` binding or MailChannels. Each send answers a `Result`.

```ts
import { createCloudflareEmailTransport, createMailChannelsTransport } from "@y-core/forge/services/mail";
```

## Getting started

Build a `MailTransport` once, then hand it a `MailMessage`:

```ts
import { createMailChannelsTransport } from "@y-core/forge/services/mail";

const transport = createMailChannelsTransport({ ...config.mail, senderName: "Acme" });

const sent = await transport.send(
  { to: [{ email: user.email, name: user.name }], subject: "Your receipt", text: plain, html: branded },
  { signal: c.request.signal },
);
if (!sent.ok && sent.error.failure === "unavailable") {
  // Rate-limited: retry after sent.error.retryAfterMs.
}
```

Attachments are bytes (`Uint8Array` or `ArrayBuffer`). An attachment with a `contentId` is inline, referenced from the html as `cid:{contentId}`.
`MAIL_LIMITS` holds the size and count bounds, so an upload form can cap a file at the same size.

### Deciding whether to retry

| `failure` | Retry? |
| --- | --- |
| `invalid` | No: forge refused the message before sending; `code` names why |
| `rejected` | No: the provider refuses the same message again |
| `unavailable` | Yes, later; MailChannels sets `retryAfterMs` |
| `unknown` | Only if a duplicate is acceptable: the mail may have been sent |

For the binding, `code` holds its `E_*` code. Neither provider takes an idempotency key.

## Sending each recipient a separate copy

A message is one envelope: everyone in `to`, `cc` and `bcc` gets the same delivery. `sendMailToEach(transport, message)` sends each `to` address its
own copy, so one bad address fails only its copy. It refuses a message with `cc` or `bcc`. A failed copy answers a `MailBatchError` that names it by
index in `to`, never by address. After an abort mid-batch, `attempted` says how many copies were tried; a listed copy with code `aborted` may have
been sent.

## Sending through the Cloudflare binding

Add a `send_email` binding to your Wrangler config, and build the transport over it with a default sender. `SendEmailBinding` types it, so you need
no workers-types package.

```ts
import { createCloudflareEmailTransport } from "@y-core/forge/services/mail";

const transport = createCloudflareEmailTransport(
  c.env.EMAIL,
  { from: { email: "noreply@example.com", name: "Acme" } },
  { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) }, // optional
);
```

The binding takes no `AbortSignal`, so the transport races the send against `timeoutMs`. A send that loses answers `unknown` with code `timeout` and
may still be delivered. Pass `waitUntil` to keep that send alive after the response.

## Configuring MailChannels

`createMailChannelsConfigSchema()` validates `apiKey`, `from` and `apiUrl`, which defaults to `MAILCHANNELS_API_URL`. Pass your declared secret's
schema as `apiKey`. Set the sender's display name as `senderName` on the transport. Pass `fetch` to capture requests in a test, or use the recording
transport in [`./dev`](./dev/README.md).

## Gotchas

- Aborting your signal makes `send` reject, as `fetch` does. The transport's own deadline answers `unknown` instead.
- A failure writes one `mail.send.failed` record to the default logger. Pass `logger` to put it on your request's log.

## See also

- [`docs/NAMESPACES.md`](../../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services) §5o — the ruling that places this
  namespace
