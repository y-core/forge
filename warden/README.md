---
title: Warden — the Governing Corpus and Its Machinery
description: "The `warden` command: sync a repository's agents and skills from the fleet canon, check it against the rule register, and the gate steps that hold it."
---

# warden

Use `warden` to keep a repository's agents, skills and settings in step with the fleet canon, and to check its tree against the rule register.
It ships inside `@y-core/forge`, so only a repository that depends on forge can use it.

## Getting started

Sync the agents, skills and settings, and seed `CLAUDE.md` and `AGENTS.md` the first time:

```bash
warden sync --init
```

Run `warden sync --check` in CI to fail on drift without writing anything. `warden <command> --help` lists each command's flags.

## Choosing the tree

warden reads `"warden": { "kind": "libs" }` in `package.json` to select the library trees. Without the key it selects `apps`, so an application
needs no configuration, and `warden sync` says when it fell back; a value other than `libs` or `apps` is refused. `--kind=<libs|apps>` overrides
it for `sync`, `rules` and `check`.

## Syncing a repository

`warden sync` replaces `.claude/agents`, `.claude/skills`, `.claude/settings.json` and `.codex/config.toml.example` from the installed corpus, and
touches nothing else. The canon itself stays in `node_modules/@y-core/forge/warden/canon/` and is never copied.

- **Keep a repository-local agent or skill outside the synced directories.** The next sync deletes it.
- **Put a repository's own setting, such as an extra MCP server, in the untracked `.claude/settings.local.json`.**
- **Do not keep a production secret in `.forge/secrets/provided.json`.** The synced settings deny reading it, but an agent can still read it
  through Bash.

`warden sync --check` also reads git. It fails when `.gitignore` misses a path in `MUST_IGNORE` (`warden/src/sync/check.ts`) or ignores a file the
sync writes for you to commit. It fails too when git tracks a path in `MUST_IGNORE` or any `.claude/settings.local.json`. Ignore `.env*` and
`.dev.vars*`, not only the plain names, so that a file for a deployed environment is covered.

## Checking the tree against the register

```bash
warden check --diff main          # files changed against main, untracked ones included
warden check --files src/a.ts     # named files only
warden rules                      # every registered rule and its statement
```

Each hit prints with its rule, level, rationale and triage, and the `rg` command that reproduces it.

**To accept one warn hit, write `// warden-allow <rule-id> — <reason>`** on its line, or alone on the line above. A fail hit cannot be accepted.

**To keep a fleet rule's detectors out of your own paths, list globs in `config/detector-excludes.config.ts`.** Its `rules` map scopes them
per rule id, its `warn` list covers every warn-level detector, and its `all` list covers every detector. Give each entry a `reason`: `warden:check`
fails one that states none.

## Wiring warden into the gate

Merge `createWardenAppSteps` from `@y-core/forge/warden/steps` onto your step table, as the
[`@y-core/forge/tooling/gate` README](../src/tooling/gate/README.md) shows. `@y-core/forge/warden/checks` exports each check as a function, for a
check you run outside a step. Do not import the `@y-core/forge/warden` root, which is the CLI's and loads the SQLite index.

The `validate-doc-fences` row compiles each `ts` fence in the markdown its `fencedDocs` lists, against your `exports`, by the rules of
[`UI_DESIGN_GUIDANCE.md`](../docs/UI_DESIGN_GUIDANCE.md#4c-code-fences-compile-against-the-exports) §4c. List a subpath no Worker reaches in
`untypedSubpaths` to import it as `any`. Tag a fence `ts nocheck` only for a deliberately wrong example, and fix a stale one instead.

## Other commands

`warden catalogue` prints the canon catalog, and `warden show --zed` prints example Zed settings to merge by hand.

## See also

- [`warden/CATALOGUE.md`](./CATALOGUE.md) — the canon, document by document
- [`docs/NAMESPACES.md`](../docs/NAMESPACES.md#3a-a-namespace-is-described-by-its-own-readme) §3a — where warden sits and why `src/` never imports it
