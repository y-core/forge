---
title: External Delivery Service Clients
description: "Clients a Worker calls at request time to hand something to an external service, each returning a Result with a typed error."
audience: consumer
---

# `@y-core/forge/services`

Reach for `services` when your Worker hands something to an external service during a request — today, an email. Each client answers with a
`Result` instead of throwing, takes your request's `AbortSignal`, and logs only a status, a code and an error name, never what you sent.
**There is no top-level `services` barrel.** Import from the subpath for the capability you are using:

- [`@y-core/forge/services/mail`][mail-readme] — sending email through the Cloudflare Email Service `send_email` binding or MailChannels, behind one
  `MailTransport` contract
- [`@y-core/forge/services/mail/dev`][dev-readme] — development stand-ins for a transport: a logging transport for an armed build and a recording
  transport for tests; a deployed Worker cannot resolve it

---

## See also

- [`docs/NAMESPACES.md`][n-5o] §5o — what a child of `services/` is, what it may import, and why its stand-ins sit on a `/dev` subpath

[dev-readme]: ./mail/dev/README.md
[mail-readme]: ./mail/README.md
[n-5o]: ../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services
