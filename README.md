---
title: Forge
description: "A Web standards platform for server-rendered applications on Cloudflare Workers, shipped as TypeScript source with no build step."
---

# `@y-core/forge`

forge is one package for building a server-rendered application on Cloudflare Workers against Web APIs. It covers routing, validation, sessions,
identity, storage, JSX rendering, a Tailwind component library with htmx and islands, and a `forge` command for assets, D1, Cloudflare and the
verification gate. It is pre-1.0, so a breaking change ships without a deprecation shim; read the **Breaking Changes** section of
[`CHANGELOG.md`](CHANGELOG.md) before you upgrade.

## Getting started

Install the tarball attached to a GitHub release, with `<version>` replaced by the release you pin
([`FORGE_CONSUMPTION.md`](warden/canon/apps/FORGE_CONSUMPTION.md#4c-upgrading-the-library) §4c):

```bash
bun add https://github.com/y-core/forge/releases/download/v<version>/y-core-forge-<version>.tgz
```

forge ships `.ts` and `.tsx` source, so bundle with a tool that compiles them: esbuild, Bun, Vite or Wrangler. Extend the
`@y-core/forge/tooling/tsconfig.app.json` preset from your `tsconfig.json`
([`CONFIG_BASELINE.md`](warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base) §1), then build your first Worker with
[`createApp`](src/app/README.md). Install `wrangler`, an optional peer dependency, before you run `forge db` or `forge cf`.

Import from `@y-core/forge/<subpath>`, never from a package forge wraps. The `exports` field of `package.json` lists every subpath.

## Choosing a subpath

Each subpath's `README.md` teaches its use.

- Requests: [`app`](src/app/README.md), [`router`](src/router/README.md), [`context`](src/context/README.md),
  [`config`](src/config/README.md), [`validation`](src/validation/README.md), [`form`](src/form/README.md),
  [`result`](src/result/README.md), [`relax`](src/relax/README.md)
- Security and identity: [`security`](src/security/README.md), [`session`](src/session/README.md), [`auth`](src/auth/README.md),
  [`crypto/keyring`](src/crypto/README.md)
- Responses: [`http`](src/http/README.md), [`html`](src/html/README.md), [`render`](src/render/README.md), [`ui`](src/ui/README.md),
  [`assets`](src/assets/README.md), [`site`](src/site/README.md)
- Storage, services and logs: [`storage`](src/storage/README.md), [`services`](src/services/README.md),
  [`logging`](src/logging/README.md)
- Tests: [`testing`](src/testing/README.md), [`tooling/playwright`](src/tooling/playwright/README.md)
- Commands: [`tooling/assets`](src/tooling/assets/README.md), [`tooling/db`](src/tooling/db/README.md),
  [`tooling/cf`](src/tooling/cf/README.md), [`tooling/gate`](src/tooling/gate/README.md),
  [`tooling/release`](src/tooling/release/README.md), [`tooling/curate`](src/tooling/curate/README.md),
  [`tooling/lint`](src/tooling/lint/README.md), [`tooling/cli`](src/tooling/cli/README.md),
  [`tooling/term`](src/tooling/term/README.md), [`forge auth`](src/tooling/auth/README.md)
- The governing corpus and its checks: [`warden`](warden/README.md)

## Running the commands

The package installs two binaries, `forge` and `warden`. `forge <command> --help` lists a command's verbs and flags. Wire them into the script set
every application shares ([`CONFIG_BASELINE.md`](warden/canon/apps/CONFIG_BASELINE.md#4-the-script-set) §4), and run `bun run verify:edit`
while you write.

The rulings behind each subpath live in [`docs/`](docs/), and the canon every repository shares lives under `warden/canon/`.

## Security

Report a vulnerability privately, as [`SECURITY.md`](SECURITY.md) says.

## License

MIT: see [LICENSE](LICENSE). It covers everything the package ships, including the design corpus in `src/ui/design/`.
