# CLAUDE.md

This file tells an agent in forge where the rules live, which check to run and where new code goes.

Forge is a web standards platform for server-rendered applications on Cloudflare Workers. It ships raw TypeScript with no build step, consumed
through the `@y-core/forge/{namespace}` export map, as a facade over `valibot` and `@remix-run/*`. `render/jsx` is its own SSR runtime. Forge
ships no deprecation shims before v1.0.0: a breaking change is made outright (`FORGE_STRUCTURE.md` §7).

The rules are the governing documents, and warden serves them: use `knowledge_search` and `knowledge_read`, or `warden search` and
`warden read <id>`. Search for a rule before inferring one (`AGENT_GUIDE.md` §1), and brief a built-in subagent (Explore, Plan, general-purpose)
to search warden first. The canon is on disk under `warden/canon/` and is identical across the fleet. Cite the canon by document and section, and
put a ruling of forge's own in `docs/`.

The agents are `cc-plan` → `cc-dev` → `cc-test`, with `cc-doc`, `cc-tester` and `cc-reviewer`. `warden sync` writes them from `warden/claude/`.
A task moved to review ends with the `handoff` skill. That skill records the task's scope and dispatches `cc-reviewer` in a detached worktree of
the task's own, `~/work/forge-review-<id>`. Reviewed work lands on `dev`, which lives only in the clone, and reaches `origin` by promotion
through the `push` skill, which pushes one sha the user approved (`AGENT_WORKFLOW.md` §5b). A release the user asked for goes through the
`release` skill, which pushes the release commit alone under its fixed subject (`AGENT_WORKFLOW.md` §4b). A code review starts with the
`warden-review` skill.

Sessions start in `/src/forge`, the host repository mounted read-write, and stay there. Agents work in `~/work/forge`, a clone whose `origin` is
`/src/forge`, which the workspace script makes: `bun .claude/skills/handoff/scripts/workspace.ts` prints it, and `task <id>` prints a task's
worktree. `/src/forge` only receives the push of `main` and the release tag, and no agent edits files or runs git in it (`BUILD_TOOLING.md`
§2j).

When compacting, keep the task ids and their lanes, the epic, each task's worktree path and branch, any open handoff, each in-review task's scope
and review worktree, the approved but unpushed sha with its subject, and the last check.

## Checks

| Check | Command | When |
| --- | --- | --- |
| Interim | `bun run verify:static` | While writing — every step that judges the source without running it |
| Task | `bun run verify:unit` | Before a task moves to review; yours to run |
| Integrate | `bun run verify:unit` on the merged tree, through the check cache | On a clean verdict, before a task lands on `dev`; the integrate script runs it |
| Promotion | `bun run verify` on the approved sha | Before every push to `main`, a hotfix and a release commit included — sent to `cc-tester` |
| Browser spec | one spec, one engine | Only where a UI change needs confirming (`TESTING.md` §6a) |

`package.json` does not show two options: `bun run verify --only <step>` runs one step, and `bun run verify --list` prints a tier's steps. The
steps live in `config/steps.config.ts`, and the gate is `TEST_RUNNERS.md` §6. `verify:scheduled` belongs to the release command and the daily
cron. Agents run it only through a release the user asked for (`TESTING.md` §6a).

`bun run verify --json` prints only the failures, each as `{ step, rule, file, line, message }`. `warden check --root <worktree> --diff dev`
(MCP `warden_check`, with `diff` and with `root` naming the task or review worktree) runs the register's review patterns over a task's change
and reports each hit with its triage. From `/src/forge`, a `diff` without `root` is refused.

Code Mode is a user-level opt-in: `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` in the `env` of `~/.claude/settings.json`, on Claude Code v2.1.323 or
later in an interactive session. The agents that edit list `REPL`. `cc-reviewer` and `cc-tester` do not list it, so their read-only guarantee
holds.

Use `oxlint` (not `eslint`), `bun fmt` (not `prettier`, `oxfmt` or `biome`), `bun check` (not `tsc`), and the custom types stub (not `bun-types`,
`TEST_RUNNERS.md` §1b).

## Where new code goes

Put code in the namespace that its concern belongs to. Extend an existing capability rather than duplicate it. Classify a namespace as leaf or
integration first. Add no undeclared cross-namespace dependency (`NAMESPACE_DESIGN.md` §3). Runtime source uses standard Web APIs only, because it
runs on Workers. `src/tooling/` is the build-time exception.

| Adding… | Goes to | Recipe |
| --- | --- | --- |
| Authentication, permissions, API-key lifecycle | `auth` — identity is application-layer, never `security` | `NAMESPACES.md` §5h |
| CORS, webhook signature verification | `security` — transport-layer hardening only | `NAMESPACES.md` §5a, §5l |
| SSR component | `ui/core` (markup only) | `NAMESPACES.md` §5b, `UI_SSR_COMPONENTS.md` |
| Browser controller, signal, lazy resource | `ui/client` — never imported from Worker code | `NAMESPACES.md` §5f |
| A third pipeline builder beyond `definePage`/`defineAction` | a new `handler` namespace holding all of them | `NAMESPACES.md` §5c |
| Response builder, header class, streaming | `http` — never `@remix-run/headers` directly | `NAMESPACES.md` §5d |
| Escaping, URL scheme checks, `SafeHtml` | `html` | `NAMESPACES.md` §5m |
| A renderer or a construct inside one | a child of `render/` | `NAMESPACES.md` §5j |
| A design rule or UI anti-pattern | `src/ui/design/`, not `docs/` | `UI_DESIGN_GUIDANCE.md` §5a |
| A build-time module | drives a builder: `src/tooling/assets`; is a builder: the namespace that owns the artifact | `ASSET_PIPELINE.md` §2c |
| A relaxation that production shall not hold | a `*.dev.ts` behind a strict-by-default `#relax` import | `NAMESPACES.md` §5i |
| An app secret recoverable at rest | `crypto/keyring`, not `auth` | `NAMESPACES.md` §5k |
| A command, gate check, lint rule, release step, D1 verb | `src/tooling/*` — never Worker-reachable | `NAMESPACES.md` §5g |
