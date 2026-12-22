---
title: External Delivery Service Clients
description: "Clients a Worker calls at request time to hand something to an external service, each returning a Result with a typed error."
audience: consumer
---

# `@y-core/forge/services`

`services` holds the clients a Worker calls during a request to hand something to an external service. It has no barrel; import a child:

- [`@y-core/forge/services/mail`](./mail/README.md) — sending email through the Cloudflare Email Service `send_email` binding or MailChannels, behind
  one `MailTransport` contract
- [`@y-core/forge/services/mail/dev`](./mail/dev/README.md) — a logging transport for an armed build and a recording transport for tests

## See also

- [`docs/NAMESPACES.md`](../../docs/NAMESPACES.md#5o-services--clients-for-external-delivery-services) §5o — what a child of `services/` is
