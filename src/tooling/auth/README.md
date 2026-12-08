---
title: Registering Apps on a Central Auth Host
description: "The `forge auth client` verbs register, rotate and disable a relying app on the auth host's database, setting its secret on the app without ever printing it."
audience: consumer
---

# `forge auth client`

`forge auth client` manages the apps a central auth host signs in. Run it from the auth host's root: it writes the `auth_clients` table on the
auth host's D1, and sets the client secret on the relying app through `forge cf secret set`. The secret is generated here, piped to that command
and stored on the auth host only as its SHA-256; it is never printed, logged or taken as an argument.

The verbs take `forge db`'s shared flags (`--target`, `--db`, `--config`, `--env`, `--root`, `--json`, `--yes`), so the auth host's database is
chosen exactly as [`forge db`][db-readme] chooses one. `--target local` sets the secret in the app's `.forge/secrets/provided.json`, and
`--target remote` on the app's deployed Worker.

---

## Registering an app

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
set AUTH_CLIENT_SECRET in .forge/secrets/provided.json
configure the app:
  clientId: "0193c1d2-7a4e-7000-8000-4b1f2e3d4c5a" in its AuthRelyingOptions
  clientSecret: (c) => c.env.AUTH_CLIENT_SECRET
  an AUTH service binding to the auth host's back-channel entrypoint
```

**Every URI is exact and https.** A dev origin is an https devbox host, so no `localhost` or `http` URI is accepted. `--redirect-uri` is
required and repeatable; `--post-logout-uri` is repeatable. `--secret-name` names another provided secret than `AUTH_CLIENT_SECRET`, and
`--app-env` with `--target remote` sets it on that environment's Worker.

**The admin pages' registration rules hold here too**, through the same `isClientSlug`, `checkClientName` and `checkClientUris`. A slug is 1 to
64 lowercase letters, digits and hyphens, neither starting nor ending with a hyphen. `--name` is 1 to 100 characters. Each URI flag takes at most
10 URIs, none repeated and each at most 2048 characters.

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

---

## See also

- [`src/auth/issuer/README.md`][issuer-readme] — the auth host that reads the clients these verbs register
- [`src/auth/relying/README.md`][relying-readme] — the app's half: the options the client id and secret go into
- [`src/tooling/cf/README.md`][cf-readme] — `forge cf secret set`, which every secret here is set through

[cf-readme]: ../cf/README.md
[db-readme]: ../db/README.md
[issuer-readme]: ../../auth/issuer/README.md
[relying-readme]: ../../auth/relying/README.md
