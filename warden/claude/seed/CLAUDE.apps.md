# CLAUDE.md

{{ONE_PARAGRAPH_DESCRIPTION: what this application is, what it runs on, and the shared library it consumes, in three lines at most}}

The rules are the governing documents, served by warden: `knowledge_search` and `knowledge_read`, or `warden search` and `warden read <id>`. Search
before inferring one (`AGENT_GUIDE.md` §1), and cite the canon by document and section. A ruling of this repository's own goes in `docs/`.
A brief to a built-in subagent (Explore, Plan, general-purpose) tells it to search warden first.

Agents are `cc-plan` → `cc-dev` → `cc-test`, with `cc-doc`, `cc-tester` and `cc-reviewer`. A task moved to review ends with the `handoff` skill,
which records its scope and dispatches `cc-reviewer` in a detached worktree of the task's own, `~/work/{{repo}}-review-<id>`. Reviewed work lands on
`dev`, which lives only in the clone, and reaches `origin` by promotion through the `push` skill, which pushes one sha the user approved
(`AGENT_WORKFLOW.md` §5b). A release the user asked for goes through the `release` skill, which pushes the release commit alone under its fixed
subject (`AGENT_WORKFLOW.md` §4b). A code review starts with the `warden-review` skill.

Sessions start in `/src/{{repo}}`, the repository's own checkout, and stay there. Agents work in `~/work/{{repo}}`, a clone whose `origin` is
`/src/{{repo}}`, which the workspace script makes: `bun .claude/skills/handoff/scripts/workspace.ts` prints it, and `task <id>` prints a task's
worktree. Every branch and worktree stays in the clone, and no agent edits files or runs git in `/src/{{repo}}` (`AGENT_WORKFLOW.md` §4b).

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

These commands are not findable from `package.json`: `bun run verify --only <step>` runs one step, and `bun run verify --list` prints a
tier's steps. The steps live in `{{STEPS_CONFIG_PATH}}`. `verify:scheduled` belongs to the release command and the daily cron
(`TESTING.md` §6e). Agents run it only through a release the user asked for.

`bun run verify --json` prints only the failures, each as `{ step, rule, file, line, message }`. `warden check --root <worktree> --diff dev`
(MCP `warden_check`, with `diff` and with `root` naming the task or review worktree) runs the register's review patterns over a task's change
and reports each hit with its triage. From `/src/{{repo}}`, a `diff` without `root` is refused.

Code Mode is a user-level opt-in: `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` in the `env` of `~/.claude/settings.json`, on Claude Code v2.1.323 or
later in an interactive session. The agents that edit list `REPL`. `cc-reviewer` and `cc-tester` do not list it, so their read-only guarantee
holds.

Use `oxlint` (not `eslint`), `bun fmt` (not `prettier` or `oxfmt`), `bun check` (not `tsc`), and the hand-written types stub (not a runtime-specific
type package).

`bun run dev` builds assets and starts `forge cf dev`; `bun run build:assets` is the production asset build.

## Where new code goes

Put code in the layer its concern belongs to, and never duplicate a capability the shared library already provides. {{ARCHITECTURE_PARAGRAPH}} —
the composition root, the entry split, and anything about this application's shape a placement decision turns on.

| Adding… | Goes to | Recipe |
| --- | --- | --- |
| {{CONCERN}} | {{LAYER_AND_FILE}} | {{DOC}} §{{N}} |

Every row names a concrete destination and a section-anchored recipe; a row that says only "see the docs" is unfinished.
