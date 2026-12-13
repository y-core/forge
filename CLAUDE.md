# CLAUDE.md

This file tells an agent in forge where the rules live, which check to run and where new code goes.

Forge ships raw TypeScript with no build step, consumed through the `@y-core/forge/{namespace}` export map, as a facade over `valibot` and
`@remix-run/*`. It ships no deprecation shims before v1.0.0: a breaking change is made outright (`FORGE_STRUCTURE.md` §7).

The rules are the governing documents: the fleet canon under `warden/canon/` (identical across the fleet; `warden/CATALOGUE.md` lists it) and
forge's own rulings in `docs/`. Cite the canon by document and section (`AGENT_GUIDE.md` §1), and put a ruling of forge's own in `docs/`.

The agents are `cc-plan` → `cc-dev` → `cc-test`, with `cc-doc`, `cc-prereview`, `cc-tester` and `cc-reviewer`. `warden sync` writes them from
`warden/claude/`. A task moved to review ends with the `handoff` skill. That skill records the task's scope, `uncommitted` or `HEAD~<n>..HEAD`, and
dispatches `cc-reviewer` to review it in place. On a clean verdict `cc-tester` runs the full gate, and the task is committed on `main` once the user
approves the commit; the user pushes to GitHub from the host (`AGENT_WORKFLOW.md` §5b). A release the user asked for goes through the `release`
skill, which commits and tags the release on `main` (`AGENT_WORKFLOW.md` §4b). A code review starts with the `warden-review` skill.

Sessions and agents work in `/src/forge`, the host repository mounted read-write, on `main`, one handoff at a time. No agent commits without the
user's approval, and none pushes, switches branch or makes a worktree (`BUILD_TOOLING.md` §2j).

When compacting, keep the task ids and their lanes, the epic, any open handoff, each in-review task's scope, the tree the open handoff's last
verdict block named, the reviewed but uncommitted task awaiting approval, and the last check.

## Checks

| Check | Command | When |
| --- | --- | --- |
| Interim | `bun run verify:static` | While writing — every step that judges the source without running it |
| Task | `bun run verify:unit` | Before a task moves to review; yours to run |
| Approval | `bun run verify` on the reviewed tree | Before the user approves a commit — sent to `cc-tester`; a release is gated by `verify:scheduled` in the release command instead |
| Browser spec | one spec, one engine | Only where a UI change needs confirming (`TESTING.md` §6a) |

`package.json` does not show two options: `bun run verify --only <step>` runs one step, and `bun run verify --list` prints a tier's steps. The
step list lives in `config/steps.config.ts`, and `SOURCE_OF_TRUTH.md` §2f names the owner of each other part of the gate. `verify:scheduled`
belongs to the release command and the daily cron. Agents run it only through a release the user asked for (`TESTING.md` §6a).

`bun run verify --json` prints only the failures, each as `{ step, rule, file, line, message }`. `warden check --diff HEAD` runs
the register's review patterns over the uncommitted change and reports each hit with its triage.

Agents that edit list `REPL`; `cc-prereview`, `cc-reviewer` and `cc-tester` do not, so they stay read-only.

Use `oxlint` (not `eslint`), `bun fmt` (not `prettier`, `oxfmt` or `biome`), `bun check` (not `tsc`), and the custom types stub (not `bun-types`,
`TEST_RUNNERS.md` §1b).

## Where new code goes

Put code in the namespace that its concern belongs to. Extend an existing capability rather than duplicate it. Classify a namespace as leaf or
integration first. Add no undeclared cross-namespace dependency (`NAMESPACE_DESIGN.md` §3). Runtime source uses standard Web APIs only, because it
runs on Workers. `src/tooling/` is the build-time exception.

| Adding… | Goes to | Recipe |
| --- | --- | --- |
| Authentication, permissions, API-key lifecycle | `auth` — identity is application-layer, never `security` | `NAMESPACES.md` §5h |
| CORS, webhook or Web Bot Auth signature verification | `security` — transport-layer hardening only | `NAMESPACES.md` §5a, §5l, §5p |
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
| A client for an external delivery service (mail, a binding or HTTP API called at request time) | a child of `services/`; a new provider is a transport inside its capability's child | `NAMESPACES.md` §5o |
| A command, gate check, lint rule, release step, D1 verb | `src/tooling/*` — never Worker-reachable | `NAMESPACES.md` §5g |
