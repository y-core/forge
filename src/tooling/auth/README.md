---
title: Registering Apps on a Central Auth Host
description: "`forge auth client` add, update, rotate, disable and grant, and `user add`. Only a non-`--tests` add or rotate sets the app's secret; `--tests` acts on the tests database and delivers nothing."
audience: consumer
---

# `forge auth`

`forge auth client` manages the apps a central auth host signs in with `add`, `update`, `rotate`, `disable` and `grant`, and `forge auth user add`
creates an account an integration run signs in with. Run them from the auth host's root: each writes the auth host's D1. Only a `client add` or
`client rotate` without `--tests` sets the client secret on the relying app, through `forge cf secret set`, and the secret is never printed, logged
or taken as an argument. With `--tests`, a verb acts on the tests database and delivers nothing.

The verbs take `forge db`'s shared flags (`--target`, `--db`, `--config`, `--env`, `--root`, `--json`, `--yes`), so the auth host's database is
chosen exactly as [`forge db`][db-readme] chooses one. `--target local` sets the secret in the app's `.forge/secrets/provided.json`, and
`--target remote` on the app's deployed Worker.

**Under `--target remote`, `--env` and `--app-env` are named together or not at all.** `--env staging` alone would register the client on the
auth host's staging database and set its secret on the app's top-level Worker, overwriting production's, so it is refused, as is `--app-env`
without `--env`. An `--app-env` the app's wrangler config does not declare is refused before the auth host's database is touched.

---

## Getting started

The app declares `AUTH_CLIENT_SECRET` as a provided secret first, as [`src/auth/relying/README.md`][relying-readme] shows. Then:

```bash
forge auth client add task-forge --app ../task-forge --name "Task Forge" \
  --redirect-uri https://task-forge.devbox.test:8443/auth/callback \
  --post-logout-uri https://task-forge.devbox.test:8443/
```

It prints the client id, a UUID, and the options the app is configured with:

```text
added task-forge on auth-forge-db (local)
client task-forge (Task Forge)
  client id: 0193c1d2-7a4e-7000-8000-4b1f2e3d4c5a
  redirect URIs: https://task-forge.devbox.test:8443/auth/callback
  post-logout URIs: https://task-forge.devbox.test:8443/
  access: invite only
set AUTH_CLIENT_SECRET in .forge/secrets/provided.json
configure the app, in its createAuthRelying options:
  clientId: "0193c1d2-7a4e-7000-8000-4b1f2e3d4c5a"
  clientSecret: (env) => env.AUTH_CLIENT_SECRET
  an AUTH service binding to the auth host's back-channel entrypoint
```

**Every URI is exact and https.** An https `localhost` or `*.localhost` origin is accepted, and an `http` URI is refused, as is one with a
fragment or userinfo. `--redirect-uri` is required and repeatable; `--post-logout-uri` is repeatable. `--secret-name` names another provided
secret than `AUTH_CLIENT_SECRET`, and `--app-env` with `--target remote` and `--env` sets it on that environment's Worker.

**A remote `add` never overwrites a secret the app holds.** It reads the app Worker's secret names first and refuses, registering nothing, when
the secret is already there: `forge auth client rotate` gives the client that pairs with it a new secret.

**Who may sign in is `--policy`, `invite` unless named.** An `invite` client admits only the accounts an administrator granted access. An
`open` one admits any account signed in to the auth host and grants it `--default-role` the first time it signs in, so `--policy open` is refused
without one, and `--default-role` is refused beside `invite`. Removing a grant on an open client does not keep that account out: its next
sign-in grants the role again ([`AUTH_CENTRAL.md`][ac-2b] §2b).

**The admin pages' registration rules hold here too**: a refusal names the slug, name, URI or role limit it broke.

---

## Updating an app's URIs or access

```bash
forge auth client update task-forge \
  --redirect-uri https://task-forge.localhost:8787/auth/callback \
  --post-logout-uri https://task-forge.localhost:8787/
```

It prints the client as it now stands:

```text
updated task-forge on auth-forge-db (local)
client task-forge (Task Forge)
  client id: 0193c1d2-7a4e-7000-8000-4b1f2e3d4c5a
  redirect URIs: https://task-forge.localhost:8787/auth/callback
  post-logout URIs: https://task-forge.localhost:8787/
  access: invite only
```

**The two URI lists are replaced as a pair**, each checked as `add` checks it. The flags name the whole new lists, so `--redirect-uri` alone
clears the post-logout list. **The client keeps its id and its secret**, so the app needs no new configuration and no secret is set.

**`--policy` replaces who may sign in**, with `--default-role` for `open`, as `add` takes them; `--default-role` is refused without
`--policy open`. Name the URIs, the policy or both. A refusal writes nothing. If setting the access fails after the URIs were replaced, the
error says so; run the same command again.

---

## Granting a role

```bash
forge auth client grant task-forge ada@example.com --role editor
```

It admits the account to the client in that role, or changes the role it already holds, and prints
`granted ada@example.com the role editor on task-forge on auth-forge-db (local)`. The role is checked as `--default-role` is. Both the client and
the account must exist: a missing client names `forge auth client add`, a missing account `forge auth user add`. The grant records a client event
with no administrator, as every other write here does.

---

## Provisioning an integration run

A relying app's browser suite needs a known state on the auth host: a client whose id and secret the app's test config holds, an account with a
known authenticator secret, and a grant. `--tests` writes it on the local database `forge cf dev --tests` serves, the tests profile's state
directory, which that server clears when it starts. Run each command from the auth host's root:

```bash
forge db migrate --tests --yes
printf '%s' "$CLIENT_SECRET" | forge auth client add notes --tests --id 0193c1d2-7a4e-7000-8000-4b1f2e3d4c5a \
  --name Notes --redirect-uri https://notes.devbox.test:8443/auth/callback
printf '%s' "$TOTP_SECRET" | forge auth user add ada@example.com --tests --totp --admin
forge auth client grant notes ada@example.com --role editor --tests
```

**A fixed id and a known secret are test fixtures, so only `--tests` takes them.** `client add --tests` reads the secret on stdin, the unpadded
base64url of 32 bytes, refuses `--app`, `--app-env` and `--secret-name`, and sets the secret nowhere: the app's test config holds it. `--id`
without `--tests` is refused. `client update --tests` edits that client's URIs or access as `update` does.

**`user add` writes only the tests state.** It creates a verified account, or an administrator with `--admin`. An account made without its
email round trip is a fixture, so `user add` without `--tests` is refused, as is an address the account already exists for.

**`user add --tests --totp` writes the account complete: a confirmed authenticator app and a confirmed set of recovery codes.** It reads the app's
base32 secret on stdin. A host that offers the app requires codes beside it ([`AUTH_FLOWS.md`][af-9c] §9c), so the account's first step-up
reaches the page it asked for, not the codes page. The codes are derived from the same secret. No secret and no code is printed, so a spec gets
the codes from `deriveRecoveryCodes` ([`src/testing/README.md`][testing-recovery-codes]).

**`user add --tests --totp` seals under the auth root of the committed fixtures**: the one `auth`-domain root the secrets declaration names, read
from the `secrets.fixtures.ts` beside it, which is what `forge cf dev --tests` serves. It reads nothing under `.forge/secrets/`. `--secrets` names
another declaration, relative to the config's directory; a declaration with no `auth` root, or with two, is refused.

**A Playwright `globalSetup` spawns these commands with `cwd` set to the auth host's root**, after `webServer` has started the auth host with
`forge cf dev --tests`, so the state they write is the state the server reads.

---

## Rotating a secret

```bash
forge auth client rotate task-forge --app ../task-forge --target remote
```

The current secret moves to the previous slot, where the auth host still accepts it, and the new one is set on the app. **Once every deployment
of the app holds the new secret, retire the previous one:**

```bash
forge auth client rotate task-forge --retire-previous --target remote
```

A rotation is refused while a previous secret is still accepted, since a second one would discard it. If the new secret cannot be set on the app
after the rotation, the app keeps signing in with its previous secret; fix the cause, retire the previous secret, then rotate again.

---

## Disabling an app

```bash
forge auth client disable task-forge --target remote
```

It asks first, and `--yes` answers for a run with no terminal. The auth host then refuses the client at `/authorize` and on the back channel, and
no forge verb enables it again.

**Every write these verbs make records a client event with no administrator.** `add`, `update`, `rotate`, `rotate --retire-previous` and
`disable` each write one `auth_client_events` row in the batch of their change, with `admin_id` `NULL`, so the app's history on the auth host's
admin page lists them as made by the system ([`AUTH_CENTRAL.md`][ac-11] §11).

---

## See also

- [`src/auth/issuer/README.md`][issuer-readme] — the auth host that reads the clients these verbs register
- [`src/auth/relying/README.md`][relying-readme] — the app's half: the options the client id and secret go into
- [`src/tooling/cf/README.md`][cf-readme] — `forge cf secret set`, which every secret here is set through

[ac-11]: ../../../docs/AUTH_CENTRAL.md#11-every-client-and-grant-write-is-recorded
[ac-2b]: ../../../docs/AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in
[af-9c]: ../../../docs/AUTH_FLOWS.md#9c-recovery-codes-sit-beside-second-factors
[cf-readme]: ../cf/README.md
[db-readme]: ../db/README.md
[issuer-readme]: ../../auth/issuer/README.md
[relying-readme]: ../../auth/relying/README.md
[testing-recovery-codes]: ../../testing/README.md#stepping-up-with-a-provisioned-recovery-code
