---
title: Sending Email
description: "One MailTransport contract over the Cloudflare send_email binding and MailChannels, each send returning a Result whose failure class says whether a retry is safe."
audience: consumer
---

# `@y-core/forge/services/mail`

Use this namespace to send email from a Worker. You build a `MailTransport` once, then hand it a `MailMessage`. Each send answers with a `Result`
rather than throwing, and a failure's class tells you whether a retry is safe. There is a transport for the Cloudflare Email Service `send_email`
binding and one for MailChannels.

```ts
import { createCloudflareEmailTransport, createMailChannelsTransport } from "@y-core/forge/services/mail";
```

---

## Getting started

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

A message is one envelope, sent as written: everyone in `to`, `cc` and `bcc` gets the same delivery. To send each `to` address its own copy, so that
one bad address fails only its own copy and nobody sees another recipient, use `sendMailToEach(transport, message)`. It reports a failed copy by its
index in `to`, never by its address. A message with no `to` address, or with `cc` or `bcc`, is refused whole as a `MailDeliveryError` with `failure:
"invalid"` and code `no-recipient` or `batch-copies`, and nothing is sent; a failed copy answers a `MailBatchError` instead.

Aborting your signal before the first copy makes `sendMailToEach` reject, as `send` does. An abort after that stops the batch and answers a
`MailBatchError` rather than rejecting, so you still learn which copies went: `attempted` is how many copies were tried, in `to` order, and
`recipients` how many the message held. A copy the abort cut short is listed with `failure: "unknown"` and code `aborted`, because it may have
been sent. The copies below `attempted` that are not listed were sent, and the copies from `attempted` on were not.

Attachments are bytes (`Uint8Array` or `ArrayBuffer`). The transport encodes them as its provider needs. An attachment with a `contentId` is
inline, referenced from the html as `cid:{contentId}`.

### What is refused before sending

Every transport checks a message first. A refused message answers `invalid`, with a reason in `code`, and no request is made.

| Refused | `code` |
| --- | --- |
| No `to` address, or more than 50 recipients across `to`, `cc` and `bcc` | `no-recipient`, `too-many-recipients` |
| A malformed address, or a CR or LF in a display name | `from`, `reply-to`, `recipient` |
| An empty subject, or a CR or LF in it | `no-subject`, `subject` |
| Neither `text` nor `html` | `no-content` |
| A header other than `List-Unsubscribe`, `List-Unsubscribe-Post` or `X-*`, or a CR or LF in a value | `header-not-allowed`, `header` |
| More than 32 attachments, or more than 16 MiB of them before encoding | `too-many-attachments`, `attachments-too-large` |
| An attachment with an empty or path-like filename, a malformed type or content id | `attachment` |

`MAIL_LIMITS` holds the bounds, so an upload form can cap a file at the same size.

### What a failure means

| `failure` | Meaning | Retry? |
| --- | --- | --- |
| `invalid` | Forge refused the message before any provider saw it | No: fix the message |
| `rejected` | The provider refused it: a binding `E_*` code naming the message, sender, recipient, a header, the size or the account; a MailChannels 4xx other than 429 | No: the same message is refused again |
| `unavailable` | The provider refused it for now: `E_RATE_LIMIT_EXCEEDED`, `E_DAILY_LIMIT_EXCEEDED`, `E_EMAIL_SENDING_NOT_READY`; MailChannels 429, with `retryAfterMs` from `Retry-After` | Yes, later |
| `unknown` | `E_INTERNAL_SERVER_ERROR`, `E_DELIVERY_FAILED` or an unlisted code; a MailChannels 5xx; no response; the transport's own deadline (`code: "timeout"`) | Only if a duplicate is acceptable: it may have been sent |

For the binding, `code` holds its `E_*` code. Neither provider takes an idempotency key, so retrying an `unknown` can deliver the mail twice.

---

## Sending through the Cloudflare binding

Add a `send_email` binding to your Wrangler config, then build the transport over it with a default sender:

```ts
import { createCloudflareEmailTransport } from "@y-core/forge/services/mail";

const transport = createCloudflareEmailTransport(c.env.EMAIL, { from: { email: "noreply@example.com", name: "Acme" } });
```

`SendEmailBinding` types the binding structurally, so you need no workers-types package. The binding takes no `AbortSignal`, so the transport
races the send against its deadline (10 seconds; pass `timeoutMs`). A send that loses the race answers `unknown` with `code: "timeout"` and may
still be delivered.

Pass `waitUntil` to keep that losing send alive. When the deadline or your abort ends the race, the transport hands the still-pending send to
`waitUntil`, so the runtime does not cancel it when the response is returned. The promise it passes never rejects.

```ts
import { createCloudflareEmailTransport } from "@y-core/forge/services/mail";

const transport = createCloudflareEmailTransport(
  c.env.EMAIL,
  { from: { email: "noreply@example.com", name: "Acme" } },
  { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) },
);
```

---

## Configuring MailChannels

`createMailChannelsConfigSchema()` validates `apiKey`, `from` (an email address) and `apiUrl`, which defaults to `MAILCHANNELS_API_URL`. It is
a required group, so an env value set to `""` counts as missing. Pass your declared secret's schema as `apiKey` to validate the key through it.
The sender's display name is yours to set in code, as `senderName` on the transport config. A message's own `from` overrides both.

The transport's deadline is 10 seconds; pass `timeoutMs` to change it. Pass `fetch` to capture requests in a test, or use the recording
transport in [`./dev`][dev-readme].

---

## Gotchas

**Aborting your signal makes `send` reject rather than answer.** The transport's own deadline answers `unknown`. Your abort throws, as
`fetch` does, because you asked for the work to stop.

**Nothing you send reaches the log.** A failure writes one `mail.send.failed` record holding the provider, the failure class, the status, the
code and, for a thrown error, its name. There is no success record. The transport never reads the provider's response body, which echoes
the addresses and content it refused, and an error's message is fixed per failure class, so logging the error is safe too.

**The default logger is not your request logger.** Pass `logger` to put the failure record on your request's log. A transport flushes its
logger before a failed `send` settles, so the failure record on an asynchronous channel is written by the time the result arrives.

---

## See also

- [`src/services/mail/dev/README.md`][dev-readme] — the logging transport for an armed build and the recording transport for tests
- [`docs/NAMESPACES.md`][n-5o] §5o — the ruling that places this namespace
- [`BOUNDARIES.md`][b-4a] §4a — the field classes a log record never holds

[b-4a]: ../../../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes
[dev-readme]: ./dev/README.md
[n-5o]: ../../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services
