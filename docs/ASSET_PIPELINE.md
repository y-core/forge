---
title: Asset Pipeline
description: "The asset pipeline and its config, change detection, the runtime manifest namespace, and the generated assets module the build exists to write."
audience: consumer
defers:
  - docs/BUILD_TOOLING.md
  - docs/FORGE_STRUCTURE.md
  - warden/canon/libs/LIBRARY_ARCHITECTURE.md
  - src/tooling/assets/README.md
  - src/assets/README.md
---

# Asset pipeline

## 1. Declaring the assets config

**`defineAssetsConfig` types the config and does not validate it.** `loadConfig` parses the module when the CLI loads it, the first point at which
anything imports the file. `src/tooling/assets/types.ts` owns the shape.

**`loadConfig` resolves `configPath` against the root it is handed and does not search**
([`BUILD_TOOLING.md`](BUILD_TOOLING.md#2h-roots-are-stated-or-derived-never-discovered) §2h). A named file that does not exist is refused, so a typo
never reads as an empty pipeline.

## 2. `tooling/assets` runs the build pipeline

### 2a. Build functions — orchestration

**`buildAll` runs every configured stage, then writes the generated module and `_headers`, and each per-stage function takes only its own slice of
the config.** The per-stage functions exist so the CLI can rerun one stage on an unhashed build. Only `buildAll` re-emits the files that name a
hashed output, so a stage refuses to run while its hashed outputs are present rather than delete what those files name.

**A sprite group takes no glob**: it names every file it contains, so the glyph-name union generated from it (§4) changes only when a human edits
that list. A glob would let a file that appears on disk silently widen a published type.

<!-- rule:forge-asset-sprite-refusal --> The union comes from the config, not from what the build produced, so a skipped source would typecheck at
every call site and render a blank `<use>` in production.

**`emitHeaders` writes one `_headers` rule per icon output, never a glob.** Cloudflare applies every matching rule and joins a repeated header with
a comma, so an overlapping `/static/*` rule would hand the manifest a `Cache-Control` that carries both values.

### 2b. Hash and change detection

**Content hashing is opt-in with `--minify`, and each hash is taken from the emitted file**, so an output that compiles to identical bytes keeps its
URL. **`_headers` claims `immutable` only for a hashed file.** A copied file, raster or font under `publicPrefix` keeps a stable name, and a
year-long `immutable` would pin a changed logo in every browser that fetched it. **The rule path is `paths.publicPrefix`, normalized as
`createManifest` normalizes it**, because a disagreement between the cache rule and the runtime URL stays green and shows only as a cache-miss rate.

**`paths.publicPrefix` is an absolute path or an `https://` origin, and anything else is refused at load**, because a relative prefix makes a rule
Cloudflare discards and a URL that resolves against the page. An origin gets no asset rule: the CDN serves those files, and its host reads no
`_headers` of this deploy.

**The incremental-state helpers in `src/tooling/assets/state.ts` are published but unused by the pipeline**: `buildAll` reruns every stage, and
forge bakes in no state path. A repeat build is cheap through the skip-if-identical write (§4b), not through stored hashes.

### 2c. The namespace orchestrates builders and is not one

**`src/tooling/assets` drives external builders; a module that computes the artifact itself belongs to the namespace that owns the artifact.**
[`LIBRARY_ARCHITECTURE.md`](../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1e-the-build-time-exemption-is-reachability) §1e grants the build-time
exemption by reachability, not by path, so it admits a Node-API shell here and declines an algorithm that merely runs at build time.

**The compute half lives under `src/ui/assets/build/`**, beside the color arithmetic that `@y-core/forge/ui/contracts/theme` publishes
([`THEME_GENERATION.md`](THEME_GENERATION.md#2b-one-oklab-conversion-two-gamut-policies) §2b). It has its own `./ui/assets/build` subpath, so a
Node-API import cannot reach a consumer who took `./ui/assets` for runtime-safe. The PDF engine's compute modules are
`@y-core/forge/render/pdf/build` by the same rule. `sprites.ts` splits along the line: `convertSvgToSymbol` computes and lives with the compute
half, and `buildSprites` orchestrates and stays here, so `ui/assets/build` imports `tooling/assets` for types only.

### 2d. listAssetInputs reads what the build reads

**`listAssetInputs` asks each builder which files it reads rather than predicting it**, so the gate can tell when what the browser loads could have
changed. The trace of the bundles and the service worker runs esbuild with the option builders the build itself calls, `jsBuildOptions` and
`serviceWorkerBuildOptions`. A second copy of the options would let the gate narrow a row past a file the bundle reads. **An input that does not
resolve rejects**, and the caller runs the row whole, the safe direction.

## 3. assets — the runtime namespace

**`createManifest` reads nothing**, which is what makes it legal in a Worker: the mapping is baked into the generated module (§4). An unmapped key
degrades to a 404 a developer can read rather than a 500. An unknown sprite group throws, because it would render every glyph on the page as an
empty `<use>`.

## 4. Generated assets module

**The build's real product is a TypeScript module**, written by `buildAll` and by `forge assets gen types`. The runtime knows the build only by
importing it, and nothing reads the output directory. **It is `.forge/assets.ts` and git-ignored**, because every content hash churns on each
production build, and a committed stale copy would typecheck green against assets the current build lacks.

**`src/tooling/assets/pipeline.ts` owns the stage order, and the order carries these decisions:**

- **Codegen runs before and after `buildJS`.** The first pass creates the module that esbuild resolves the `@assets` alias to while bundling, and
  the second adds the bundle keys the first could not know.
- **The service worker runs last.** Its precache list and version are known only once the tree is complete. They reach the worker as the
  `@y-core/forge/assets/precache` module, never patched into a bundle, because a client bundle carrying them would change the hashes the list names.
  `sw.js` is written unhashed at the deploy root, because a worker's URL is its identity and its directory its scope.
- **Cursors run after CSS**, because baking a cursor reads the emitted stylesheet.

**Per sprite group, codegen emits a `${Pascal}IconName` union**, so a consumer can spell the glyph set in type position (`icon: ForgeIcon<G>`)
rather than hand-keep a second list that drifts. `ForgeIcon` declares no default for its parameter, so the widening a missing union invites does not
compile ([`FORGE_REVIEW.md`](FORGE_REVIEW.md#3b-tier-2--pattern-sweep-with-triage) §3b).

<!-- rule:forge-no-generated-assets-import --> Forge's own glyph list is a separate fact with its own owner: `src/ui/assets/glyphs.ts` enumerates it
and `@y-core/forge/ui/assets` publishes it, so a component names the glyphs it requires itself.

### 4b. Build and types artifacts are shape-identical

`generateAssetsModule` is the one template both entry points go through: `buildAll` with `BUILD_HEADER`, and `generateAssetsTypes` with
`TYPES_HEADER` and a placeholder manifest synthesized from the config. A clean checkout therefore typechecks with no toolchain run.

<!-- rule:forge-types-artifact-same-shape --> A typecheck against the types-only artifact makes a claim about the build artifact, so a shape
difference would let a green typecheck ship against a module the build emits differently. The headers keep a human from mistaking one for the other.

**`gen types` keeps a build artifact that still fits the config**, because the gate runs it on every verify against the path a build writes.

<!-- rule:forge-assets-test-logical-name --> A test asserting a digest or a rendered `viewBox` passes after a build and fails after `gen types`.

**The emitted faces module has no types-only variant.** A Worker cannot read the asset tree, so a `fonts.emit` block inlines the built subsets as a
module. A face depends only on the config and `node_modules`, with no hash to blank, so both entry points emit the real module byte-identically. **A
face the config names but the build did not produce fails the build**, where the config is wrong, not at the render that finds it missing.

**`validate-asset-manifest` holds every `DATA` value to a file under `publicDir`.** A types-only artifact passes `static`, where its paths
deliberately do not exist. It fails every tier above, where a green result on an artifact nobody built is the 404 the check exists to prevent.

### 4d. The service Worker's input record

**A build that writes `sw.js` records what it built it from in `sw.inputs.json`, beside the generated module.** `ServiceWorkerRecord` in
`src/tooling/assets/types.ts` owns the fields. The record includes `node_modules` inputs, so a forge upgrade marks the worker stale too, and the
files that decide how imports resolve.

<!-- rule:forge-sw-record-beside-module --> A record inside the module would break the shape it shares with its types-only twin (§4b), which has no
input list to mirror. A worker that imports `@assets` also reads the module, so a digest stored inside it would be one of its own inputs.

**`validate-service-worker` rehashes the recorded files instead of building**, at `static`, so it runs before any test imports the built `sw.js`.
`src/tooling/gate/checks/service-worker.ts` owns what fails. A new import becomes an input only through an edit to a recorded file, which is why the
check can skip esbuild. It does not see a new file that shadows an existing import, such as `prune.tsx` beside `prune.ts`. Nor does it see a
resolution file the record does not name, such as a `tsconfig.json` in a subdirectory.
