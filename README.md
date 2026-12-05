---
title: Forge
description: "A Web standards platform for server-rendered applications on Cloudflare Workers, shipped as TypeScript source with no build step."
---

# `@y-core/forge`

You build a server-rendered web application on Cloudflare Workers, and you want routing, validation, sessions, identity, storage and the HTML
that goes back to come from one package written against Web APIs. forge is that package: a JSX runtime that renders inside the Worker, a
Tailwind component library, htmx for fragment swaps, an island runtime for the parts that need a script, and a `forge` command that builds
assets, migrates D1, reconciles Cloudflare bindings, cuts releases and runs the verification gate.

**Status: pre-1.0.** A breaking change ships without a deprecation shim. Before you upgrade, read the **Breaking Changes** section of
[`CHANGELOG.md`][c].

---

## Getting started

forge is published to no registry. You install the released tarball by URL, with `<version>` replaced by the release you pin
([`FORGE_CONSUMPTION.md`][fc-4c] §4c):

```bash
bun add https://pkg-forge.ysite.workers.dev/v<version>/y-core-forge-<version>.tgz
```

forge ships raw TypeScript and TSX, with no `dist/` and no emitted `.d.ts`, so your bundler is the only compiler in the chain. Use one that
resolves `.ts` and `.tsx` — esbuild, Bun, Vite or Wrangler. Your `tsconfig.json` extends the preset `@y-core/forge/tooling/tsconfig.app.json`
by its `node_modules` path, and the preset sets the JSX options; [`CONFIG_BASELINE.md`][cb-1] §1 gives the path, and the gate fails a
`tsconfig.json` that does not extend it. Then wire your first Worker with [`createApp`][app-readme]. The `peerDependenciesMeta` field of
`package.json` lists the optional peer dependencies; `wrangler` is the one the database and Cloudflare commands shell out to.

Import from `@y-core/forge/{namespace}`, never from a package forge wraps. The `exports` field of `package.json` lists every subpath.

---

## Choosing a namespace

Each namespace teaches its use in the `README.md` beside its source.

**Handling a request**

- [`app`][app-readme] — turn a route table, middleware and handlers into the Worker's `fetch` export, with page and action builders
- [`router`][router-readme] — declare routes as data, generate URLs from the same map, and wire middleware onto paths
- [`context`][context-readme] — read `env` and `executionCtx` off the request context, and carry your own values between middleware and handlers
- [`config`][config-readme] — turn raw Worker bindings into a validated config object
- [`validation`][validation-readme] — declare a schema and turn a parse failure into a safe refusal
- [`form`][form-readme] — read a form submission behind a byte cap, CSRF tokens and Turnstile
- [`result`][result-readme] — return a predictable failure as a value instead of throwing it
- [`relax`][relax-readme] — give your own code a development-only behavior that a deploy never bundles

**Securing and identifying users**

- [`security`][security-readme] — CSP with per-request nonces, origin guards, CORS, rate limiting and webhook signatures
- [`session`][session-readme] — cookies and the session lifecycle
- [`auth`][auth-readme] — sign-in, passkeys, one-time codes, step-up and the admin console, as mountable routes over a callable domain
- [`crypto`][crypto-readme] — seal, sign and derive values under your app's own root secret

**Sending a response**

- [`http`][http-readme] — response builders, header values and redirect guards
- [`html`][html-readme] — escape values into markup you build by hand
- [`render`][render-readme] — the renderers: JSX pages and fragments, htmx answers, markdown and PDF
- [`ui`][ui-readme] — the component library, its stylesheet and the browser runtime
- [`assets`][assets-readme] — resolve a logical asset name to its content-hashed URL at request time
- [`site`][site-readme] — `robots.txt`, `sitemap.xml` and an edge allow-list derived from the route map

**Storing and observing**

- [`storage`][storage-readme] — typed clients for D1, KV and R2, and the D1 backups in R2
- [`logging`][logging-readme] — structured logs fanned out to channels, with request logging and a log viewer

**Testing**

- [`testing`][testing-readme] — a loaded request context, in-memory binding fakes, CSRF minting and render helpers
- [`tooling/playwright`][playwright-readme] — the shared Playwright servers and browser projects

**Building, deploying and gating**

- [`tooling/assets`][assets-tooling-readme] — `forge assets build`: hashed static output and a typed asset module
- [`tooling/db`][db-readme] — `forge db`: migrations, seeds, backups and restores for D1
- [`tooling/cf`][cf-readme] — `forge cf`: reconcile Cloudflare bindings and zone rules, and generate the env schema
- [`tooling/gate`][gate-readme] — `forge verify`: the verification gate over your step table
- [`tooling/lint`][lint-readme] — forge's oxlint rules
- [`tooling/release`][release-readme] — `forge release`: resolve the version, promote the changelog, commit and tag
- [`tooling/curate`][curate-readme] — `forge curate`: copy a working tree, keeping or dropping the features you name
- [`tooling/cli`][cli-readme] and [`tooling/term`][term-readme] — build your own commands and terminal output
- [`warden`][warden-readme] — the governing corpus and the checks that hold a repository to it

---

## Reading the rules

The decisions and constraints behind each namespace live in [`docs/`][docs], one numbered document per concern. A README links the sections
that rule on its code. The fleet canon that every repository shares ships under `warden/canon/`.

---

## License

MIT: see [LICENSE](LICENSE). The license covers everything that the package ships, including the design corpus in `src/ui/design/`.

[app-readme]: src/app/README.md
[assets-readme]: src/assets/README.md
[assets-tooling-readme]: src/tooling/assets/README.md
[auth-readme]: src/auth/README.md
[c]: CHANGELOG.md
[cb-1]: warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base
[cf-readme]: src/tooling/cf/README.md
[cli-readme]: src/tooling/cli/README.md
[config-readme]: src/config/README.md
[context-readme]: src/context/README.md
[crypto-readme]: src/crypto/README.md
[curate-readme]: src/tooling/curate/README.md
[db-readme]: src/tooling/db/README.md
[docs]: docs/
[fc-4c]: warden/canon/apps/FORGE_CONSUMPTION.md#4c-upgrading-the-library
[form-readme]: src/form/README.md
[gate-readme]: src/tooling/gate/README.md
[html-readme]: src/html/README.md
[http-readme]: src/http/README.md
[lint-readme]: src/tooling/lint/README.md
[logging-readme]: src/logging/README.md
[playwright-readme]: src/tooling/playwright/README.md
[relax-readme]: src/relax/README.md
[release-readme]: src/tooling/release/README.md
[render-readme]: src/render/README.md
[result-readme]: src/result/README.md
[router-readme]: src/router/README.md
[security-readme]: src/security/README.md
[session-readme]: src/session/README.md
[site-readme]: src/site/README.md
[storage-readme]: src/storage/README.md
[term-readme]: src/tooling/term/README.md
[testing-readme]: src/testing/README.md
[ui-readme]: src/ui/README.md
[validation-readme]: src/validation/README.md
[warden-readme]: warden/README.md
