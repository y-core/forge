---
title: Warden — the Governing Corpus and Its Machinery
description: "The fleet canon, the sync that keeps a repository in step with it, the knowledge index that serves it, and the gate checks that hold it true."
---

# warden

The fleet's governing corpus, and the machinery that keeps a repository in step with it. This README is for a developer who syncs a repository
with the canon, reads the corpus from a terminal, or adds warden's gate steps to a repository.

`warden/` sits outside `src/` because it is not a runtime namespace and is never Worker-reachable. The import rule runs one way: warden may import
up into `src/tooling/`, and no module in `src/` imports warden ([`NAMESPACES.md`][ns-3a] §3a). `importBoundaryStep` enforces it.

## Who Warden Is For

Warden serves only the repositories that depend on `@y-core/forge`. The decision, and what a repository outside that set keeps instead, are in
[`docs/NAMESPACES.md`][ns-3e] §3e.

## Layout

| Path | What it holds |
| --- | --- |
| `canon/shared/` | The documents both kinds share, byte-identical |
| `canon/libs/` | The library corpus |
| `canon/apps/` | The application corpus |
| `claude/agents/` | Agent definitions — whole agents and shared bodies in `shared/`, and each kind's overlays filling those bodies |
| `claude/skills/` | Skills, laid out the same way — `shared/` plus one tree per kind |
| `claude/settings.json` | The fleet's harness policy, synced to `.claude/settings.json` and overwritten |
| `claude/codex/` | The Codex example, synced to `.codex/config.toml.example` and overwritten |
| `claude/seed/` | `CLAUDE.md` and `AGENTS.md`, written only when absent |
| `share/` | Example editor configuration `warden show` writes to stdout |
| `src/` | Every module — the command, the sync, the checks, the index, the MCP server |

**The canon is never copied into a consumer.** It is read from the installed `node_modules/@y-core/forge/warden/canon/`. A sync writes `claude/` and
nothing else, so a rule can never be edited in a consumer and silently reverted by the next sync.

## Commands

Every command takes `--root=<path>` to name the repository it acts on; warden derives the default from its own install path. Every command that
reads the canon takes `--kind=<libs|apps>` to override the tree selection.

### Keeping a repository in step

```bash
warden sync                  # replace .claude/agents, .claude/skills, .claude/settings.json and .codex/config.toml.example
warden sync --init           # also seed CLAUDE.md and AGENTS.md if absent
warden sync --check          # report drift and exit 1 if any, writing nothing

warden natives               # place the editor architecture's prebuilt native bindings
  --arch=<platform-arch>     # the target to fetch, overriding this machine's

warden show --zed            # write the Zed user settings to stdout, to merge by hand

warden workspace             # print the clone under ~/work that agents work in, cloning the host checkout there or fetching it, and make its dev at origin/main if absent
warden workspace task <id>   # print task/<id>'s worktree, <clone>.task-<id>, cutting the branch from dev if it is new
  --from main                # cut a new branch from origin/main instead, for a hotfix
warden workspace review <id> <tip>  # print the task's review worktree, <clone>-review-<id>, detached at <tip>, moving it there if clean
```

**Reviewed work lands on `dev` through the handoff skill's `integrate.ts`, never by hand.** `integrate.ts <id>=<reviewed tip> --subject "<task
summary>"` merges the task's recorded scope onto the clone's `dev` from the scope's own base, keeping only the scope's files when it names paths.
It runs the task check on the merged tree and lands it as one commit with the summary as its subject. It then removes the review worktree, and the
task's worktree and branch once `dev` holds them. A conflict in the scope, a red check, a tip the review did not cover, or `dev` checked out
anywhere moves nothing. `refs/integrated/<id>` marks the commit that landed the task.

**`dev` reaches `main` through the push skill's `push.ts`, as one squash per promotion.** `push.ts status [<X>] [--integrated <P>=<X>]` reads
the tasks integrated in `origin/main..<X>`, their coverage, the files two tasks combined, the tasks still waiting, and whether `dev` replays onto
the pushed commit. `push.ts push <X> --subject <s> --checked <X> --integrated <P>=<X>` pushes `commit-tree tree(X) -p origin/main` once the
integrated review `P` covers exactly `origin/main..<X>` and `bun run verify` ran green on `X`. It then replays `dev` above `X` onto the pushed
commit. `--hotfix --reviewed <id>=<tip> …` in place of `--integrated` pushes a branch cut from `origin/main` and replays `dev` onto it, refusing
first when that would conflict. `push.ts realign` rebases `dev` onto `origin/main` and pushes nothing.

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

**`{{repo}}` in any synced or seeded file becomes the repository's slug**: its `package.json` name with the scope dropped, or the directory name
when it declares none. That is what gives each repository's Codex example its own ledger URL.

**`--check` also holds the repository's git hygiene**, reading git and never writing it. Its `.gitignore` shall ignore every path in
`MUST_IGNORE`. It shall not ignore a file that the sync writes for it to commit. No `settings.local.json` shall be tracked.
Only a `.gitignore` inside the repository counts: a pattern from `.git/info/exclude` or the global excludes file is one machine's.

### Reading the corpus

These commands are the terminal form of the warden MCP tools: they take the same path through the same index.

```bash
warden index                 # rebuild the knowledge index from disk
warden search <question>     # rank the corpus; prints one candidate per line: id — Title — gloss
  --corpus=<canon|project>   # narrow to the fleet's law, or this repository's own
  --path=<dir|document>      # narrow to one directory or one document, matched whole
  --limit=<n>                # maximum hits (default 15)
  --scores                   # print each hit's coverage and BM25 score

warden read <id>             # print one section whole, by the chunk id search returned
  --neighbours=<n>           # also print N sections either side

warden map [path]            # every governing document, one line each, the canon included
                             # namespace READMEs under src/ share one line, by path
                             # a path lists that one document's sections with their chunk ids

warden related <id>          # what a section defers to, cites, is cited by, and governs
  --depth=<n>                # follow edges N levels

warden impact <ref>          # which sections a ref changed, what depends on them, what they govern

warden rules                 # print every registered rule with its statement
  --stats                    # count rules by detector class, and the corpus's words per document

warden check                 # the register's rg patterns over the tree: each hit with its rule, rationale and triage
  --files a.ts,b.ts | --diff <ref>   --rules <id,…>   --json

warden catalogue             # print the canon catalogue
warden catalogue --write     # write it to <root>/warden/CATALOGUE.md instead

warden serve                 # serve the corpus over MCP on stdio
```

**Only the canon's home repository commits a catalogue**, which `wardenStep` asserts where `catalogue` is configured; elsewhere the live
`knowledge://catalogue` resource is the copy. `--write` refuses a target inside `node_modules`.

**`--write` reads every canon tree off disk; printing reads the index**, which holds only `shared` and the repository's own kind.

Search, read, map and related also take `--gate`, which reads the gate's own index rather than the working one.

**A search result is a candidate list, not a verdict.** Each hit is one line, `id — Title — gloss`, with the share of the question it covers; choose
from it and read the one that answers. A result is empty only when no word of the question matched, and it says so — that is never evidence that
no rule governs the subject.

**A chunk id names the corpus and the path.** `canon:TESTING.md#6` is the fleet's law; `project:docs/TEST_RUNNERS.md#6` is this repository's own.
Titles and section numbers collide across the two corpora, so the prefix is what says which one a hit came from.

## Choosing a subpath

Warden's subpaths of `@y-core/forge` are each a barrel. `validate-exports` proves every `@public` symbol reaches the barrel it belongs
to, in both directions, so the barrel is the export list — there is no table here to go stale beside it.

**`@y-core/forge/warden/steps`** is the one to reach for: gate steps ready to merge into a repository's `config/steps.config.ts`.

**`@y-core/forge/warden/checks`** publishes each check as a pure function from a config to a result, plus the document parsers they are built out of
— link definitions, numbered sections, fence stripping, frontmatter, the no-rot scan. Take it when you are calling a check outside a step, or
building a repository-specific check on the same parsers rather than writing a second markdown reader.

**`@y-core/forge/warden/knowledge`** is everything the CLI and the MCP server are both written against: building the index, opening it, and querying
it. Take it to embed retrieval somewhere neither of those reaches. Ranking is BM25 scaled by document weight and by the share of the question each
hit covers; no floor removes a hit, so a result is empty only when no word matched.

**`@y-core/forge/warden/mcp`** is the server: the tool and resource surface, the JSON-RPC framing, and the stdio transport. Its request handler is
separate from its transport, so the protocol is testable without one.

**`@y-core/forge/warden/sdk`** is the Code Mode surface — `rules`, `corpus`, `check` and `steps` — for a script or a REPL that would otherwise page
through tool calls. `warden_query` runs the same data in a sandbox over MCP, and `warden_check` is `check`; `warden check` exits 1 on a `fail` hit,
which is what the `warden:check` row of `wardenAppSteps` holds.

**Take `steps` unless you have a reason not to.** It is the whole of what a consuming repository needs: `wardenAppSteps` declares the rows every
application merges onto its table. `cloudflareWorkerSteps()` cannot emit them because it lives under `src/`, where no module shall import
warden.

```ts
import { cloudflareWorkerSteps, defineSteps, mergeTiers } from "@y-core/forge/tooling/gate";
import { wardenAppSteps } from "@y-core/forge/warden/steps";

export default defineSteps({
  tiers: mergeTiers(
    cloudflareWorkerSteps({ root: ROOT }),
    wardenAppSteps({ root: ROOT, packageName: pkg.name, questions: QUESTIONS, baseline: "config/retrieval-baseline.json", citableDirs: ["docs"] }),
  ),
});
```

Each step's label is fixed, because a label is the `--only` token a developer types.

**The root subpath is the whole of warden, and nothing consumes it but forge's own command.** `import { createWardenCommands } from
"@y-core/forge/warden"` reaches every module — the corpus parser, the sync, the index and the CLI alike — which is what `warden/src/bin.ts` needs
and more than any consumer should take. A gate that pulls the root barrel for `docsStep` drags the MCP server and the SQLite index in behind it.

**`wardenStep`'s `catalogue` option belongs to the canon's home repository alone.** Configure it and the step asserts the committed catalogue; leave
it out and it does not, which is what every consumer wants.

**`docFencesStep` compiles the `ts` fences of the markdown its `fencedDocs` lists**, each as a module of its own, under its `tsconfig` and with
the package's `exports` mapped to their sources, as the `validate-doc-fences` row. A README example written against a removed or reshaped API
fails the gate at its markdown line. Forge's own `fencedDocs` and `untypedSubpaths`, with the reason for each exclusion, are in
`config/steps.config.ts`.

- **A forge export is imported in the fence that uses it**, and a missing import is a finding naming the subpath that exports it.
- **Any other undefined name is app context.** The check declares it `any`, so `app` and `c` need no declaration in the fence.
  A module outside the package, such as `./routes` or `bun:test`, is app context too, and so is a runtime global such as `Bun`. A subpath that
  the package does not export still fails.
- **A subpath listed in `untypedSubpaths` imports as `any`**, for one no Worker reaches.
- **A fence whose info string is `ts nocheck` is skipped**, for a deliberately wrong example. A fragment is made to compile instead, and an
  example of a stale API is corrected, never marked.

## Selecting the Tree

**`libs` is declared; everything else is `apps`.** `"warden": { "kind": "libs" }` in `package.json` selects the library trees. An absent key, an
absent `warden` object and an absent `package.json` all resolve to `apps`, so an application repository needs no configuration at all. The default
is silent about a library that dropped its declaration, and a sync would then replace its agents with the apps set. So `warden sync` says when it
defaulted.

[ns-3a]: ../docs/NAMESPACES.md#3a-a-namespace-is-described-by-its-own-readme
[ns-3e]: ../docs/NAMESPACES.md#3e-warden-serves-only-forges-consumers
