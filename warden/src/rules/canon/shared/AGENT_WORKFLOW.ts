import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "agent-workflow-exit-suffix",
    statement:
      'Where an agent states a command\'s exit status explicitly, it shall append exactly `; echo "EXIT:$?"` to the command, with no `&&` before it, no pipe in the statement and no variant.',
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`&&\s*echo\s+"?EXIT|\|[^;]*;\s*echo\s+"?EXIT:|\b(?:exit|RC)=\$\?|\becho\s+(?!"EXIT:\$\?")[^;&|]*\$\?`,
        paths: ["warden/claude/", "docs/"],
        pcre: true,
        level: "warn",
        triage: "A line quoting a refused form to explain why it is refused is fine; a command written to be run with one is the defect.",
        examples: {
          hits: [
            ["docs/a.md", 'bun test && echo "EXIT:$?"'],
            ["docs/a.md", "bun test | tee out; echo EXIT:$?"],
            ["docs/a.md", 'bun test; echo "exit $?"'],
          ],
          passes: [["docs/a.md", 'bun test; echo "EXIT:$?"']],
        },
      },
    ],
  },
  {
    id: "agent-workflow-no-brace-expansion",
    statement: "A shell command written for an agent to run shall not use brace expansion.",
    detectors: [
      {
        kind: "rg",
        pattern: String.raw`\{(?!\d+,\d*\})[^{}\s":]+,[^{}\s":]+\}|\{\d+\.\.\d+\}`,
        pcre: true,
        paths: ["warden/claude/", "docs/", "CLAUDE.md", "AGENTS.md"],
        level: "warn",
        triage:
          "A brace that is no shell word is fine — a JSON literal, a glob a config file reads, a set of subpaths in prose, or a line quoting the refused form; a command written to be run with one is the defect.",
        examples: {
          hits: [
            ["docs/BUILD_TOOLING.md", "rg -n TODO src/file.{ts,tsx}"],
            ["warden/claude/skills/shared/merge/SKILL.md", "for i in {1..9}; do bun test shard$i; done"],
          ],
          passes: [
            ["docs/BUILD_TOOLING.md", "rg -n TODO src/file.ts src/file.tsx"],
            ["docs/BUILD_TOOLING.md", "const { a, b } = value;"],
            ["src/tooling/root/bin.ts", "rg -n TODO src/file.{ts,tsx}"],
            ["docs/BUILD_TOOLING.md", "`[A-Za-z0-9_-]{1,32}` when the route is defined"],
            ["docs/BUILD_TOOLING.md", '{"desired":{"a.sql":"<sha256>","b.sql":"<sha256>"}}'],
          ],
        },
      },
    ],
  },
]);
