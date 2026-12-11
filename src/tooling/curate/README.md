---
title: Curating a Demonstrator
description: "Copies a git working tree, keeping or dropping the features you name, with every other byte unchanged: nothing is reformatted or gated, and the copy is no git work tree."
audience: consumer
---

# `@y-core/forge/tooling/curate`

You maintain a demonstrator application, and a new project should start from it with some of its features removed. `forge curate` copies your
working tree into a fresh directory and leaves out the directories and marked lines of every feature the copy drops. You name those features in a
manifest that imports from this namespace:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";
```

---

## Getting started

Write the manifest as [Writing the manifest](#writing-the-manifest) shows, then copy your tree without a feature, from the repository root:

```bash
forge curate ../my-app --drop showcase
```

The copy keeps every feature you did not drop, and the report lists each directory, file, script and line it left out.

---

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
    // feature:contact:begin
    contact: { directories: ["src/contact/"], seams: ["src/worker.ts", "README.md"] },
    // feature:contact:end
  },
});
```

A feature's `directories` are removed whole, with or without a trailing `/`. Its `seams` are the files holding its markers. Forge knows nothing
about what a feature means beyond what the manifest names.

A file that a tool expects at its present path, outside every feature's directory, goes in the feature's `files` and is left out whole. Scripts in
`package.json`, which takes no marker, go in `scripts` by name:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export const features = defineFeatures({
  features: {
    db: {
      directories: ["config/db/"],
      files: ["config/db.config.ts"],
      scripts: ["db:migrate", "db:reset"],
      seams: ["src/worker.ts"],
    },
  },
});
```

Each script is removed as its line, so keep one script per line in `package.json`, as a formatter writes it; any other layout is refused
([`BUILD_TOOLING.md`][bt-6c] §6c). An owned file may be a seam only of its owner or
of a feature that requires the owner, since either is dropped with it. A kept feature that marks a file the copy leaves out would lose its lines
without a word. Wrap each feature's entry in its own region, as above. A copy that keeps some features keeps the manifest, and the regions trim it
to the features it kept. A feature name starts with a lowercase letter and holds only lowercase letters, digits and `-`. Every path is relative to
the repository root; an absolute path, a `..` segment and a leading `./` are refused.

---

## Declaring what a feature requires

Name the features a feature cannot work without in `requires`:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export const features = defineFeatures({
  features: {
    email: { directories: ["src/email/"], seams: ["src/worker.ts"] },
    contact: { directories: ["src/contact/"], seams: ["src/worker.ts"], requires: ["email"] },
  },
});
```

A copy keeping `contact` then keeps `email` too, and a copy dropping `email` drops `contact` with it. Requirements are followed through
any number of features, and the curation prints each feature it added and why. A requirement naming no feature in the manifest, a feature
requiring itself, and features requiring one another are refused.

If two features require each other, merge them, or move what they share into a feature both require. Why requirements close each way is
[`BUILD_TOOLING.md`][bt-6b] §6b.

---

## Marking the lines a feature owns

End a line with a comment naming its feature, and dropping that feature removes the line:

```ts
import { registerShowcase } from "./showcase/mod"; /* feature:showcase */
registerShowcase(app); /* feature:showcase */
```

The comment may be `/* … */`, `// …`, `# …` or `<!-- … -->`, whichever the file's language takes. Keep it at the end of its line through any
reformatting: a marker anywhere else, such as inside a string, is not a marker, and the line is kept ([`BUILD_TOOLING.md`][bt-6a] §6a).

List each file you mark among the feature's `seams`, and name only features the manifest declares; the curation refuses any other marker. The
manifest is the one file any feature may mark without listing it as a seam.

**A line two features share** names both, and is removed only when both are dropped:

```ts
const TURNSTILE_CSP = ["https://challenges.cloudflare.com"]; /* feature:showcase,contact */
```

When several lines name the same features, they usually belong to a capability of their own. Make it a feature that each of them requires, and
the graph keeps it exactly while one of them is kept.

**A block of lines** — a paragraph, an object literal — goes between a `begin` and an `end` marker, which are removed with it:

```md
<!-- feature:contact:begin -->
## Contact form

Set `TURNSTILE_SECRET` before deploying.
<!-- feature:contact:end -->
```

Regions do not nest, and an end names the same features as its begin. A region's markers stay in a copy that keeps its feature.
`validate-comment-budget` reads a well-formed marker as a directive, not a comment, so one may sit directly above a test case, an assertion or a
helper.

---

## Running a curation

```bash
forge curate ../my-app --drop showcase           # from the repository root; drops what requires showcase too
forge curate ../minimal --drop showcase,contact  # every feature: the manifest is left out too
forge curate out --root ../demo --drop showcase  # curate another working tree
forge curate out --config config/lite.ts         # a manifest other than the default; no --drop is a plain copy
```

`forge curate --help` lists the flags.

The report accounts for every removal — each feature the graph `added` and why, each directory, owned file and script removed, and the lines each
seam lost.

The copy is what git sees: tracked and untracked files, minus anything `.gitignore` excludes and anything deleted from disk. `node_modules` is
never copied. The manifest is copied unless every feature is dropped. Every other byte of a copied file is kept, its final newline included, so a
skeleton differs from its demonstrator by exactly what its dropped features name. Features are chosen when a copy is made and never added to one
afterwards; a copy that keeps the manifest can be curated in turn.

A refused curation writes nothing ([`BUILD_TOOLING.md`][bt-6c] §6c). It refuses when:

- `--keep` and `--drop` are both given, even empty; `--list` is given with a target, `--keep` or `--drop`; or neither a target nor `--list` is given
- `--keep` or `--drop` names a feature the manifest does not
- any feature, or the manifest, regenerates by removing a path that names nothing in the working tree, whichever features are dropped
- a regeneration the copy runs finds no `node_modules` in the root to run it with
- a directory in the manifest holds no file in the working tree
- a seam holds no marker for its feature
- a seam is not in the working tree, lies inside any feature's directory, is a symbolic link, or is the manifest itself
- an owned file is not in the working tree, lies inside any feature's directory, is the manifest, or is a seam of a feature other than its owner
  that does not require the owner
- a feature names scripts and the working tree holds no `package.json`, names a script `package.json` does not define, or has its scripts removed
  from a `package.json` that does not hold one script per line
- a marker is malformed, a region is never closed or is closed without being opened, or a marker, region or requirement breaks a rule stated in
  [Marking the lines a feature owns](#marking-the-lines-a-feature-owns) or [Declaring what a feature requires](#declaring-what-a-feature-requires)
- a file to copy or edit lies beneath a symbolic link to a directory, which a stale git index lists — the write would land outside the target
- the working tree holds a nested repository or a submodule
- the target is a file or already holds something
- the root is not a git working tree

If the copy itself fails partway, or a regeneration exits non-zero, the curation removes what it wrote, and any parent directory it created for
the target, before reporting the error. A failed regeneration reports the command, its exit code and the last lines of its output.

---

## Keeping instead of dropping

Name the features to keep, and every other feature is dropped:

```bash
forge curate ../contact-only --keep contact  # keeps contact and email, which it requires; drops the rest
forge curate ../bare --keep ""               # keeps nothing: every feature is dropped and the manifest left out
```

When a feature is added to the manifest later, an unedited `--keep` command drops it, and an unedited `--drop` command keeps it.

---

## Printing the graph

Run `--list` to print the feature graph:

```bash
forge curate --list
```

The graph has one row per feature, each after the ones it requires, with its direct requirements, its direct dependents and any regeneration:

```text
  email:   requires nothing; required by contact
  contact: requires email; required by nothing
```

---

## Regenerating after the copy

A feature whose files are derived from the rest of the tree — a migration history composed from the schemas the copy keeps, and the row types in
`config/db/tables.ts` that compose rewrites beside it — can rebuild them inside the copy:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export const features = defineFeatures({
  features: {
    db: {
      directories: ["src/db/"],
      seams: ["src/worker.ts"],
      regenerate: { remove: ["config/migrations/"], run: ["forge", "db", "migrate", "compose"] },
    },
    // …
  },
});
```

When a copy keeps `db` and drops at least one feature, the paths in `remove` are left out of it, and `run` runs inside it after every file is
written. The command runs with the root's `node_modules` linked into the copy, its `.bin` first on `PATH`, and `FORGE_APP_ROOT` set to the copy;
the link is removed afterwards. Several kept features regenerate in requirement order. A plain copy, a copy that keeps every feature, and a copy
dropping `db` itself run nothing ([`BUILD_TOOLING.md`][bt-6d] §6d).

A file that every copy derives from the rest of the tree belongs to no feature. An example is the env schema that `forge cf gen env` writes from
`wrangler.jsonc`, which a dropped feature's marked binding changes. Give the manifest its own `regenerate`, beside `features`:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export const features = defineFeatures({
  features: {
    // …
  },
  regenerate: { run: ["forge", "cf", "gen", "env"] },
});
```

The manifest's `regenerate` takes the same `remove` and `run`. It runs once after any copy that dropped a feature, a copy keeping no feature
included, and it runs after the kept features' own regenerations. A plain copy and a copy keeping every feature run it no more than they run a
feature's. The report's `regenerated:` row names it `(manifest)`.

---

## Guarding the slices

The manifest says which feature may reach which, and the import-boundary row of the gate's Worker preset
([Starting from a preset][gate-preset]) can hold your source to it:

```ts
import { createCloudflareWorkerSteps } from "@y-core/forge/tooling/gate";

createCloudflareWorkerSteps({ importBoundary: { guarded: [], features: true } /* … */ });
```

`features: true` guards every feature's directory against the core as well, and fails a feature's source that imports a feature it does not
require ([`BUILD_TOOLING.md`][bt-6b] §6b).

---

## Gotchas

**This namespace runs on Node.js or Bun only.** It shells out to `git` and reads and writes the file system, so importing it into a Cloudflare
Worker or a client bundle fails.

---

## See also

- [`docs/BUILD_TOOLING.md`][bt-6] §6 — the decisions behind markers, requirements, refusals and regeneration
- [`src/tooling/gate/README.md`][gate-preset] — the Worker preset whose import-boundary row guards the slices

[bt-6]: ../../../docs/BUILD_TOOLING.md#6-curating-a-demonstrator-into-a-skeleton
[bt-6a]: ../../../docs/BUILD_TOOLING.md#6a-markers-are-matched-on-the-comment
[bt-6b]: ../../../docs/BUILD_TOOLING.md#6b-requirements-close-in-both-directions
[bt-6c]: ../../../docs/BUILD_TOOLING.md#6c-a-curation-refuses-before-it-writes
[bt-6d]: ../../../docs/BUILD_TOOLING.md#6d-regeneration-runs-only-after-a-drop
[gate-preset]: ../gate/README.md#starting-from-a-preset
