import { afterAll, describe, expect, it } from "bun:test";

import { commitMessageFault } from "./message";
import { type FixtureRepo, fixtureRepo } from "./repo.fixture";

const repos: FixtureRepo[] = [];
afterAll(() => {
  for (const repo of repos) repo.remove();
});

function cwd(): string {
  const repo = fixtureRepo();
  repos.push(repo);
  return repo.cwd;
}

describe("commitMessageFault()", () => {
  const at = cwd();

  it("passes a subject with a short body, and a prefix the release tooling reads", () => {
    expect(commitMessageFault(at, "minor: Refuse a commit message that copies the ledger")).toBeUndefined();
    expect(commitMessageFault(at, "Fix the squash\n\nThe rebase lost the base, so the patch id moved.\n")).toBeUndefined();
    expect(commitMessageFault(at, "Bump to v0.9.0, e.g. for the release")).toBeUndefined();
    expect(commitMessageFault(at, "Fix: the subject is never read as a trailer")).toBeUndefined();
  });

  it("names a ledger task id in the subject or the body", () => {
    expect(commitMessageFault(at, "feat-261128-42: Add the check")).toBe("names the ledger id `feat-261128-42`");
    expect(commitMessageFault(at, "Add the check\n\nCloses bug-261201-7.")).toBe("names the ledger id `bug-261201-7`");
  });

  it("names a trailer as git reads one", () => {
    expect(commitMessageFault(at, "Add the check\n\nCo-Authored-By: A <a@example.com>\n")).toBe(
      "ends in the trailer `Co-Authored-By: A <a@example.com>`",
    );
    expect(commitMessageFault(at, "Add the check\n\nSigned-off-by: A <a@example.com>")).toBe(
      "ends in the trailer `Signed-off-by: A <a@example.com>`",
    );
  });

  it("names a line that only lists files, bulleted or comma-separated", () => {
    expect(commitMessageFault(at, "Add the check\n\n- warden/src/workflow/message.ts\n")).toBe("lists files — `- warden/src/workflow/message.ts`");
    expect(commitMessageFault(at, "Add the check\n\n`src/a.ts`, `docs/B.md`, README.md")).toBe(
      "lists files — ``src/a.ts`, `docs/B.md`, README.md`",
    );
    expect(commitMessageFault(at, "Add the check\n\nMoves the parse into src/a.ts so the gate reads it.")).toBeUndefined();
  });
});
