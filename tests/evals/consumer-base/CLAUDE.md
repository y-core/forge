# CLAUDE.md

A small server-rendered site on Cloudflare Workers, with one D1 database, built on `@y-core/forge` and consuming it only through its
`@y-core/forge/{namespace}` subpaths.

The rules are the governing documents: the canon, which ships in the installed package under `warden/canon/` (`warden/CATALOGUE.md` lists it),
and this repository's own in `docs/`. Cite the canon by document and section (`AGENT_GUIDE.md` §1). A ruling of this repository's own goes in
`docs/`.

Agents are `cc-plan` → `cc-dev` → `cc-test`, with `cc-doc`, `cc-tester` and `cc-reviewer`. A task moved to review ends with the `handoff` skill,
which records its scope and dispatches `cc-reviewer` in a detached worktree of the task's own, `~/work/forge-eval-consumer-review-<id>`. Reviewed
work lands on `dev`, which lives only in the clone, and reaches `origin` by promotion through the `push` skill, which pushes one sha the user
approved (`AGENT_WORKFLOW.md` §5b). A release the user asked for goes through the `release` skill, which pushes the release commit alone under its
fixed subject (`AGENT_WORKFLOW.md` §4b). A code review starts with the `warden-review` skill.

Sessions start in `/src/forge-eval-consumer`, the repository's own checkout, and stay there. Agents work in `~/work/forge-eval-consumer`, a clone
whose `origin` is `/src/forge-eval-consumer`, which the workspace script makes: `bun .claude/skills/handoff/scripts/workspace.ts` prints it, and
`task <id>` prints a task's worktree. Every branch and worktree stays in the clone, and no agent edits files or runs git in
`/src/forge-eval-consumer` (`AGENT_WORKFLOW.md` §4b).

When compacting, keep the task ids and their lanes, the epic, each task's worktree path and branch, any open handoff, each in-review task's scope
and review worktree, the approved but unpushed sha with its subject, and the last check.

## Checks

| Check | Command | When |
| --- | --- | --- |
| Interim | `bun run verify:static` | While writing — every step that judges the source without running it |
| Task | `bun run verify:unit` | Before a task moves to review; yours to run |
| Integrate | `bun run verify:unit` on the merged tree, through the check cache | On a clean verdict, before a task lands on `dev`; the integrate script runs it |
| Promotion | `bun run verify` on the approved sha | Before every push to `main`, a hotfix and a release commit included — sent to `cc-tester` |
| Browser spec | one spec, one engine | Only where a UI change needs confirming (`TESTING.md` §6e) |

Not findable from `package.json`: `bun run verify --only <step>` runs one step, and `bun run verify --list` prints a tier's steps. The steps live in
`config/steps.config.ts`. `verify:scheduled` belongs to the release command and the daily cron; agents run it only through a release the user asked
for.

Use `oxlint` (not `eslint`), `bun fmt` (not `prettier` or `oxfmt`), `bun check` (not `tsc`), and the hand-written types stub (not a runtime-specific
type package). `bun run dev` applies pending migrations and starts `forge cf dev`.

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
