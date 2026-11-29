# `@y-core/forge`

forge is a Web standards platform for server-rendered web applications. It is built on Web APIs and deploys on **Cloudflare Workers**. This README
is for a developer who is deciding whether to use forge, and who then wires up a first Worker with it.

forge covers the whole path that a request takes: routing, middleware, validation, sessions, identity and storage. It also covers the HTML that goes
back: a JSX runtime that renders inside the Worker, a Tailwind component library, HTMX for fragment swaps, and an island runtime for the parts that
need a script.

A command layer sits around the application. `forge` builds assets, migrates D1, reconciles Cloudflare bindings, cuts releases and runs the
verification gate. `warden` serves the governing corpus that the gate holds the code to.

```bash
bun add @y-core/forge
```

forge ships raw TypeScript and TSX. It has no build step, no `dist/` and no emitted `.d.ts`. Your bundler is the only compiler in the chain.

---

## Why not reach for a framework

The frameworks worth comparing forge to solve a different problem. They abstract over many hosts, and they render into a client runtime. They leave
the rest of an application to you and a directory of scripts: identity, migrations, bindings and the release. forge trades away the host abstraction
and the client runtime on purpose, and takes on the rest.

### Built on Web APIs, deployed on Workers

forge's runtime source is written against the Web Platform and nothing else. `tsconfig.json` includes no `@types/*` at all, neither Node's nor
Cloudflare's. A Node or Bun global in runtime source is therefore a **compile error**, not a portability bug found at deploy time. forge's own
structural interfaces (`D1DatabaseLike`, `KVNamespaceLike`, `R2BucketLike`) type even the storage bindings. That is how
`@y-core/forge/testing` satisfies them with in-memory fakes.

The language runtime does not tie forge to Cloudflare. The platform contract that forge is shaped for does: the `export default { fetch }` module
entry, `env` bindings, `executionCtx.waitUntil`, and the services reached through them (D1, KV, R2, the rate-limiter binding, the `ASSETS`
fetcher, Turnstile). That contract is native on Workers, and Workers is the host that forge ships ready to deploy on.

Any runtime that carries the same Web globals (Node, Deno, Bun) will execute this code. forge does not ship the adapter. You would supply the entry
shim, an implementation of each binding you use, and your own answer for the Cloudflare services behind them. Nothing in the source forbids it, and
nothing in the package does it for you. The command layer is the deliberate exception and runs the other way round: `tooling/*` targets Node and
Bun, and a Worker cannot reach it, by design.

### HTML is output, not a hydration payload

`@y-core/forge/render/jsx` renders a JSX tree to a string inside the Worker. It has no virtual DOM, no hydration and no reconciler, and **nothing
from the renderer reaches the browser**. Escaping happens at render time. The renderer sanitizes the scheme of each URL-bearing attribute. It drops
a `style` attribute, because the shipped CSP carries no `style-src 'unsafe-inline'`.

Interactivity then takes the cheapest form that works. Native platform behaviour comes first: `<dialog>`, the Popover and Invoker Commands APIs,
and `<details>`. With them, a dialog, a menu and a tab panel open with no JavaScript at all. HTMX comes next, for swapping server-rendered
fragments.

Only what is left over reaches the island runtime. A scope resumes on the **first interaction inside it**, rebuilds its state into signals, and runs
its setup once. A page that nobody touches runs no controller.

The split rests on import paths, not on convention. `ui/core` reaches neither `document` nor `window` ([`NAMESPACES.md`][ns-5b] §5b). No
Worker-executed file imports `ui/client` (`docs/NAMESPACES.md` §5f), and `validate-ssr-boundary` fails the gate when one does.

### A small, wrapped dependency surface

A forge namespace wraps each runtime dependency that the `dependencies` field of `package.json` lists, so a consumer imports
`@y-core/forge/validation` and never `valibot`. This keeps one version
in play. It also makes a replacement a change inside forge, not a change across every call site.

### What an application ships with is included

Most of forge's surface lives here. This part separates forge from a routing library with a template engine added on:

- **Identity**: sign-in and sign-up, email OTP, passkeys through WebAuthn, an authenticator app, step-up elevation, self-service passkey and email
  management, and an administrative user console. These are mountable pages over a domain that you can also call directly.
- **Submissions**: a byte-capped body read, stateless CSRF, Turnstile verification, and a schema contract that the page and action builders run
  before your handler sees anything.
- **Transport hardening**: CSP with per-request nonces, origin guards, CORS, rate limiting, and a request id that the error page quotes.
- **Storage**: typed, injection-safe clients for D1, KV and R2. Each client answers with a `Result` and does not throw.
- **Operations**: structured logging over pluggable channels, with a mountable log viewer. `robots.txt`, `sitemap.xml` and edge allow-rules come
  from the route map, so nobody maintains them beside it.
- **The build and the deploy**: a content-hashed asset pipeline with a generated typed manifest. Forward-only D1 migrations composed from a declared
  schema, with verified backups and idempotent seeds. Cloudflare account and zone reconciliation that reports before it writes.

### The architecture is proved, not documented

`bun run verify` is one command over the step table that `config/steps.config.ts` declares, and most of what it runs is not a linter. Its
steps prove properties of the architecture: for example, that the export map resolves in both directions, that no namespace has an undeclared
cross-namespace dependency, and that the SSR boundary holds.

`warden` is the other half. The fleet's governing corpus ships inside the package, indexed for BM25 retrieval and served over MCP. An agent in a
consuming repository asks the corpus a question and gets the section that answers it. The agent does not work from a remembered rule.

### What forge is not

forge is not host-agnostic. It arrives ready for one deployment target, and you adapt it to every other target yourself. It is not an SPA or a
hydration-based islands framework. Plain JavaScript cannot consume it, and neither can a `tsc`-style resolver that expects compiled `.js`.

forge is **pre-1.0**, so breaking changes ship without deprecation shims. Before you upgrade, read the **Breaking Changes** section of
[CHANGELOG.md][changelog].

---

## Supported environments

Consuming forge requires a **TypeScript-aware bundler** that resolves `.ts`/`.tsx`: esbuild, Bun, Vite or Wrangler. Configure the bundler with
the forge JSX runtime:

```json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "@y-core/forge/render/jsx" } }
```

The `peerDependenciesMeta` field of `package.json` lists the **optional** peer dependencies. Worker-executed source imports none of them.
`wrangler` is the peer that the database and Cloudflare commands shell out to.

---

## A worked entry point

Cloudflare requires the default export of a Worker to be one object with a `fetch` method. `createApp` is that object. Its wiring hooks run in a
fixed order, so the asset catch-all cannot shadow a route, in whatever order you wrote the fields:

```ts
import { applyMiddlewareChain, createApp, type AssetsFetcher } from "@y-core/forge/app";
import { consoleChannel } from "@y-core/forge/logging";
import { NONCE } from "@y-core/forge/security";

import { appConfig } from "./config";
import { EnvSchema } from "./env.schema";
import { registerRoutes } from "./routes";

export interface Bindings {
  CSRF_SECRET: string;
  ASSETS: AssetsFetcher;
}

export default createApp<Bindings>({
  config: appConfig,
  middleware: (app) =>
    applyMiddlewareChain(app, {
      logging: { channels: () => [consoleChannel()] },
      securityHeaders: { scriptSrc: ["'self'", NONCE] },
      bindings: EnvSchema,
    }),
  routes: registerRoutes,
  assets: true,
});
```

Routes are **data**: a map of names to `{ method, pattern }`, bound to handlers separately. A path therefore exists in exactly one place, and
dispatch, URL generation and middleware wiring all read it. A page pairs a loader with a view. An action pairs a schema with a handler, and forge
already supplies the body read, the bot guard and the parse:

```tsx
import { createHandlerFactory } from "@y-core/forge/app";
import { renderPage } from "@y-core/forge/render/jsx";

import { Home } from "./views/home";

const { definePage } = createHandlerFactory<Bindings, AppConfig>(); // once per app

export const homePage = definePage(routes.home, {
  cache: { maxAge: 300, scope: "public" },
  loader: async (c, config) => ({ greeting: `Hello from ${config.site.name}` }),
  view: (_c, _config, state) => renderPage(<Home greeting={state.data.greeting} />),
});
```

[`src/app/README.md`][app-readme] teaches the rest: the middleware chain, the document shell, the submission pipeline, the error boundary and the
health check.

---

## The request context

Handlers and middleware receive a `RequestContext` from `@remix-run/fetch-router`. At runtime, forge extends it with the Workers `env` and
`executionCtx`, and the `AppContext<Bindings>` type exposes them:

```ts
import { getAppContext, type AppContext } from "@y-core/forge/context";

// `getAppContext` asserts the forge router injected per-request state, and throws a clear error if
// not — instead of yielding an `undefined` env deep inside a handler.
const c = getAppContext<Bindings>(context);
c.env.CSRF_SECRET; // typed Workers bindings
c.executionCtx.waitUntil(promise);
c.request; // the standard Request
c.url.pathname; // parsed URL
```

Custom per-request values use typed accessors, not stringly-keyed `get`/`set`:

```ts
import { contextVar } from "@y-core/forge/context";

const userCtx = contextVar<User>("user");
userCtx.set(context, user);
const current = userCtx.get(context); // throws if unset
const maybe = userCtx.getOptional(context); // undefined if unset
```

---

## The command layer

`forge` assembles its command tree from the first-party commands and from whatever your own `config/commands.config.ts` default-exports through
`defineCommands`. An application's scripts are therefore subcommands, not a directory of loose files:

```bash
forge verify                    # the gate, over config/steps.config.ts
forge assets build --minify     # hashed, cache-busted output plus a generated typed manifest
forge db migrate                # apply pending migrations, forward-only and checksummed
forge db backup                 # a verified artifact you can restore from
forge cf sync                   # report account-binding drift; --commit to create and write back
forge cf gen env                # emit env.schema.ts from wrangler.jsonc + .dev.vars
forge release                   # resolve the version from git, promote the changelog, commit, tag
forge curate ../skeleton        # copy the working tree minus config/features.config.ts's directories and marked lines
```

`forge cf sync` and the Cloudflare zone and lifecycle verbs report by default, and write only when you pass `--commit`. `forge db migrate` and
`forge release` write by default, and report without writing under `--dry-run` and `--dry`. `warden sync`, `warden search` and
`warden serve` are the governance commands: see [warden/README.md][warden-readme].

---

## Testing

Tests live beside the source that they test (`*.test.ts` / `*.test.tsx`) and run directly under Bun with no bundler. `app.request()` builds a
`Request` and dispatches it through the full middleware chain. It awaits any `waitUntil` work before it resolves:

```ts
import { expect } from "bun:test";

const res = await app.request(
  "/api/contact",
  { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ _csrf: token, name: "Jane" }) },
  MINIMUM_ENV,
);

expect(res.status).toBe(200);
```

```bash
bun test                       # all tests
bun test src/form              # one namespace
bun run verify                 # the default tier, `runtime`
bun run verify --only lint     # one step, for the dev loop
bun run verify --list          # print the steps of the selected tier, run none
```

`@y-core/forge/testing` ships the fixtures that a consuming suite would otherwise write by hand: a loaded request context, in-memory D1 and KV
fakes, real CSRF minting, and an SSR render helper. Type checking uses `bun check`, so no `typescript` package is installed.

---

## Namespaces

Import from `@y-core/forge/{namespace}`, never from a package that forge wraps (`LIBRARY_ARCHITECTURE.md` §1a). Each namespace teaches its own
use in the `README.md` beside its barrel. For a nested subpath, that README is in the nearest parent directory. warden's README is
[warden/README.md][warden-readme]. The `exports` field of `package.json` lists the subpaths.

---

## License

MIT: see [LICENSE](LICENSE). The license covers everything that the package ships, including the design corpus in `src/ui/design/`.

[app-readme]: src/app/README.md
[changelog]: CHANGELOG.md
[ns-5b]: docs/NAMESPACES.md#5b-uicore--ssr-components-only
[warden-readme]: warden/README.md
