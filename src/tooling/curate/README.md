---
title: Curating a Demonstrator
description: "Copies a git working tree, keeping or dropping the features you name, with every other byte unchanged: nothing is reformatted or gated, and the copy is no git work tree."
audience: internal
---

# `@y-core/forge/tooling/curate`

`forge curate <dir> --keep <features>` or `--drop <features>` copies your working tree into a fresh directory, leaving out the directories and
marked lines of every feature the copy drops. It is for a demonstrator application whose remainder, with some of its features removed, is the
application a new project starts from.

**Node.js / Bun only.** This namespace shells out to `git` and reads and writes the file system. Do not import it into a Cloudflare Worker or a
client bundle.

No `docs/` document stands above this file: why it matches markers rather than content, why it refuses rather than warns, and why the graph
closes each way it does are this file's own rulings ([`SOURCE_OF_TRUTH.md`][sot-2f] §2f).

---

## Writing the manifest

Default-export a manifest from `config/features.config.ts`, naming each feature a copy may leave out:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export default defineFeatures({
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

export default defineFeatures({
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

Each script is removed as its line, so the curation edits only a `package.json` that holds one script per line, as a formatter writes it. The file
is edited rather than re-serialised, so the formatter's layout survives. The edit is checked against the parsed file with those scripts deleted. A
layout on which removing lines does not give exactly that result is refused rather than guessed at. An owned file may be a seam only of its owner or
of a feature that requires the owner, since either is dropped with it. A kept feature that marks a file the copy leaves out would lose its lines
without a word. Wrap each feature's entry in its own region, as above. A copy that keeps some features keeps the manifest, and the regions trim it
to the features it kept. A feature name starts with a lowercase letter and holds only lowercase letters, digits and `-`. Every path is relative to
the repository root; an absolute path, a `..` segment and a leading `./` are refused.

---

## Declaring what a feature requires

Name the features a feature cannot work without in `requires`:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export default defineFeatures({
  features: {
    email: { directories: ["src/email/"], seams: ["src/worker.ts"] },
    contact: { directories: ["src/contact/"], seams: ["src/worker.ts"], requires: ["email"] },
  },
});
```

A copy keeping `contact` then keeps `email` too, and a copy dropping `email` drops `contact` with it. Requirements are followed through
any number of features, and the curation prints each feature it added and why. A requirement naming no feature in the manifest, a feature
requiring itself, and features requiring one another are refused.

Each direction is the only one that leaves a skeleton whose imports resolve: a kept feature whose requirement is gone imports a directory that is
not there, and a dropped requirement under a kept dependent is the same failure seen from the other side. Features that require one another
can be neither kept nor dropped apart, so they are one feature under two names — merge them, or move what they share into a feature both require.

---

## Marking the lines a feature owns

End a line with a comment naming its feature, and dropping that feature removes the line:

```ts
import { registerShowcase } from "./showcase/mod"; /* feature:showcase */
registerShowcase(app); /* feature:showcase */
```

The comment may be `/* … */`, `// …`, `# …` or `<!-- … -->`, whichever the file's language takes. The marker is matched on the comment, not on
the line's content, so it survives any reformatting that keeps the comment on its line. A match on content would stop matching the moment the line
was reformatted, and then remove nothing. A marker anywhere but at the end of its line — inside a string, say — is not a marker, and the line is
kept.

A marker in a file that is not one of its feature's seams is refused, and so is one naming a feature the manifest does not: either line would
otherwise survive into the skeleton with nothing to report it. The manifest is the one file any feature may mark without listing it as a seam.

**A line two features share** names both, and is removed only when both are dropped — the only reading under which dropping one feature cannot
break the other:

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

Regions do not nest, and an end names the same features as its begin; either would otherwise leave the extent of a removal to be guessed. A
region's markers stay in a copy that keeps its feature.

---

## Running a curation

```bash
forge curate ../my-app --drop showcase           # from the repository root; drops what requires showcase too
forge curate ../minimal --drop showcase,contact  # every feature: the manifest is left out too
forge curate out --root ../demo --drop showcase  # curate another working tree
forge curate out --config config/lite.ts         # a manifest other than the default; no --drop is a plain copy
```

| Flag | Effect |
| --- | --- |
| `--keep <a,b>` | Features to keep, comma-separated, with what they require; every other feature is dropped |
| `--drop <a,b>` | Features to leave out, comma-separated, with what requires them (default: none) |
| `--list` | Print the feature graph and copy nothing |
| `--config <path>` | Manifest module, relative to the root (default: `config/features.config.ts`) |
| `--root <path>` | The working tree to copy (default: the working directory) |

The report accounts for every removal — each feature the graph `added` and why, each directory, owned file and script removed, and the lines each
seam lost.

The copy is what git sees: tracked and untracked files, minus anything `.gitignore` excludes and anything deleted from disk. `node_modules` is
never copied. The manifest is copied unless every feature is dropped. Every other byte of a copied file is kept, its final newline included, so a
skeleton differs from its demonstrator by exactly what its dropped features name. Features are chosen when a copy is made and never added to one
afterwards; a copy that keeps the manifest can be curated in turn.

The curation writes only into a target that does not exist yet or is an empty directory.

When the curation refuses, it writes nothing. A curation that quietly removed nothing would leave a skeleton importing a directory that is gone,
failing far from the cause. The curation checks the whole manifest against these rules whichever features you drop, so the combination nobody ran
is as sound as the one somebody did. It refuses when:

- `--keep` and `--drop` are both given, even empty; `--list` is given with a target, `--keep` or `--drop`; or neither a target nor `--list` is given
- `--keep` or `--drop` names a feature the manifest does not
- a kept feature regenerates by removing a path that names nothing in the working tree, or the root has no `node_modules` to run it with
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

export default defineFeatures({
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
dropping `db` itself run nothing. A dropped feature's regeneration would rebuild what the copy does not hold, and a plain copy changed nothing its
history describes, so in each case the demonstrator's own files are still true.

A file that every copy derives from the rest of the tree belongs to no feature. An example is the env schema that `forge cf gen env` writes from
`wrangler.jsonc`, which a dropped feature's marked binding changes. Give the manifest its own `regenerate`, beside `features`:

```ts
import { defineFeatures } from "@y-core/forge/tooling/curate";

export default defineFeatures({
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
import { cloudflareWorkerSteps } from "@y-core/forge/tooling/gate";

cloudflareWorkerSteps({ importBoundary: { guarded: [], features: true } /* … */ });
```

`features: true` guards every feature's directory against the core as well, and fails a feature's source that imports a feature it does not
require. The manifest is then the one statement of which slice may reach which. An undeclared import is exactly the edge a curation would cut
without knowing, so the boundary refuses it at the import rather than at the skeleton's gate.

[gate-preset]: ../gate/README.md#starting-from-a-preset
[sot-2f]: ../../../docs/SOURCE_OF_TRUTH.md#2f-the-prose-rows
