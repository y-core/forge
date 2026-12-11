import { defineRules } from "../../define";

export const rules = defineRules([
  {
    id: "agent-guide-no-tally",
    statement: "A governing document shall record that a thing exists, and shall not record how many of it exist.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-frontmatter-fields",
    statement:
      "A governing document's frontmatter shall carry `title` and `description`, and shall carry no other key unless the repository's `requiredFrontmatter` setting names it for that document's directory.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-description-length",
    statement: "A governing document's frontmatter `description` shall be at most 200 characters.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-links-resolve",
    statement:
      "A citation's path, section and anchor shall resolve against its target, every link definition shall be used, and every link id shall be defined.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-size-limit",
    statement: "A numbered governing document shall not exceed 800 lines.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-quick-reference",
    statement: "A numbered governing document shall open with a `## 0. Quick Reference` holding one line per `##` and per `###` section.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-no-history",
    statement: "A governing document shall carry no calendar date, task or ticket identifier, or changelog note.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-governance-links-one-way",
    statement: "Implementation may cite governance, but a governance document shall not link into a repository's own files.",
    detectors: [{ kind: "rg", pattern: String.raw`(?:\]\(|\]:\s*)(?:\.\./){2}`, paths: ["warden/canon/"], include: ["*.md"], level: "fail" }],
  },
  {
    id: "agent-guide-unique-filename",
    statement: "Two governing documents reachable from one repository shall not share a filename, a canon `libs` and `apps` pair aside.",
    detectors: [{ kind: "step", label: "warden:index" }],
  },
  {
    id: "agent-guide-agents-reconciled",
    statement:
      "Every agent `CLAUDE.md` names shall have a definition under `.claude/agents/`, and every defined agent shall be named in `CLAUDE.md`.",
    detectors: [{ kind: "step", label: "warden" }],
  },
  {
    id: "agent-guide-placement-recipe",
    statement:
      "Every row of the `Where new code goes` table in `CLAUDE.md` shall cite a section-anchored recipe, and `CLAUDE.md` shall keep no unfilled seed slot.",
    detectors: [{ kind: "step", label: "warden" }],
  },
  {
    id: "agent-guide-rule-in-register",
    statement: "A rule with an id shall have its sentence only in the rule register, and the prose its marker opens shall not restate it.",
    detectors: [{ kind: "step", label: "validate-rules" }],
  },
  {
    id: "agent-guide-normative-words",
    statement:
      "A rule statement shall state a requirement with `shall` or `shall not`, a Default rule shall state its goal with `should`, and no statement shall use `must`, `need to`, `has to` or `is required`.",
    detectors: [{ kind: "step", label: "validate-rules" }],
  },
  {
    id: "agent-guide-source-of-truth-register",
    statement: "A repository that keeps a `docs/` directory shall keep its source-of-truth register at `docs/SOURCE_OF_TRUTH.md`.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-reference-style-links",
    statement:
      "A governing document shall link another document reference-style, with one definition per destination, sorted by id, in one block at the end of the file.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-sentence-case-headings",
    statement: "A heading shall be written in sentence case, and shall be unique within its file.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-heading-length",
    statement: "A numbered section's title shall be 3 to 8 words long, its number not counted, `## 0. Quick Reference` excepted.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-link-id-initials",
    statement:
      "A reference-link id shall start with its target's filename initials, a lower-case target's name, or a target README's directory name.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-descriptive-link-text",
    statement: "A link's text shall name what the link leads to, and shall not be `here`, `this page` or a bare URL.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-opening-blockquote",
    statement:
      "A numbered governing document shall follow its H1 with a blockquote holding its purpose, then a `Reader:` line, then any `Defers to:` line, in that order.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-readme-shape",
    statement:
      "A README shall open with a problem paragraph and an import line, then `## Getting started`, then one section per task, and shall close with `## See also`, a container README routing to its children in place of the import and the start.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-audience-field",
    statement: "In a library, every `docs/` document and every `README.md` under `src/` shall carry an `audience` of `consumer` or `internal`.",
    detectors: [{ kind: "step", label: "validate-docs" }],
  },
  {
    id: "agent-guide-agent-skill-shape",
    statement:
      "An agent definition shall order its body as the role opening, its sections, `## Boundaries` and then `## Return format` or `## Verdict format`, and a skill shall have one H1 and a `description` that starts `Use when`.",
    detectors: [{ kind: "step", label: "warden" }],
  },
]);
