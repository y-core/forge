---
title: Registering Apps on a Central Auth Host
description: "`forge auth client` add, update, rotate, disable and grant, and `user add`. Only a non-`--tests` add or rotate sets the app's secret; `--tests` acts on the tests database and delivers nothing."
audience: consumer
---

# `forge auth`

Use `forge auth client` to register the apps a central auth host signs in, and `forge auth user add` to create an account an integration run
signs in with. Run each from the auth host's root.

The verbs choose the auth host's database with `forge db`'s flags ([`forge db`][db-readme]). `add` and `rotate` set the client secret on the
app, never printing it: `--target local` in its `.forge/secrets/provided.json`, `--target remote` on its deployed Worker.

## Getting started

Declare `AUTH_CLIENT_SECRET` as a provided secret in the app ([`src/auth/relying/README.md`][relying-readme]). Then register it:

```bash
forge auth client add task-forge --app ../task-forge --name "Task Forge" \
  --redirect-uri https://task-forge.devbox.test:8443/auth/callback \
  --post-logout-uri https://task-forge.devbox.test:8443/
```

It prints the client id and the `createAuthRelying` options to configure the app with. Every URI is exact and https.

- **Choose who may sign in with `--policy`**, `invite` by default. `--policy open` needs `--default-role`, which every signed-in account gets
  ([`AUTH_CENTRAL.md`][ac] §2b).
- **List the roles the app knows with `--role`**, once per role, so a grant of any other is refused. Without it the app accepts any role.
- **Name `--env` and `--app-env` together under `--target remote`**, so the client and its secret land in the same environment.
- **Rotate instead of re-adding** where the app already holds a secret. A remote `add` refuses to overwrite it.

## Updating an app's URIs, access or roles

```bash
forge auth client update task-forge \
  --redirect-uri https://task-forge.localhost:8787/auth/callback \
  --post-logout-uri https://task-forge.localhost:8787/
```

Name both URI lists whenever you name one: `--redirect-uri` alone clears the post-logout list. `--policy` and `--default-role` replace the
access. `--role`, once per role, replaces the list of roles, and `--any-role` empties it. A role still held by a grant, an invitation or the
default role cannot be left out. The client keeps its id and secret.

## Granting a role

Run `forge auth client grant task-forge ada@example.com --role editor` to grant a role, or change the one an existing account holds.
An account whose address is unverified is invited instead, and the command says so.

## Provisioning an integration run

Write a known client, account and grant on the local tests database that `forge cf dev --tests` serves:

```bash
forge db migrate --tests --yes
printf '%s' "$CLIENT_SECRET" | forge auth client add notes --tests --id 0193c1d2-7a4e-7000-8000-4b1f2e3d4c5a \
  --name Notes --redirect-uri https://notes.devbox.test:8443/auth/callback
printf '%s' "$TOTP_SECRET" | forge auth user add ada@example.com --tests --totp --admin
forge auth client grant notes ada@example.com --role editor --tests
```

- **Pipe the client secret on stdin** as the unpadded base64url of 32 bytes. `--tests` sets it nowhere, so put it in the app's test config.
- **Use `--id` and `user add` only with `--tests`**, since a fixed id and an account created verified, with no code sent, are fixtures.
- **Pipe the base32 authenticator secret to `user add --totp`.** It also writes recovery codes; derive them in a spec with
  `deriveRecoveryCodes` ([`src/testing/README.md`][testing-recovery-codes]).
- **Keep exactly one `auth`-domain root in the secrets declaration.** `user add --totp` seals under it, from the committed fixtures. `--secrets`
  names another declaration.
- **Run these from a Playwright `globalSetup`** at the auth host's root, after `webServer` starts `forge cf dev --tests`.

## Rotating a secret

```bash
forge auth client rotate task-forge --app ../task-forge --target remote
```

The previous secret works until you retire it, once every deployment holds the new one:

```bash
forge auth client rotate task-forge --retire-previous --target remote
```

If setting the new secret on the app fails, the app keeps the previous one. Fix the cause, retire the previous secret, then rotate again. The
auth host refuses the app between the two, since retiring discards the only secret it holds.

## Disabling an app

Run `forge auth client disable task-forge --target remote`, with `--yes` where no terminal can answer. No forge verb enables the app again.

## See also

[`src/tooling/cf/README.md`][cf-readme] covers `forge cf secret set`, which every secret here is set through.

[ac]: ../../../docs/AUTH_CENTRAL.md
[cf-readme]: ../cf/README.md
[db-readme]: ../db/README.md
[relying-readme]: ../../auth/relying/README.md
[testing-recovery-codes]: ../../testing/README.md#stepping-up-with-a-provisioned-recovery-code
