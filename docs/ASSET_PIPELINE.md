---
title: Asset Pipeline
description: "The asset pipeline and its config, change detection, the runtime manifest namespace, and the generated assets module the build exists to write."
audience: consumer
---

# Asset pipeline

> Owns the build-time asset surface (`tooling/assets`) and its config, the one runtime namespace the pipeline writes for (`assets`), and the
> generated module both ends at. Everything under `src/tooling/` runs on a developer's machine, never in a Worker; membership in that container _is_
> the exemption from the Web-APIs-only rule ([`NAMESPACES.md`][n-4a] §4a).
>
> Reader: a contributor who changes the asset build, or a consuming app that configures one and reads the module it writes.
>
> Defers to: [`BUILD_TOOLING.md`][bt] for the CLI framework, the verification gate and the release workflow that drive it;
> [`LIBRARY_ARCHITECTURE.md`][la-1d] §1d for that exemption, and [`FORGE_STRUCTURE.md`][fs-3c] §3c for the optional build peer dependencies.

---

## 0. Quick Reference

- §1 Declaring the assets config: the typed entry point, and how the config is loaded
- §1a defineAssetsConfig — the typed entry point: the canonical entry point, which types and does not validate
- §1b AssetsConfig type shape: who owns the field list, and the one field readers mis-guess
- §1c loadConfig — config resolution: resolving `assets.config.ts` under the root's `config/`, and refusing a missing one
- §2 `tooling/assets` runs the build pipeline: the build functions and change detection
- §2a Build functions — orchestration: `buildAll`, the per-stage slice rule, and the absence of globs
- §2b Hash and change detection: opt-in content hashing, and why the state helpers go unused
- §2c The namespace orchestrates builders and is not one: the drives-one/is-one routing rule, and where the compute half went
- §2d listAssetInputs reads what the build reads: every input traced from the builders with the build's own options, and why it rejects
- §3 assets — the runtime namespace: resolving logical names to hashed paths
- §3a createManifest — content-hashed paths: a record and a prefix, not a directory scan
- §3b createSpriteRegistry — sprite sheet URL lookup: group name to sheet URL, and what it is not
- §4 Generated assets module: the git-ignored artifact the build exists to write
- §4a The ordered stages and the two codegen passes: why codegen straddles `buildJS`
- §4b Build and types artifacts are shape-identical: the header split and the idempotent write
- §4c The emitted glyph union — the ForgeIcon seam: the name a consumer spells in type position
- §4d The service Worker's input record: what a build read for `sw.js`, and the row that holds the worker to it

---

## 1. Declaring the assets config

### 1a. defineAssetsConfig — the typed entry point

`defineAssetsConfig` is the canonical entry point: `assets.config.ts`, in the app's `config/` directory, exports a call to it as `assetsConfig`
([`CONFIG_BASELINE.md`][cb-6] §6). `src/tooling/assets/README.md` carries the example.

**It types, it does not validate.** It is the identity function over `AssetsConfig`; the schema runs in `loadConfig`, which `v.parse`s the imported
module into a `ResolvedConfig` with every optional field defaulted. A mistyped config therefore fails at _load_ time, in the CLI. That is the only
point at which a config file can be checked, because nothing imports it before then.

`paths.publicDir` is the single output root, and every artifact lands under it. That includes JS bundles, whose subdirectory is set per bundle
(`js.bundles[].outdir`) rather than globally. `paths.publicPrefix` is the URL prefix the manifest resolves against (§3a).

### 1b. AssetsConfig type shape

**The config shape is owned by `src/tooling/assets/types.ts`** — the valibot schemas there _are_ the type, via `InferInput`, and
`src/tooling/assets/README.md` teaches the choices a config makes. This document enumerates none of it.

One field is named here because readers reliably guess it wrong: **`sprites` is a record of named groups, and a group lists its files explicitly** —
`sources[].path` plus `sources[].files` — and **takes no glob** (§2a).

### 1c. loadConfig — config resolution

**`loadConfig` resolves `configPath` against the `root` it is handed; it does not search.** An omitted path means `assets.config.ts` in that root's
`config/` directory and nothing more, with no walk up the tree. An absent default is refused, with the path it looked for. A `configPath` naming a
file that does not exist is refused too, so a typo never reads as an empty pipeline. [`BUILD_TOOLING.md`][bt-2h] §2h
states the rule this is an instance of.

---

## 2. `tooling/assets` runs the build pipeline

### 2a. Build functions — orchestration

`buildAll` runs every configured stage in the order §4a fixes, then writes the generated module and `_headers`. **Each per-stage function takes its
own slice of the config, never the whole config**; `src/tooling/assets/pipeline.ts` is the stage sequence and
`src/tooling/assets/README.md` teaches driving them.

**A sprite group takes no glob.** It names every file it contains: a `sources[].path` (a directory or an `http(s)` base) and a `files` list of bare
names or `{ key, file }` pairs. The symbol set is therefore stated in the config, so the glyph-name union generated from it (§4) changes only
when a human edits that list. A glob would let a file that appears on disk silently widen a published type.

<!-- rule:forge-asset-sprite-refusal --> The union is generated from the config rather than from what was produced, so a skipped source would
typecheck at every call site and render a blank `<use>` in production. That makes it the one shape a build may never pass.

**The same no-glob rule holds for the icon rules in the `_headers` file `buildAll` writes**, for a second reason. Cloudflare applies _every_
matching rule and joins a repeated header with a comma. One `/static/*` glob that overlaps the per-file icon rules would therefore hand the manifest
a `Cache-Control` that carries both values. `emitHeaders` therefore emits one rule per icon output. The rationale sits at
`src/tooling/assets/pipeline.ts`, and `src/tooling/assets/README.md` says what a caller sees of it.

`buildAll` is the standard entry for CI and `package.json` scripts. The per-stage functions exist because the CLI exposes each as its own
subcommand, so a developer can rerun one stage alone on an unhashed build. Only `buildAll` re-emits the generated module and `_headers` that
name a hashed file, so a stage refuses to run while its hashed outputs are present, rather than delete what those files name.

### 2b. Hash and change detection

Content hashing (`src/tooling/assets/hash.ts`) is **opt-in with `--minify`**: an unhashed build emits logical
filenames and the manifest maps each key to itself. Hashes are taken from the _emitted_ file, not its sources, so an output that compiles to
identical bytes keeps its URL. The `_headers` file that `buildAll` writes claims `immutable` only for a file that was hashed: one rule per hashed
CSS, sprite and JS output, and one per bundle's `chunks/` directory. **The `publicPrefix` rule sets no `Cache-Control` under hashing**, because a
copied file, raster or font sits under it with a stable name, and a year-long `immutable` would pin a changed logo in every browser that fetched it.
Such a file keeps the platform's revalidating default. The two rules never set one header twice, for the comma-join reason in §2a.

**The `_headers` rule path is `paths.publicPrefix`, not a literal.** `emitHeaders` normalizes the prefix exactly as `createManifest` does: it strips
one trailing slash, so `"/"` degrades to `/*`. The build-time cache rule and the runtime manifest URL are the same path, and a disagreement between
them is invisible. The build stays green, and the only symptom is a cache-miss rate in production.

**The incremental-state helpers in `src/tooling/assets/state.ts` are published but unused by the pipeline.** No forge build path calls them, and
`buildAll` re-runs every configured stage unconditionally. Their contract is a state file the _consumer_ names — forge bakes in no path for one.
The only build state forge writes is the service worker's input record (§4d), which the gate reads and no build consults. What makes a repeat
build cheap for the one artifact that matters is the skip-if-identical write in §4, not stored hashes.

### 2c. The namespace orchestrates builders and is not one

**`src/tooling/assets` drives external builders; a module that computes the artifact itself does not belong to it.**
`src/tooling/assets/pipeline.ts` owns the stages. Each one resolves config, drives its builder, and reports. That is the whole warrant for the
build-time exemption [`LIBRARY_ARCHITECTURE.md`][la-1d] §1d grants, and [`LIBRARY_ARCHITECTURE.md`][la-1e] §1e states that exemption as
**reachability**, not as a path glob: no Worker-executed entry point reaches these modules.

Reachability cuts both ways: it admits a Node-API shell into `src/tooling/assets`, and it declines an algorithm that merely happens to run at build
time. A module that computes rather than orchestrates has no external tool behind it, so nothing about `src/tooling/assets` explains why it would
live there.

**The compute half lives under `src/ui/assets/build/`**, where the artifact each module produces is already the subject of the surrounding
namespace. `color.ts` shows this most plainly, because `ui/contracts/theme/color.ts` already owns the same arithmetic ([`THEME_GENERATION.md`][tg]
§2b). The compute half carries its own `./ui/assets/build` subpath rather than sitting behind `./ui/assets`, so a Node-API import cannot reach a
consumer who took the parent barrel for runtime-safe.

The PDF engine's two compute modules follow the same rule: `convertSvgToMark`, which converts a letterhead mark, and `readPostScriptName`, which
reads a face's `name` table, live under `src/render/pdf/build/` and are imported from `@y-core/forge/render/pdf/build`. `buildMarks` and the font
build drive them.

`sprites.ts` sits on both sides of the line: `convertSvgToSymbol` and its sanitizer compute, so they live with the rest of the compute half, while
`buildSprites`, which fetches, hashes, writes and renames, is orchestration and stays in `src/tooling/assets`. Housing them together would make
`ui/assets/build` and `tooling/assets` import each other at value, where today `ui/assets/build` imports `tooling/assets` for types only.

**The routing question for anything new: does this drive an external builder, or is it one?** If it drives one, it goes to `src/tooling/assets`. If
it is one, it goes to the namespace that owns the artifact.

### 2d. listAssetInputs reads what the build reads

**`listAssetInputs(root, assetConfigPath, files)` answers which repository files an asset build reads**, so the gate can tell when what the browser
loads could have changed. It asks each builder rather than predicting it:

- **A JS bundle and the service worker** are traced by esbuild with `write: false` and `metafile: true`, from the options the build itself uses.
  `jsBuildOptions` in `src/tooling/assets/js.ts` and `serviceWorkerBuildOptions` in `src/tooling/assets/service-worker.ts` are those options, and
  `buildJS` and the service-worker build call the same functions. A second copy of the options would let the trace and the build drift apart
  silently, and the gate would then narrow a row past a file the bundle really reads.
- **A CSS entry** reads as every stylesheet Tailwind's `compile` loads, plus each file in `files` that the entry's `@source` lines cover. A
  directory source covers every listed file beneath it, which is more than Tailwind's own scanner reads. That excess can only run a row whole when
  it did not need to, and never narrows one. A stylesheet that leaves automatic detection on covers every listed file.
- **Every other stage** reads as the local paths the config states for it. `statedInputs` in `src/tooling/assets/inputs.ts` owns which fields
  those are.
- **The config module**: its `importClosure`, which reaches every module the config imports.

**`node_modules` is left out.** A dependency upgrade changes `bun.lock`, a gate input that already runs every row whole.

**An input that does not resolve rejects rather than being skipped**: a config path missing from disk, or a stylesheet import that resolves to
nothing. The caller then runs the row whole, which is the safe direction for a reach the function could not compute.

---

## 3. assets — the runtime namespace

### 3a. createManifest — content-hashed paths

**`createManifest` reads nothing**: no filesystem and no directory listing. That is what makes it legal in a Worker. The mapping is baked into the
generated module at build time (§4), and views import that module's `assets` instance rather than construct a manifest.

An unmapped key resolves to itself under the prefix rather than throwing, so a missing entry degrades to a 404 a developer can read
rather than a 500.

### 3b. createSpriteRegistry — sprite sheet URL lookup

**`createSpriteRegistry` resolves a sprite _group name_ to that sheet's public URL** and parses no SVG; an unknown group name **throws**, because a
sprite URL that silently resolves to nothing renders every glyph on the page as an empty `<use>`.

Symbol-level data lives elsewhere: the per-symbol `viewBox` is generated into the `*_META` const at build time (§4), and a glyph's inner markup at
runtime is `@y-core/forge/ui/assets` (`src/ui/README.md`).

---

## 4. Generated assets module

**The build's real product is a TypeScript file.** `buildAll` and `forge assets gen types` both end by writing one module. It carries the manifest
mapping, one `viewBox` const per sprite group, one bound icon component per group, and the glyph-name union those components are typed on.
Everything the runtime knows about the build, it knows by importing that module; nothing reads the output directory. `src/tooling/assets/README.md`
owns how to author against it.

**The path is `.forge/assets.ts` unless `--out` overrides it, and the directory is git-ignored.** Every content hash in it churns on each production
build, so committing it would put a file no human edits into every diff and would let a stale copy typecheck green against assets absent from the
current build. A consuming app imports it as `@assets`, which `src/tooling/assets/README.md` sets up.

### 4a. The ordered stages and the two codegen passes

**`src/tooling/assets/pipeline.ts` owns the stage sequence** and is authoritative over it. These properties of the order are decisions rather than
incidents:

- **Codegen runs twice, before and after `buildJS`.** esbuild resolves the `@assets` alias while bundling, so a bundle importing the manifest needs
  the module to _already exist_. The first pass exists only to make the second pass's inputs bundleable. The second pass then rewrites it with
  the JS bundle keys the first pass could not know.
- **The service worker runs last, after the second pass.** Its precache list (the app shell) and its version (a digest of every file under
  `publicDir`) are known only once `buildJS` returns and the tree is complete. Both are injected as the module the worker imports from
  `@y-core/forge/assets/precache`. They are never patched into the output and never into another bundle, because a client bundle that carried them
  would change the hashes the list names. It is written unhashed to `sw.js` at the deploy root, because a worker's URL is its identity and its
  directory its scope, and a `sw.js` without the build's banner is never deleted.
- **Cursors run after CSS.** Baking a cursor value means reading the emitted stylesheet for the custom properties it resolved, and that
  stylesheet exists only once the CSS stage has written it under a name the manifest holds.

The first pass is why a _clean_ checkout still typechecks: `forge assets gen types` (§4b) writes the same module from the config alone, so
`bun check` never depends on a toolchain having run.

### 4b. Build and types artifacts are shape-identical

`generateAssetsModule` is the one template both entry points go through: `buildAll` with `BUILD_HEADER`, `generateAssetsTypes` with `TYPES_HEADER`
and a placeholder manifest synthesized from the config.

<!-- rule:forge-types-artifact-same-shape --> The invariant exists because a typecheck run against the types-only artifact makes a claim about the
build artifact. A shape difference would let a green typecheck ship against a module the build emits differently. The headers keep a human
from mistaking one for the other: the types-only header says in plain words that every path is unhashed and every `viewBox` empty.

**The write is skipped when the content is byte-identical.** Codegen compares against the file on disk and returns without writing, so an unchanged
build does not touch the mtime. That keeps the twice-per-build codegen from retriggering every watcher, typechecker and dev server downstream.

**`gen types` is non-destructive, and the shape identity is what makes it so.** The gate runs it on every verify against the path a build writes, so
it compares the two artifacts' `structuralSignature` and keeps a build artifact that still fits the config. A build artifact that describes a
config that has moved on is rewritten, so a stale build is never pinned. `buildAll` always writes.

<!-- rule:forge-assets-test-logical-name --> A test asserting a digest or a rendered `viewBox` passes after a build and
fails after `gen types`.

**The emitted faces module is the exception, and deliberately carries no types-only variant.** A `fonts.emit` block writes the built subsets, with
bytes, glyph ids, advances and kerning inlined, as a TypeScript module a Worker can import. A Worker cannot read from the asset tree, and fetching
a face at request time would put a font parser or a round trip on the render path. Unlike a CSS or JS entry, a face is derivable from the
config and `node_modules` alone. It has no dependency on the built output tree and no content hash to blank, so a placeholder version has
nothing to stand in for. Both `buildAll` and `generateAssetsTypes` therefore emit the _real_ module, byte-identically, so a
clean checkout typechecks and tests against embedded faces with no asset build in the gate.

**A face the config names but the build did not produce is a refusal, not a gap in the module.** A family with no subset, a weight the family was
not built at, and a `defaults` entry that names a face nothing is called each fail the build. The failure comes where the config is wrong, not at
the render that discovers a missing face. The module's two export names are config too, so a consuming app spells them in its own domain rather than
adapting to forge's default.

**The guard keeps `gen types` from degrading the manifest; `validate-asset-manifest` catches it being ahead of the tree for any other reason**, such
as a `public/` nobody rebuilt, a pruned hashed output or a hand-edited artifact. The check asserts one thing: every `DATA` value resolves to a file
under `publicDir`. A types-only artifact passes a `static` run, because its identity paths deliberately do not exist. It fails every tier above
`static`, where a green result on an artifact nobody built is the 404 the check exists to prevent.

### 4c. The emitted glyph union — the ForgeIcon seam

Per sprite group, codegen emits a **glyph-name union**, `${Pascal}IconName`, alongside the `*_META` const and the `${Pascal}Icon` component bound
to it. The union's members are the group's symbol keys with the group's prefix stripped. The union is derived from the same `meta` keys `createIcon`
narrows its `name` prop against, so the two cannot disagree.

**It exists to be usable in type position.** `createIcon` already infers the narrow component type at the _value_ site, but a consumer writing a
props interface (`icon: ForgeIcon<G>`) needs the union as a name it can spell. Without one, the consumer hand-maintains a literal union beside the
sprite config: a second copy of the glyph list that drifts the first time a glyph is added. `ForgeIcon` declares no default for its parameter, so
the widening a missing union invites does not compile ([`FORGE_REVIEW.md`][fr-3b] §3b).

<!-- rule:forge-no-generated-assets-import --> Forge's own glyph list is a separate fact with its own owner: `src/ui/assets/glyphs.ts` enumerates
it, `src/ui/assets/types.ts` derives `ForgeUiIconName` from that list, and `@y-core/forge/ui/assets` publishes both, so a component names the
glyphs it requires itself.

### 4d. The service Worker's input record

**A build that writes `sw.js` also records what it built it from, in `sw.inputs.json` beside the generated module.** `ServiceWorkerRecord` in
`src/tooling/assets/types.ts` owns the fields; the record holds:

- the entry, the worker, and the worker's SHA-256;
- a digest of every esbuild option the worker builds with, its precache data and output path aside, and the `--minify` the build was given;
- the SHA-256 of every file esbuild's metafile says the bundle read. `node_modules` is included, so a forge upgrade marks the worker stale too.
  The precache module is left out, because the build supplies it;
- the SHA-256 of the files that decide how those imports resolve: the root `tsconfig.json` and every file it `extends`, or a marker that it is
  absent, the app's `package.json` or a marker that it is absent, and the `package.json` of each package that supplied an input, installed or a
  symlinked workspace package. With no `package.json` at the root, the nearest one above it is recorded too, since that one resolves `#`
  imports. esbuild reads no `bunfig.toml`.

A build with no `js.serviceWorker` deletes the record along with the worker. Only the worker is recorded: the client bundles carry no record.

<!-- rule:forge-sw-record-beside-module --> A record inside the module would break the shape it shares with its types-only twin (§4b), which has no
input list to mirror. Also, a worker that imports `@assets` reads the module, so a digest stored inside it would be one of its own inputs.

**`validate-service-worker` holds the built worker to the record without building anything.** It runs on `static`, after
`validate-asset-manifest`, and so before any test that imports the built `sw.js`. It rehashes the recorded files. Each of these fails every
tier, naming the file and the rebuild, and `src/tooling/gate/checks/service-worker.ts` owns the list:

- an input or resolution file that changed or is gone, or a `tsconfig.json` or `package.json` where the record says there was none;
- a recorded path that is not a file;
- a `sw.js` that is missing, or is not the file the record names;
- a config that now builds a different entry, writes the worker somewhere else, or builds it with other options. The check reads the options
  through the same function the build does, with the config loaded under the same environment.

With no record, the check passes `static` alone and fails every tier above it, for the same reason the manifest row does (§4b). A new import
becomes an input only through an edit to a file already recorded, which is why the check can skip esbuild. These changes stay unseen:

- a new file that shadows an existing import without any input being edited, such as `prune.tsx` beside `prune.ts`;
- a resolution file the record does not name, such as a `tsconfig.json` in a subdirectory or a `package.json` field outside the packages that
  supplied an input.

[bt]: ./BUILD_TOOLING.md
[bt-2h]: ./BUILD_TOOLING.md#2h-roots-are-stated-or-derived-never-discovered
[cb-6]: ../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[fr-3b]: ./FORGE_REVIEW.md#3b-tier-2--pattern-sweep-with-triage
[fs-3c]: ./FORGE_STRUCTURE.md#3c-peer-dependencies-for-build-tools
[la-1d]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1d-web-apis-only-in-runtime-code
[la-1e]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1e-the-build-time-exemption-is-reachability
[n-4a]: ./NAMESPACES.md#4a-leaf-namespace-rules
[tg]: ./THEME_GENERATION.md#2b-one-oklab-conversion-two-gamut-policies
