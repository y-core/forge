---
title: Curating a Demonstrator
description: "Copies a git working tree, keeping or dropping the features you name, with every other byte unchanged: nothing is reformatted or gated, and the copy is no git work tree."
audience: consumer
---

# `@y-core/forge/tooling/curate`

`forge curate` copies your demonstrator's working tree into a fresh directory, leaving out the directories, files, scripts and marked lines of every
feature the copy drops. Name those features in a manifest that imports from this namespace, which runs on Node.js or Bun only:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";
```

## Getting started

Write the manifest as [Writing the manifest](#writing-the-manifest) shows, then copy your tree without a feature, from the repository root:

```bash
forge curate ../my-app --drop showcase
```

The copy keeps every feature you did not drop, and the report lists each directory, file, script and line it left out. Every other byte is unchanged
([`BUILD_TOOLING.md`][bt-6] §6).

## Writing the manifest

Export a manifest as `features` from `config/features.config.ts`, naming each feature a copy may leave out:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export const features = defineFeatures({
  features: {
    // feature:showcase:begin
    showcase: {
      directories: ["src/showcase/", "tests/showcase/"],
      seams: ["src/worker.ts", "src/client/main.ts"],
    },
    // feature:showcase:end
    // feature:db:begin
    db: {
      directories: ["config/db/"],
      files: ["config/db.config.ts"],
      scripts: ["db:migrate", "db:reset"],
      seams: ["src/worker.ts"],
    },
    // feature:db:end
  },
});
```

`directories` are removed whole. `files` are single files outside every feature's directory. `scripts` are `package.json` scripts by name, so keep
one script per line there. `seams` are the files holding the feature's markers. Wrap each entry in its own region, as above, so a copy that keeps
some features trims the manifest to them. Every path is relative to the repository root.

## Declaring what a feature requires

Name the features a feature cannot work without in `requires`, as `contact: { …, requires: ["email"] }`. A copy keeping `contact` keeps `email` too,
and a copy dropping `email` drops `contact` with it ([`BUILD_TOOLING.md`][bt-6b] §6b). If two features require each other, merge them, or move what
they share into a feature both require.

## Marking the lines a feature owns

End a line with a comment naming its feature, and dropping that feature removes the line:

```ts
import { registerShowcase } from "./showcase/mod"; /* feature:showcase */
registerShowcase(app); /* feature:showcase */
```

Use whichever comment the file's language takes: `/* … */`, `// …`, `# …` or `<!-- … -->`. Keep it at the end of its line through any reformatting,
since a marker anywhere else is not a marker ([`BUILD_TOOLING.md`][bt-6a] §6a). List each file you mark among the feature's `seams`.

**A line two features share** names both, and is removed only when both are dropped:

```ts
const TURNSTILE_CSP = ["https://challenges.cloudflare.com"]; /* feature:showcase,contact */
```

When several lines name the same features, make them a feature of their own that each requires.

**A block of lines** goes between a `begin` and an `end` marker, which are removed with it. Regions do not nest:

```md
<!-- feature:contact:begin -->
## Contact form

Set `TURNSTILE_SECRET` before deploying.
<!-- feature:contact:end -->
```

## Running a curation

```bash
forge curate ../my-app --drop showcase           # drops what requires showcase too
forge curate ../minimal --drop showcase,contact  # every feature: the manifest is left out too
forge curate ../contact-only --keep contact      # keeps contact and email, which it requires; drops the rest
forge curate out --root ../demo --drop showcase  # curate another working tree
forge curate --list                              # print the feature graph
```

The copy is what git sees: tracked and untracked files, minus what `.gitignore` excludes. The target is a new or empty directory.

When a feature is added to the manifest later, an unedited `--keep` command drops it, and an unedited `--drop` command keeps it.

## Regenerating after the copy

A feature whose files derive from the rest of the tree, such as a migration history, rebuilds them inside a copy that keeps it and drops something
else ([`BUILD_TOOLING.md`][bt-6d] §6d):

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export const features = defineFeatures({
  features: {
    db: {
      directories: ["src/db/"],
      seams: ["src/worker.ts"],
      regenerate: { remove: ["config/migrations/"], run: ["forge", "db", "migrate", "compose"] },
    },
  },
  regenerate: { run: ["forge", "cf", "gen", "env"] },
});
```

The paths in `remove` are left out, and `run` runs inside the copy with the root's `node_modules` linked in. The manifest's own `regenerate`, beside
`features`, rebuilds a file that belongs to no feature, such as the env schema, after any copy that dropped a feature.

## Guarding the slices

The import-boundary row of the gate's Worker preset ([Starting from a preset][gate-preset]) fails a feature's source that imports a feature it does
not require. Turn it on with `createCloudflareWorkerSteps({ importBoundary: { guarded: [], features: true } })` from `@y-core/forge/tooling/gate`.

## See also

- [`docs/BUILD_TOOLING.md`][bt-6] §6 — the decisions behind markers, requirements, refusals and regeneration

[bt-6]: ../../../docs/BUILD_TOOLING.md#6-curating-a-demonstrator-into-a-skeleton
[bt-6a]: ../../../docs/BUILD_TOOLING.md#6a-markers-are-matched-on-the-comment
[bt-6b]: ../../../docs/BUILD_TOOLING.md#6b-requirements-close-in-both-directions
[bt-6d]: ../../../docs/BUILD_TOOLING.md#6d-regeneration-runs-only-after-a-drop
[gate-preset]: ../gate/README.md#starting-from-a-preset
