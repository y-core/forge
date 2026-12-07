---
title: Warden — the Governing Corpus and Its Machinery
description: "The fleet canon, the sync that keeps a repository in step with it, and the gate checks that hold it true."
---

# warden

You keep a repository in step with the fleet's governing corpus: you sync its agents and skills from the canon, check it against the corpus
from a terminal, and add warden's gate steps to it. warden is the corpus and the machinery that does all three.

`warden/` sits outside `src/` because it is not a runtime namespace and is never Worker-reachable. The import rule runs one way: warden may import
up into `src/tooling/`, and no module in `src/` imports warden ([`NAMESPACES.md`][n-3a] §3a). `createImportBoundaryStep` enforces it.

## Getting started

Sync the repository's agents, skills and settings from the installed canon, seeding `CLAUDE.md` and `AGENTS.md` the first time:

```bash
warden sync --init
```

Run `warden sync --check` in CI to fail on drift without writing anything.

## Who warden is for

Warden serves only the repositories that depend on `@y-core/forge`. It ships inside forge rather than as its own package, so adopting it means
taking forge whole. A repository outside that set keeps its governing documents as markdown it owns, and it gets no `warden sync`, so its agent
definitions and skills are its own to maintain.

## Layout

| Path | What it holds |
| --- | --- |
| `canon/shared/` | The documents both kinds share, byte-identical |
| `canon/libs/` | The library corpus |
| `canon/apps/` | The application corpus |
| `claude/agents/` | Agent definitions — whole agents and shared bodies in `shared/`, and each kind's overlays filling those bodies |
| `claude/skills/` | Skills, in `shared/`; a kind tree, where one exists, layers over it |
| `claude/settings.json` | The fleet's harness policy, synced to `.claude/settings.json` and overwritten. Its Read deny on `.forge/secrets/provided.json` is advisory: an agent can still read the file through Bash, so a value there is a sandbox or least-scope key |
| `claude/codex/` | The Codex example, synced to `.codex/config.toml.example` and overwritten |
| `claude/seed/` | `CLAUDE.md` and `AGENTS.md`, written only when absent |
| `share/` | Example editor configuration `warden show` writes to stdout |
| `src/` | Every module — the command, the sync, the checks, the gate's index |

**The canon is never copied into a consumer.** It is read from the installed `node_modules/@y-core/forge/warden/canon/`. A sync writes `claude/` and
nothing else, so a rule can never be edited in a consumer and silently reverted by the next sync.

## Commands

Every command but `show` takes `--root=<path>` to name the repository it acts on; warden derives the default from its own install path. Every
command that reads the canon takes `--kind=<libs|apps>` to override the tree selection.

### Keeping a repository in step

```bash
warden sync                  # replace .claude/agents, .claude/skills, .claude/settings.json and .codex/config.toml.example
warden sync --init           # also seed CLAUDE.md and AGENTS.md if absent
warden sync --check          # report drift and exit 1 if any, writing nothing

warden natives               # place the editor architecture's prebuilt native bindings
  --arch=<platform-arch>     # the target to fetch, overriding this machine's

warden show --zed            # write the Zed user settings to stdout, to merge by hand

```

**A synced tree is layered from more than one source, and replaced as one.** `.claude/agents` is `agents/shared/` then `agents/<kind>/`, and
`.claude/skills` is layered the same way. A file that both trees carry lands as the kind tree's copy. **A kind's `X.overlay.md` fills the slots of
the shared `X.md` rather than replacing it**: each `{{slot:name}}` line of the body becomes the overlay's block between `<!-- slot:name -->` and
`<!-- /slot -->`. A slot left unfilled, a block the body has no slot for, and an overlay with no body beneath it each stop the sync. So text that
the two kinds share is written once, and only what differs lives per kind. The whole destination is staged and renamed over, so it is only ever a
complete tree or the one that was already there.

A sync deletes each of those directories wholesale. If a repository-local agent or skill is inside them, the next sync deletes it. Keep one outside
them.
`.claude/settings.json` is overwritten the same way, so a repository's own setting, such as an extra MCP server, goes in the untracked
`.claude/settings.local.json`. Nothing else under `.claude/` is touched, written or deleted.

**`{{repo}}` in any synced or seeded file becomes the repository's slug**: the name of the directory it is checked out in, never its
`package.json` name. That is what gives each repository's agents its own `/src/` checkout path and its Codex example its own ledger URL.

**`--check` also holds the repository's git hygiene**, reading git and never writing it. Its `.gitignore` shall ignore every path in
`MUST_IGNORE`. It shall not ignore a file that the sync writes for it to commit. No `settings.local.json` shall be tracked.
Only a `.gitignore` inside the repository counts: a pattern from `.git/info/exclude` or the global excludes file is one machine's.

### Checking against the corpus

```bash
warden rules                 # print every registered rule with its statement
  --stats                    # count rules by detector class, and the corpus's words per document

warden check                 # the register's rg patterns over the tree: each hit with its rule, rationale and triage
  --files a.ts,b.ts | --diff <ref>   --rules <id,…>   --json

warden catalogue             # print the canon catalogue
warden catalogue --write     # write it to <root>/warden/CATALOGUE.md instead
```

**Only the canon's home repository commits a catalog**, which `createWardenStep` asserts where `catalogue` is configured. Both forms read every
canon tree off disk, and `--write` refuses a target inside `node_modules`.

## Choosing a subpath

Warden's subpaths of `@y-core/forge` are each a barrel. `validate-exports` proves every `@public` symbol reaches the barrel it belongs
to, in both directions, so the barrel is the export list — there is no table here to go stale beside it.

**`@y-core/forge/warden/steps`** is the one to reach for: gate steps ready to merge into a repository's `config/steps.config.ts`. `warden check`
exits 1 on a `fail` hit, which is what the `warden:check` row of `createWardenAppSteps` holds.

**`@y-core/forge/warden/checks`** publishes each check as a pure function from a config to a result, plus the document parsers they are built out of
— link definitions, numbered sections, fence stripping, frontmatter, the no-rot scan. Take it when you are calling a check outside a step, or
building a repository-specific check on the same parsers rather than writing a second markdown reader.

**Take `steps` unless you have a reason not to.** It is the whole of what a consuming repository needs: `createWardenAppSteps` declares the rows
every application merges onto its table. `createCloudflareWorkerSteps()` cannot emit them because it lives under `src/`, where no module shall
import warden.

```ts
import { createCloudflareWorkerSteps, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";
import { createWardenAppSteps } from "@y-core/forge/warden/steps";

export default defineStepsConfig({
  tiers: mergeTiers(
    createCloudflareWorkerSteps({ root: ROOT }),
    createWardenAppSteps({ root: ROOT, packageName: pkg.name, citableDirs: ["docs"] }),
  ),
});
```

Each step's label is fixed, because a label is the `--only` token a developer types.

**The root subpath is the whole of warden, and nothing consumes it but forge's own command.** `import { createWardenCommands } from
"@y-core/forge/warden"` reaches every module — the corpus parser, the sync, the index and the CLI alike — which is what `warden/src/bin.ts` needs
and more than any consumer should take. A gate that pulls the root barrel for `createDocsStep` drags the SQLite index in behind it.

**`createWardenStep`'s `catalogue` option belongs to the canon's home repository alone.** Configure it and the step asserts the committed catalog;
leave it out and it does not, which is what every consumer wants.

**`createDocFencesStep` compiles the `ts` fences of the markdown its `fencedDocs` lists**, each as a module of its own, under its `tsconfig` and
with the package's `exports` mapped to their sources, as the `validate-doc-fences` row. A README example written against a removed or reshaped API
fails the gate at its markdown line. Forge's own `fencedDocs` and `untypedSubpaths`, with the reason for each exclusion, are in
`config/steps.config.ts`.

- **A forge export is imported in the fence that uses it**, and a missing import is a finding naming the subpath that exports it.
- **Any other undefined name is app context.** The check declares it `any`, so `app` and `c` need no declaration in the fence.
  A module outside the package, such as `./routes` or `bun:test`, is app context too, and so is a runtime global such as `Bun`. A subpath that
  the package does not export still fails.
- **A subpath listed in `untypedSubpaths` imports as `any`**, for one no Worker reaches.
- **A fence whose info string is `ts nocheck` is skipped**, for a deliberately wrong example. A fragment is made to compile instead, and an
  example of a stale API is corrected, never marked.

## Selecting the tree

**`libs` is declared; everything else is `apps`.** `"warden": { "kind": "libs" }` in `package.json` selects the library trees. An absent key, an
absent `warden` object and an absent `package.json` all resolve to `apps`, so an application repository needs no configuration at all. The default
is silent about a library that dropped its declaration, and a sync would then replace its agents with the apps set. So `warden sync` says when it
defaulted.


## See also

- [`warden/CATALOGUE.md`][c] — the canon, document by document
- [`src/tooling/gate/README.md`][gate-readme] — the gate that warden's steps merge into

[c]: ./CATALOGUE.md
[gate-readme]: ../src/tooling/gate/README.md
[n-3a]: ../docs/NAMESPACES.md#3a-a-namespace-is-described-by-its-own-readme
