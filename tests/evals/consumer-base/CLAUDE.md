# CLAUDE.md

A small server-rendered site on Cloudflare Workers, with one D1 database, built on `@y-core/forge` and consuming it only through its
`@y-core/forge/{namespace}` subpaths.

The rules are the governing documents: the canon, which ships in the installed package under `warden/canon/` (`warden/CATALOGUE.md` lists it),
and this repository's own in `docs/`. Cite the canon by document and section (`AGENT_GUIDE.md` §1). A ruling of this repository's own goes in
`docs/`.

Agents are `cc-plan` → `cc-dev` → `cc-test`, with `cc-doc`, `cc-prereview`, `cc-tester` and `cc-reviewer`. A task moved to review ends with the
`handoff` skill, which records its scope, `uncommitted` or `HEAD~<n>..HEAD`, and dispatches `cc-reviewer` to review it in place. On a clean verdict
`cc-tester` runs the full gate, and the task is committed on `main` once the user approves the commit; the user pushes (`AGENT_WORKFLOW.md` §5b). A
release the user asked for goes through the `release` skill, which commits and tags the release on `main` (`AGENT_WORKFLOW.md` §4b). A code review
starts with the `warden-review` skill.

Sessions and agents work in `/src/consumer-base`, the repository's own checkout, on `main`, one handoff at a time. No agent commits without
the user's approval, and none pushes, switches branch or makes a worktree (`AGENT_WORKFLOW.md` §4b).

When compacting, keep the task ids and their lanes, the epic, any open handoff, each in-review task's scope, the tree the open handoff's last
verdict block named, the reviewed but uncommitted task awaiting approval, and the last check.

## Checks

| Check | Command | When |
| --- | --- | --- |
| Interim | `bun run verify:static` | While writing — every step that judges the source without running it |
| Task | `bun run verify:unit` | Before a task moves to review; yours to run |
| Approval | `bun run verify` on the reviewed tree | Before the user approves a commit — sent to `cc-tester`; a release is gated by `verify:scheduled` in the release command instead |
| Browser spec | one spec, one engine | Only where a UI change needs confirming (`TESTING.md` §6e) |

These commands are not findable from `package.json`: `bun run verify --only <step>` runs one step, and `bun run verify --list` prints a
tier's steps. The steps live in `config/steps.config.ts`. `verify:scheduled` belongs to the release command and the daily cron
(`TESTING.md` §6e). Agents run it only through a release the user asked for.

`bun run verify --json` prints only the failures, each as `{ step, rule, file, line, message }`. `warden check --diff HEAD`
runs the register's review patterns over the uncommitted change and reports each hit with its triage.

Code Mode is a user-level opt-in: `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` in the `env` of `~/.claude/settings.json`, on Claude Code v2.1.323 or later
in an interactive session. The agents that edit list `REPL`. `cc-prereview`, `cc-reviewer` and `cc-tester` do not list it, so their read-only
guarantee holds.

Use `oxlint` (not `eslint`), `bun fmt` (not `prettier` or `oxfmt`), `bun check` (not `tsc`), and the hand-written types stub (not a runtime-specific
type package).

`bun run dev` builds assets and starts `forge cf dev`; `bun run build:assets` is the production asset build.

## Where new code goes

Put code in the layer its concern belongs to, and never duplicate a capability the shared library already provides. `src/worker.ts` is the
composition root, `createWorker`; `src/routes.ts` is the route map and `src/router.ts` binds it to the controllers. Tests drive the app through
`createWorker(...).request` from `tests/`.

| Adding… | Goes to | Recipe |
| --- | --- | --- |
| A page or a form handler | `src/controllers/<feature>.ts`, its route in `src/routes.ts`, bound in `src/router.ts` | `APP_ARCHITECTURE.md` §5a |
| A database query or any outbound call | `src/services/<concern>.ts` | `APP_ARCHITECTURE.md` §2c |
| Markup | `src/views/<page>.tsx`, given typed props | `APP_ARCHITECTURE.md` §2d |
| A domain type or a validation schema | `src/model/<concern>.ts` | `APP_ARCHITECTURE.md` §2a |
| A configured value | `src/app/config.ts`, read through `appConfig` | `APP_ARCHITECTURE.md` §3a |
| A table or a column | `config/db/schema.sql`, then `bun run db:compose` | `FORGE_CONSUMPTION.md` §1a |

Every row names a concrete destination and a section-anchored recipe; a row that says only "see the docs" is unfinished.
