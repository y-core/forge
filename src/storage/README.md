---
title: Cloudflare Storage Clients
description: "Typed, codec-aware, injection-safe clients for D1, Workers KV and R2, each returning a Result and resolving its binding the same way."
audience: consumer
---

# `@y-core/forge/storage`

Reach for `storage` whenever your Worker reads or writes something that outlives the request. D1, Workers KV and R2 each sit behind a typed client
that answers with a `Result` instead of throwing, and each is reached from the request context by the same pair of functions: a binding check at
app level and a resolver in the handler. **There is no top-level `storage` barrel.** Import from the subpath for the service you are using:

- [`@y-core/forge/storage/db`][db-readme] — a D1 SQL database, queried through `sql` fragments and nothing else: reads, writes, batches,
  replicas, identifiers and the schema-health mount
- [`@y-core/forge/storage/kv`][kv-readme] — a Workers KV namespace, through a codec you choose: caches, flags and anything else a key reads back
- [`@y-core/forge/storage/r2`][r2-readme] — an R2 bucket: uploads, downloads served as a `Response`, and signed links to one object
- [`@y-core/forge/storage/backup`][backup-readme] — the D1 dumps `forge db backup` keeps in R2, listed and read from a Worker for an admin page or
  a staleness alert

---

## Gotchas

**No client here accepts an `AbortSignal`, because no binding forge wraps does.** A canceled request does not stop storage I/O already in
flight — the platform decides when that work ends. Only the D1 client retries, and only a call you mark idempotent. What is left is the failure
answer: catch it, log it, fail closed as a `503` ([`FORGE_ERRORS.md`][fe-5c] §5c), Cloudflare's `Network connection lost` included.

---

## See also

- [`docs/STORAGE_BINDINGS.md`][sb] — the rulings behind every client: D1 (§1), KV (§2), R2 (§3), the resolve/validate lifecycle (§4) and dev
  degradation (§5)
- [`docs/FORGE_ERRORS.md`][fe] — the `Result` every operation returns, and why resolving a binding throws instead
- [`docs/TEST_RUNNERS.md`][tr-7b] §7b — `createFakeD1`, `createFakeKV` and `createFakeR2`, the fakes each child README tests against
- [`src/testing/README.md`][testing-readme] — the test helpers those fakes ship in

[backup-readme]: ./backup/README.md
[db-readme]: ./db/README.md
[fe]: ../../docs/FORGE_ERRORS.md
[fe-5c]: ../../docs/FORGE_ERRORS.md#5c-infrastructure-errors--log-and-fail-closed
[kv-readme]: ./kv/README.md
[r2-readme]: ./r2/README.md
[sb]: ../../docs/STORAGE_BINDINGS.md
[testing-readme]: ../testing/README.md
[tr-7b]: ../../docs/TEST_RUNNERS.md#7b-in-memory-fakes--each-refuses-what-the-platform-refuses
