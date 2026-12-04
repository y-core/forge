---
name: handoff
description: >
  Hand finished work to review and take what passes to the user's commit — confirm the task check is green, move the task to review with its
  scope, dispatch the `cc-reviewer` agent in the background with the brief alone, then, on a clean verdict, run the full gate through
  `cc-tester` and ask the user to approve the commit. Use when work moves to `review`. Takes task ids, an epic or a wave, and defaults to the
  tasks this session just finished.
argument-hint: "[task-ids|epic|wave]"
---

# Handoff

Hand each finished task to review as a stated scope, then start a reviewer in the background. You own the work; the reviewer is
**`cc-reviewer`**, which starts with nothing but the ledger. Everything happens in `/src/forge-eval-consumer`, the one checkout, on `main`
(`AGENT_WORKFLOW.md` §5b).

**The ledger is the payload and the brief is only a doorbell.** Prose in the brief is a second copy that can disagree with the record. It also
anchors a reader whose value is that it has no opinion yet.

1. **Settle the set.** Take the ids you were given. If you were given none, take the tasks this session just finished. An epic or a wave names
   a set; it never widens one. One handoff is in the checkout at a time: usually one task, or a set the user handed over together
   (`AGENT_WORKFLOW.md` §4b).
2. **Check it.** `bun run verify:unit` is green on the tree as it stands. A red check is not a handoff: fix the cause and run it again.
3. **State the scope** (`AGENT_WORKFLOW.md` §5a). It is `uncommitted` for work not yet committed, the usual case, or `HEAD~<n>..HEAD`, on a clean
   checkout (`git status --short` prints nothing), for commits already on `main` that no review has read, such as a release commit
   (`HEAD~1..HEAD`).
4. **Move each task to `review`** with a resolution that starts `scope: <scope>; check: verify:unit green;` and then says what was done. For a
   task already in `review`, write the new prefix with `edit_task`.
5. **Dispatch** one background `Agent`, `subagent_type: cc-reviewer`, whose prompt is the brief and nothing else: no summary, no hint where to
   look, no expected verdict.

   ```text
   handoff: <n> task(s) in review
   ids: <task-id>, ...
   scope: <task-id> <scope>
   ```

**Do not review in this thread**, and do not review by an agent that wrote the work. **Do not change the tree while the review runs**: the reviewer
reads the checkout as it stands. **The verdict is the reviewer's**: do not re-word or overturn it. Moving a task on after it — to `done` once its
commit lands, back to `doing` on a red gate or a declined approval — is yours. Tell the user the review is running, then stop; the notification is
the verdict.

**On the verdict:**

- **A filed finding** reopens its task, and every task of a set that shares its `uncommitted` scope. Fix it inside the task's scope, never as a
  task of its own, then hand off the task, its set and its bugs together as a new review.
- **A clean verdict on a release commit** needs nothing further: the release command already gated and committed it, and the user's request was
  its approval (`AGENT_WORKFLOW.md` §4b). Move the task to `done`, tell the user the version and the tag, and stop.
- **Any other clean verdict** goes to the full gate: dispatch `cc-tester` to run `bun run verify` on the checkout. On red, move the task back to
  `doing`; the owner fixes the cause and the task is handed off again. For commits already on `main` (`HEAD~<n>..HEAD`), there is nothing to
  commit: after a green gate, run `bun run verify:unit --reuse` and move the task to `done` only when it prints `reused the passing runtime run of
  tree <hash>` for the `tree <hash>` the reviewer recorded.
- **On green**, ask the user to approve the commit, naming the task, the files it changes and the subject, which is the task's summary. One
  handoff is one commit, a set included; a set the user wants as several commits goes back as several handoffs. Once they approve, run `bun run
  verify:unit --reuse` and commit only when it prints `reused the passing runtime run of tree <hash>` for the `tree <hash>` the reviewer recorded.
  A miss runs only the `unit` tier and is no answer: send the gate to `cc-tester` again. Commit with exactly the approved subject; then move the
  task to `done`, unless it is a reopened release task, which waits for the release re-run (`AGENT_WORKFLOW.md` §4b). A declined approval moves
  the task back to `doing`. Never push: the user pushes from the host.
