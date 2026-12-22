---
title: Cloudflare Storage Clients
description: "Typed, codec-aware, injection-safe clients for D1, Workers KV and R2, each returning a Result and resolving its binding the same way."
audience: consumer
---

# `@y-core/forge/storage`

`storage` holds the clients for data that outlives a request, each answering a `Result`. Import from a child subpath:

- [`@y-core/forge/storage/db`](./db/README.md) — a D1 SQL database, queried through `sql` fragments
- [`@y-core/forge/storage/kv`](./kv/README.md) — a Workers KV namespace, through a codec you choose
- [`@y-core/forge/storage/r2`](./r2/README.md) — an R2 bucket: uploads, downloads served as a `Response`, and signed links
- [`@y-core/forge/storage/backup`](./backup/README.md) — the D1 dumps `forge db backup` keeps in R2, read from a Worker

## Gotchas

- No client takes an `AbortSignal`, because no binding does. A canceled request does not stop storage I/O already in flight.
- Answer a failed storage call with a `503`
  ([`FORGE_ERRORS.md`](../../docs/FORGE_ERRORS.md#5c-infrastructure-errors--log-and-fail-closed) §5c).

## See also

- [`docs/STORAGE_BINDINGS.md`](../../docs/STORAGE_BINDINGS.md) — the rulings behind every client
