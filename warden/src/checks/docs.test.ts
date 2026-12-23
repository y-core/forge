import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createCheckResult } from "../../../src/tooling/gate/finding";
import {
  checkDocs as checkEveryDoc,
  type DocsCheckOptions,
  findCodeFences,
  parseSections,
  stripFences,
  validateDeferrals,
  validateFrontmatter,
  validateNoRot,
} from "./docs";
import { DOC_STANDARD_LEVELS } from "./docs-style";

function checkDocs(config: DocsCheckOptions) {
  const result = checkEveryDoc(config);
  const findings = result.findings.filter((finding) => finding.rule === undefined || !(finding.rule in DOC_STANDARD_LEVELS));
  return createCheckResult(findings, result.summary);
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "forge-docs-check-"));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source, "utf-8");
  }
  return root;
}

function doc(title: string, body: string): string {
  return `---\ntitle: ${title}\ndescription: "One sentence describing what this document governs."\n---\n\n# ${title}\n\nThe lead.\n\n## 1. One\n\n${body}\n`;
}

function docWithSub(title: string, body: string): string {
  return `---\ntitle: ${title}\ndescription: "One sentence describing what this document governs."\n---\n\n# ${title}\n\nThe lead.\n\n\n## 1. One\n\n### 1a. Sub\n\n${body}\n`;
}

function index(...rows: string[]): string {
  return `# CLAUDE.md\n\n## Governing documents\n\n${rows.join("\n")}\n`;
}

const REGISTER = { "docs/SOURCE_OF_TRUTH.md": doc("Source of Truth", "Each fact and the file that owns it.") };
const REGISTER_ROW = "- [`SOURCE_OF_TRUTH.md`](docs/SOURCE_OF_TRUTH.md): which file owns each fact";

const run = (root: string) => checkDocs({ root, packageName: "@y-core/forge", exports: {} });
const messages = (root: string) => run(root).findings.map((finding) => finding.message);

describe("checkDocs() — nested document discovery", () => {
  it("discovers a document one directory deep", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    const result = run(root);

    expect(result.ok).toBe(true);
    expect(result.summary).toStartWith("2 documents verified,");
  });

  it("does not require a document to be registered anywhere — documents live in known directories, so nothing lists them", () => {
    const root = fixtureRoot({ ".decisions/governance/TESTING.md": doc("Testing", "Body."), "CLAUDE.md": index("- nothing here") });

    expect(run(root).ok).toBe(true);
  });

  it("reports a link naming a nested document that does not exist", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`ABSENT.md`](.decisions/governance/ABSENT.md): nothing on disk",
      ),
    });

    expect(messages(root)).toContain("link target `.decisions/governance/ABSENT.md` does not exist");
  });

  it("resolves a reference-style link, and reports an anchor naming no heading in the target", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index("- [`TESTING.md`][t-1] §1: the testing rules", "", "[t-1]: .decisions/governance/TESTING.md#1-one"),
    });

    expect(run(root).ok).toBe(true);

    const rotted = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index("- [`TESTING.md`][t-1] §1: the testing rules", "", "[t-1]: .decisions/governance/TESTING.md#1-two"),
    });

    expect(messages(rotted)).toContain("`#1-two` names no heading in `.decisions/governance/TESTING.md`");
  });

  it("reports a used id nothing defines, and a definition nothing uses", () => {
    const undefined_ = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index("- [`TESTING.md`][t-1] §1: the testing rules"),
    });

    expect(messages(undefined_)).toContain("`[t-1]` is used as a link but nothing defines it");

    const unused = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index("- the testing rules", "", "[t-1]: .decisions/governance/TESTING.md#1-one"),
    });

    expect(messages(unused)).toContain("link definition `[t-1]` is never used");
  });

  it("fails rather than passing vacuously when the directory exists and holds no documents", () => {
    const root = fixtureRoot({ ".decisions/governance/.gitkeep": "", "CLAUDE.md": index("- none") });

    expect(messages(root)).toContain("`.decisions/` exists but holds no documents");
  });
});

describe("checkDocs() — the size bands, in wrapped lines", () => {
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i}.`).join("\n\n");
  const band = { warn: 20, fail: 40 };
  const sized = (root: string, exports: DocsCheckOptions["exports"] = {}) =>
    checkDocs({ root, packageName: "@y-core/forge", exports, docSize: band, readmeSize: band })
      .findings.filter((finding) => finding.message.includes("wrapped lines"))
      .map((finding) => [finding.level, finding.file, finding.message]);
  const fix = "cut what a test, a type or the register already says, or split the document";

  it("fails a numbered document over its band", () => {
    const root = fixtureRoot({ ".decisions/LONG.md": doc("Long", long), "CLAUDE.md": index("- none") });
    const count = doc("Long", long).split("\n").length - 1;

    expect(sized(root)).toEqual([["fail", ".decisions/LONG.md", `${count} wrapped lines exceeds the 40-line limit — ${fix}`]]);
  });

  it("counts a line past the prose column as every line it wraps to, a table row included", () => {
    const row = `| ${"word ".repeat(70)}|`;
    const root = fixtureRoot({ ".decisions/WIDE.md": doc("Wide", Array.from({ length: 6 }, () => row).join("\n")), "CLAUDE.md": index("- none") });

    expect(sized(root).map(([level]) => level)).toEqual(["warn"]);
  });

  it("wraps at the formatter's `printWidth`, read from the root's `.oxfmtrc.json`", () => {
    const body = Array.from({ length: 6 }, () => "word ".repeat(26)).join("\n");
    const files = { ".decisions/WIDE.md": doc("Wide", body), "CLAUDE.md": index("- none") };

    expect(sized(fixtureRoot(files))).toEqual([]);
    expect(sized(fixtureRoot({ ...files, ".oxfmtrc.json": '{ "printWidth": 120 }' })).map(([level]) => level)).toEqual(["warn"]);
  });

  it("holds a README to its own band, once per published subpath it documents", () => {
    const readme = `# storage\n\n${long}\n`;
    const count = readme.split("\n").length - 1;
    const root = fixtureRoot({ ".decisions/SHORT.md": doc("Short", "Body."), "src/storage/README.md": readme, "CLAUDE.md": index("- none") });
    const threeSubpaths = { "./storage": "./src/storage/mod.ts", "./storage/kv": "./src/storage/kv.ts", "./storage/r2": "./src/storage/r2/mod.ts" };

    expect(sized(root)).toEqual([["fail", "src/storage/README.md", `${count} wrapped lines exceeds the 40-line limit — ${fix}`]]);
    expect(sized(root, threeSubpaths)).toEqual([
      ["warn", "src/storage/README.md", `${count} wrapped lines exceeds the 60-line target (3 published subpaths) — ${fix}`],
    ]);
  });
});

describe("checkDocs() — link syntax inside an inline code span", () => {
  it("reads a code span as literal text, and still reports the real broken link beside it", () => {
    const root = fixtureRoot({ "CLAUDE.md": index("- wrap the selection as `[…](url)`, as [`ABSENT.md`](ABSENT.md) does") });

    expect(run(root).findings).toEqual([{ level: "fail", message: "link target `ABSENT.md` does not exist", file: "CLAUDE.md", line: 5 }]);
  });
});

describe("checkDocs() — cross-references across a subdirectory", () => {
  it("resolves a §N citation from one subdirectory into another", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md) §1 for the rule."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(run(root).ok).toBe(true);
  });

  it("reports a §N citation naming a section the nested target does not have", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md) §9 for the rule."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(messages(root)).toContain("`governance/TESTING.md §9` does not resolve to a section in that document");
  });

  it("reports a §N citation naming a document that exists in neither corpus", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "The rule in TSETING.md §1 applies."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(messages(root)).toContain("`TSETING.md §1` names no document in this repository or the canon");
  });

  it("resolves a bare basename while exactly one document carries it", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "The rule in TESTING.md §9 applies."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(messages(root)).toContain("`TESTING.md §9` does not resolve to a section in that document");
  });

  it("reports an unlinked basename shared by two documents rather than skipping it", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/TESTING.md": doc("Testing Local", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "The rule in TESTING.md §9 applies."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`TESTING.md`](.decisions/implementation/TESTING.md): this repository's testing notes",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(messages(root)).toContain(
      "`TESTING.md §9` is ambiguous — governance/TESTING.md and implementation/TESTING.md both match; cite the path",
    );
  });

  it("disambiguates a shared basename through the id, where the destination is not on the line at all", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/TESTING.md": doc("Testing Local", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`][t-1] §1 for the rule.\n\n[t-1]: ../governance/TESTING.md#1-one"),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`TESTING.md`](.decisions/implementation/TESTING.md): this repository's testing notes",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(messages(root).filter((message) => message.includes("ambiguous"))).toEqual([]);
  });

  it("disambiguates a shared basename by the link on the same line", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/TESTING.md": doc("Testing Local", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md) §1 for the rule."),
      "CLAUDE.md": index(
        "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
        "- [`TESTING.md`](.decisions/implementation/TESTING.md): this repository's testing notes",
        "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
      ),
    });

    expect(run(root).ok).toBe(true);
  });
});

const soleIndex = index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules");

const pairIndex = index(
  "- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules",
  "- [`SUITES.md`](.decisions/implementation/SUITES.md): this repository's suites",
);

describe("checkDocs() — citations wrapped across a line break", () => {
  it("validates a §N that opens the line after its link", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md)\n§1 for the rule."),
      "CLAUDE.md": pairIndex,
    });

    expect(run(root).ok).toBe(true);
  });

  it("reports an unresolvable §N that opens the line after its link", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md)\n§9 for the rule."),
      "CLAUDE.md": pairIndex,
    });

    expect(messages(root)).toEqual(["`governance/TESTING.md §9` does not resolve to a section in that document"]);
  });
});

describe("checkDocs() — backticked repository paths", () => {
  it("accepts `src/`, `config/`, and `.claude/` paths that exist on disk", () => {
    const root = fixtureRoot({
      "src/index.ts": "export {};\n",
      "config/steps.config.ts": "export {};\n",
      ".claude/settings.json": "{}\n",
      ".decisions/governance/TESTING.md": doc(
        "Testing",
        "The gate reads `config/steps.config.ts`, the entry `src/index.ts`, and `.claude/settings.json`.",
      ),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).ok).toBe(true);
  });

  it("reports a backticked path with nothing on disk, naming the document, line, and path", () => {
    const root = fixtureRoot({
      "src/index.ts": "export {};\n",
      ".decisions/governance/TESTING.md": doc("Testing", "The gate reads `src/absent.ts` at startup."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).findings).toEqual([
      { level: "fail", message: "path `src/absent.ts` does not exist", file: ".decisions/governance/TESTING.md", line: 12 },
    ]);
  });

  it("strips a trailing slash before resolving a directory path", () => {
    const root = fixtureRoot({
      "src/ui/mod.ts": "export {};\n",
      ".decisions/governance/TESTING.md": doc("Testing", "Components live in `src/ui/`."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).ok).toBe(true);
  });

  it("ignores tokens carrying a glob, a placeholder, or a space", () => {
    const root = fixtureRoot({
      "src/index.ts": "export {};\n",
      ".decisions/governance/TESTING.md": doc(
        "Testing",
        "Every `src/**/*.test.ts` file.\nOne `src/<name>/mod.ts` barrel.\nThe `config/{steps,gate}.ts` pair.\nUnder `src/ui/…` and `src/two words.ts`.",
      ),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).ok).toBe(true);
  });

  it("leaves a backticked path outside the decisions directory unchecked", () => {
    const root = fixtureRoot({ "README.md": "# Forge\n\nThe entry is `src/absent.ts`.\n" });

    expect(run(root).findings).toEqual([]);
  });
});

describe("checkDocs() — frontmatter keys", () => {
  it("accepts frontmatter carrying `title` and `description` only", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).ok).toBe(true);
  });

  it("reports a third frontmatter key", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body.").replace("title: Testing\n", "title: Testing\nstatus: draft\n"),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(messages(root)).toEqual(["unexpected frontmatter key `status` — `title`, `description` and `defers` only"]);
  });
});

describe("checkDocs() — a frontmatter `defers:` list", () => {
  const deferring = (list: string) => doc("Testing", "Body.").replace("title: Testing\n", `title: Testing\n${list}`);

  it("accepts a list of repository-relative paths that exist, a non-markdown file among them", () => {
    const root = fixtureRoot({
      ".decisions/TESTING.md": deferring("defers:\n  - .decisions/RUNNERS.md\n  - package.json\n"),
      ".decisions/RUNNERS.md": doc("Runners", "Body."),
      "package.json": "{}\n",
      "CLAUDE.md": index("- none"),
    });

    expect(messages(root)).toEqual([]);
  });

  it("fails a path with nothing on disk, at the entry's own line", () => {
    const root = fixtureRoot({ ".decisions/TESTING.md": deferring("defers:\n  - docs/ABSENT.md\n"), "CLAUDE.md": index("- none") });

    expect(run(root).findings.map(({ message, line }) => [line, message])).toEqual([
      [4, "`defers:` names `docs/ABSENT.md`, which does not exist — spell it from the repository root"],
    ]);
  });
});

describe("validateDeferrals()", () => {
  const root = fixtureRoot({ "docs/A.md": "# A\n" });
  const check = (frontmatter: string) => validateDeferrals("docs/B.md", `---\n${frontmatter}---\n\n# B\n`, root).map(({ message }) => message);

  it("reads a flow sequence as well as a block list", () => {
    expect(check("defers: [docs/A.md, 'docs/A.md']\n")).toEqual([]);
    expect(check("defers:\n  - docs/A.md\n")).toEqual([]);
  });

  it("refuses a scalar and an empty list", () => {
    expect(check("defers: docs/A.md\n")).toEqual(["`defers:` is a scalar — write it as a list, one `- path` per line"]);
    expect(check("defers:\n")).toEqual(["`defers:` lists nothing — list a path under it, or delete the key"]);
  });

  it("says nothing of a document with no `defers:` key", () => {
    expect(check("title: B\n")).toEqual([]);
  });
});

describe("checkDocs() — the brevity rules a document and a README are held to", () => {
  const long = `${"word ".repeat(44)}end.`;

  it("fails a long sentence in a numbered document and a `shall` in a README", () => {
    const root = fixtureRoot({
      ".decisions/TESTING.md": doc("Testing", long),
      "src/notes/README.md": "# Notes\n\nA note shall be short.\n",
      "CLAUDE.md": index("- none"),
    });

    expect(run(root).findings.map(({ file, message }) => `${file}: ${message.split(" — ")[0]}`)).toEqual([
      ".decisions/TESTING.md: sentence runs 45 words (fail above 40)",
      "src/notes/README.md: `shall` in a README states a rule",
    ]);
  });

  it("leaves an agent or skill body under an unnumbered extra directory to its own length", () => {
    const root = fixtureRoot({ "agents/dev.md": `# Dev\n\n${long}\n`, "CLAUDE.md": index("- none") });

    expect(checkDocs({ root, packageName: "@y-core/forge", exports: {}, extraDirs: ["agents"] }).findings).toEqual([]);
  });
});

describe("validateFrontmatter()", () => {
  const judge = (frontmatter: string, required: { key: string; values: string[] }[] = []) =>
    validateFrontmatter("docs/A.md", `---\n${frontmatter}\n---\n\nBody.\n`, 40, required).map((finding) => finding.message);

  it("refuses a document with no frontmatter, and one whose frontmatter never closes", () => {
    expect(validateFrontmatter("docs/A.md", "# A\n", 40).map((finding) => finding.message)).toEqual(["missing YAML frontmatter"]);
    expect(validateFrontmatter("docs/A.md", "---\ntitle: A\n", 40).map((finding) => finding.message)).toEqual(["unterminated YAML frontmatter"]);
  });

  it("refuses a blank `title` rather than reading the next line as its value", () => {
    expect(judge("title:\ndescription: One sentence.")).toEqual(["frontmatter is missing `title`"]);
  });

  it("refuses a blank `description` rather than reading the next line as its value", () => {
    expect(judge("description:\ntitle: A")).toEqual(["frontmatter is missing `description`"]);
  });

  it("refuses a blank required key rather than reading the next line as its value", () => {
    expect(judge("audience:\ntitle: consumer\ndescription: One sentence.", [{ key: "audience", values: ["consumer"] }])).toEqual([
      "frontmatter is missing `audience` — one of `consumer`",
    ]);
  });

  it.each([">", "|", ">-", "|+"])("refuses a `description: %s` block scalar, whose folded text it cannot measure", (indicator) => {
    expect(judge(`title: A\ndescription: ${indicator}\n  ${"word ".repeat(20)}`)).toEqual([
      "frontmatter `description` is a block scalar — write it on one line",
    ]);
  });

  it("refuses a `title` block scalar", () => {
    expect(judge("title: >\n  A\ndescription: One sentence.")).toEqual(["frontmatter `title` is a block scalar — write it on one line"]);
  });

  it("refuses a description over the maximum, quotes aside", () => {
    expect(judge(`title: A\ndescription: "${"x".repeat(41)}"`)).toEqual(["frontmatter `description` is 41 chars (max 40) — one sentence"]);
    expect(judge(`title: A\ndescription: "${"x".repeat(40)}"`)).toEqual([]);
  });
});

describe("parseSections()", () => {
  const judge = (...headings: string[]) => parseSections("docs/A.md", headings).findings.map((finding) => [finding.line, finding.message]);

  it("passes sections numbered `N.` and subsections numbered under their parent", () => {
    expect(judge("## 1. One", "### 1a. Sub", "## 10. Ten", "### 10a. Sub")).toEqual([]);
  });

  it("refuses a dot-notation heading and an unnumbered one", () => {
    expect(judge("## 1.2 Dotted", "## Plain")).toEqual([
      [1, "dot-notation heading `1.2 Dotted` — use `Na.`"],
      [2, "unnumbered heading `Plain` — every section needs a citable number"],
    ]);
  });

  it("refuses a section number used twice, naming the first", () => {
    expect(judge("## 1. One", "## 1. Again")).toEqual([[2, "duplicate section number `1` (first seen at line 1)"]]);
  });

  it("refuses a subsection whose number only opens with its parent's digits", () => {
    expect(judge("## 1. One", "### 10a. Sub")).toEqual([[2, "`### 10a.` is not prefixed by its parent `## 1.`"]]);
  });

  it("refuses a subsection under another section's number", () => {
    expect(judge("## 2. Two", "### 1a. Sub")).toEqual([[2, "`### 1a.` is not prefixed by its parent `## 2.`"]]);
  });
});

describe("checkDocs() — a required frontmatter key", () => {
  const AUDIENCE = [{ dir: ".decisions", key: "audience", values: ["consumer", "internal"] }];
  const withRule = (root: string) =>
    checkDocs({ root, packageName: "@y-core/forge", exports: {}, requiredFrontmatter: AUDIENCE }).findings.map((finding) => finding.message);

  const repo = (frontmatter: string) =>
    fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body.").replace("title: Testing\n", `title: Testing\n${frontmatter}`),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

  it("accepts a declared value and admits the key into the allowed set", () => {
    expect(withRule(repo("audience: consumer\n"))).toEqual([]);
  });

  it("fails a document that declares nothing", () => {
    expect(withRule(repo(""))).toEqual(["frontmatter is missing `audience` — one of `consumer` and `internal`"]);
  });

  it("fails a value it does not declare, so a typo cannot read as a decision", () => {
    expect(withRule(repo("audience: consumers\n"))).toEqual(["frontmatter `audience: consumers` is not one of `consumer` and `internal`"]);
  });

  it("leaves a repository that configures no rule exactly as it was, its closed key set included", () => {
    expect(messages(repo(""))).toEqual([]);
    expect(messages(repo("audience: consumer\n"))).toEqual(["unexpected frontmatter key `audience` — `title`, `description` and `defers` only"]);
  });
});

describe("checkDocs() — a required frontmatter key on one file name", () => {
  const README_AUDIENCE = [{ dir: "src", fileName: "README.md", key: "audience", values: ["consumer", "internal"] }];
  const withRule = (root: string, extraDirs: { dir: string; numbered: boolean }[] = []) =>
    checkDocs({ root, packageName: "@y-core/forge", exports: {}, requiredFrontmatter: README_AUDIENCE, extraDirs }).findings.map(
      (finding) => finding.message,
    );
  const readme = (frontmatter: string) => fixtureRoot({ "src/http/README.md": `---\n${frontmatter}\n---\n\n# http\n\nBody.\n` });

  it("accepts a source README carrying each key on its own line", () => {
    expect(withRule(readme('title: HTTP Responses\ndescription: "One sentence."\naudience: consumer'))).toEqual([]);
  });

  it("fails a source README whose keys are collapsed onto one line", () => {
    expect(withRule(readme('title: HTTP Responses description: "One sentence." audience: consumer'))).toEqual([
      "frontmatter is missing `audience` — one of `consumer` and `internal`",
      "frontmatter is missing `description`",
    ]);
  });

  it("leaves a numbered document of another name under the same directory to the rules it already had", () => {
    const root = fixtureRoot({ "src/design/LAYOUT.md": doc("Layout", "Body.") });
    expect(withRule(root, [{ dir: "src/design", numbered: true }])).toEqual([]);
  });

  it("refuses the key on a file no rule names, though a rule names another file", () => {
    const root = fixtureRoot({ "src/design/LAYOUT.md": doc("Layout", "Body.").replace("title: Layout\n", "title: Layout\naudience: consumer\n") });
    expect(withRule(root, [{ dir: "src/design", numbered: true }])).toEqual([
      "unexpected frontmatter key `audience` — `title`, `description` and `defers` only",
    ]);
  });

  it("leaves a source README unchecked where no rule names it", () => {
    expect(messages(readme('title: HTTP Responses description: "One sentence."'))).toEqual([]);
  });
});

describe("checkDocs() — historical phrasing", () => {
  const phrases = [
    "previously",
    "no longer",
    "used to",
    "formerly",
    "renamed from",
    "fixed by",
    "has since",
    "Previously",
    "any more",
    "it once",
    "as of version",
    "was called",
    "superseded by",
    "replaced all",
    "remains compatible",
    "for compatibility",
    "historically",
    "originally",
    "what changed is",
    "was rejected",
    "was split out of",
    "that settled",
    "is the first scheme to",
    "was introduced to",
    "until recently",
    "back then",
    "at the time of writing",
    "in an earlier release",
  ];

  for (const phrase of phrases) {
    it(`fails on \`${phrase}\``, () => {
      const root = fixtureRoot({
        ".decisions/governance/TESTING.md": doc("Testing", `The rule ${phrase} the sentinel.`),
        "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
      });

      const result = run(root);

      expect(result.ok).toBe(false);
      expect(result.findings).toEqual([
        {
          level: "fail",
          message: `historical phrasing \`${phrase}\` — governing docs carry no history`,
          file: ".decisions/governance/TESTING.md",
          line: 12,
        },
      ]);
    });
  }

  for (const kept of [
    "The legacy zone WAF rejects it.",
    "The API is deprecated upstream.",
    "No backward-compatible path is shipped.",
    "The certificate was trusted at the time.",
    "Focus lands on the first control to render.",
  ]) {
    it(`does not report \`${kept}\``, () => {
      const root = fixtureRoot({
        ".decisions/governance/TESTING.md": doc("Testing", kept),
        "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
      });

      expect(run(root).findings).toEqual([]);
    });
  }

  it("reports historical phrasing in a namespace README, not only in a numbered document", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "src/http/README.md": "# http\n\nThe helper no longer escapes its input.\n",
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(messages(root)).toEqual(["historical phrasing `no longer` — governing docs carry no history"]);
  });

  it("leaves a cited tree alone, since only its home repository can change it", () => {
    const root = fixtureRoot({
      "docs/TESTING.md": doc("Testing", "Body."),
      "warden/canon/libs/CODE_RULES.md": doc("Code rules", "The rule previously named the sentinel."),
      "CLAUDE.md": index("- [`TESTING.md`](docs/TESTING.md): the testing rules"),
    });

    const findings = checkDocs({ root, packageName: "@y-core/forge", exports: {}, decisionsDir: "docs", citableDirs: ["warden/canon/libs"] });
    expect(findings.findings.map((finding) => finding.message)).toEqual([]);
  });

  it("does not report historical phrasing inside a fenced code block", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "```md\nThe rule previously named the sentinel.\n```"),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).findings).toEqual([]);
  });

  it("does not report historical phrasing inside an inline code span", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "The `no longer` flag is read at startup."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).findings).toEqual([]);
  });
});

describe("checkDocs() — inventory counts", () => {
  const counted: [string, string][] = [
    ["The roster lists the five agents.", "five agents"],
    ["Three runners cover the suites.", "Three runners"],
    ["Each mode takes the same seven flags.", "seven flags"],
    ["Four namespaces sit below the split.", "Four namespaces"],
    ["The roster is closed and there are five.", "there are five"],
    ["There are three runners.", "There are three"],
    ["Pick one of the seven.", "one of the seven"],
    ["It walks its four states in order.", "four states"],
    ["Two further directories are permitted members of the tree.", "Two further directories"],
    ["The mounting doc owns the three route builders.", "three route builders"],
    ["Each mode takes the same four, in order.", "the same four"],
    ["It never holds any of the three.", "the three"],
  ];

  for (const [body, count] of counted) {
    it(`fails on \`${count}\``, () => {
      const root = fixtureRoot({
        ".decisions/governance/TESTING.md": doc("Testing", body),
        "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
      });

      const result = run(root);

      expect(result.ok).toBe(false);
      expect(result.findings).toEqual([
        {
          level: "fail",
          message: `inventory count \`${count}\` — a governing doc records that a thing exists, not how many`,
          file: ".decisions/governance/TESTING.md",
          line: 12,
        },
      ]);
    });
  }

  const kept = [
    "A document fails above 800 lines.",
    "The manifest is at schema version 3 of that format.",
    "The rule it answers to is §1.",
    "The barrel exports exactly two symbols.",
    "Take one of exactly four things.",
    "The roster names `five agents` in one place.",
    "A tree cannot hold two commands answering to one word.",
    "It pins agreement between two files rather than behavior.",
    "Nothing separates them, so the two cases read alike.",
    'Delete a count standing in for what it counts — "five agents", "three runners".',
    'There are two flag types — `"boolean"` and `"string"`.',
    'Forbidden: "five agents", "the same seven flags", "three runners".',
    "Forbidden: “five agents”, “the same seven flags”, “three runners”.",
    "Take one of the four: lint, types, unit and browser.",
    "A surface holds at most four.",
    "Pick the two, then stop.",
  ];

  for (const body of kept) {
    it(`does not report \`${body}\``, () => {
      const root = fixtureRoot({
        ".decisions/governance/TESTING.md": doc("Testing", body),
        "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
      });

      expect(run(root).findings).toEqual([]);
    });
  }

  it("reports a count in a heading", () => {
    const counting = [
      "---",
      "title: Testing",
      'description: "One sentence describing what this document governs."',
      "---",
      "",
      "# Testing",
      "",
      "The lead.",
      "",
      "",
      "## 1. One",
      "",
      "Body.",
      "",
      "### 1a. The Three Modes",
      "",
      "Body.",
      "",
    ].join("\n");

    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": counting,
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    const message = "inventory count `Three Modes` — a governing doc records that a thing exists, not how many";
    expect(run(root).findings).toEqual([{ level: "fail", message, file: ".decisions/governance/TESTING.md", line: 15 }]);
  });
});

describe("checkDocs() — section citations", () => {
  it("validates every member of a conjunct chain against the cited document", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": docWithSub("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md) §1 and §1a for the rule."),
      "CLAUDE.md": pairIndex,
    });

    expect(run(root).ok).toBe(true);
  });

  it("reports the unresolvable member of a conjunct chain", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": docWithSub("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md) §1 and §9 for the rule."),
      "CLAUDE.md": pairIndex,
    });

    expect(messages(root)).toEqual(["`governance/TESTING.md §9` does not resolve to a section in that document"]);
  });

  it("resolves a §N after an inline link carrying an anchor against the linked document, not the citing one", () => {
    const cite = (body: string) =>
      messages(
        fixtureRoot({
          ".decisions/governance/TESTING.md": docWithSub("Testing", "Body."),
          ".decisions/implementation/SUITES.md": doc("Suites", body),
          "CLAUDE.md": pairIndex,
        }),
      );

    expect(cite("See [`TESTING.md`](../governance/TESTING.md#1a-sub) §1a for the rule.")).toEqual([]);
    expect(cite("See [`TESTING.md`](../governance/TESTING.md#1a-sub) §9 for the rule.")).toEqual([
      "`governance/TESTING.md §9` does not resolve to a section in that document",
    ]);
  });

  it("resolves a §N written inside the link text against the linked document", () => {
    const cite = (body: string) =>
      messages(
        fixtureRoot({
          ".decisions/governance/TESTING.md": docWithSub("Testing", "Body."),
          ".decisions/implementation/SUITES.md": doc("Suites", body),
          "CLAUDE.md": pairIndex,
        }),
      );

    expect(cite("See [`TESTING.md` §1a](../governance/TESTING.md#1a-sub) for the rule.")).toEqual([]);
    expect(cite("See [`TESTING.md` §9](../governance/TESTING.md#1a-sub) for the rule.")).toEqual([
      "`TESTING.md §9` does not resolve to a section in that document",
    ]);
  });

  it("checks a §N opening the line after an inline link with an anchor", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": docWithSub("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md#1a-sub)\n§9 for the rule."),
      "CLAUDE.md": pairIndex,
    });

    expect(messages(root)).toEqual(["`governance/TESTING.md §9` does not resolve to a section in that document"]);
  });

  it("accepts a bare §N naming a section of the citing document", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "The rule in §1 governs it."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).ok).toBe(true);
  });

  it("reports a bare §N the citing document has no section for", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "The rule in §7 governs it."),
      "CLAUDE.md": index("- [`TESTING.md`](.decisions/governance/TESTING.md): the testing rules"),
    });

    expect(run(root).findings).toEqual([
      {
        level: "fail",
        message: "intra-document `§7` does not resolve to a section in this file",
        file: ".decisions/governance/TESTING.md",
        line: 12,
      },
    ]);
  });

  it("reports a dangling bare §N on a line that also carries an inter-document citation", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      ".decisions/implementation/SUITES.md": doc("Suites", "See [`TESTING.md`](../governance/TESTING.md) §1. It also names §7."),
      "CLAUDE.md": pairIndex,
    });

    expect(messages(root)).toEqual(["intra-document `§7` does not resolve to a section in this file"]);
  });
});

describe("checkDocs() — a configured root that is not there", () => {
  it("fails when the configured `decisionsDir` is absent, though the other roots still yield files", () => {
    const root = fixtureRoot({ ".decisions/governance/TESTING.md": doc("Testing", "Body."), "CLAUDE.md": soleIndex });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: {}, decisionsDir: "docs" });

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => finding.message)).toContain("`docs/` is configured but does not exist");
  });

  it("stays silent when `decisionsDir` is absent and was never configured", () => {
    const root = fixtureRoot({ "CLAUDE.md": index("- nothing here") });

    expect(messages(root)).toEqual([]);
  });
});

describe("checkDocs() — a citable root this repository does not own", () => {
  const canon = (rows: string) => ({
    "docs/SUITES.md": doc("Suites", rows),
    "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites"),
    "warden/canon/libs/TESTING.md": doc("Testing", "Body."),
  });
  const runCanon = (root: string) =>
    checkDocs({ root, packageName: "@y-core/forge", exports: {}, decisionsDir: "docs", citableDirs: ["warden/canon/shared", "warden/canon/libs"] });

  it("resolves a citation into the canon", () => {
    const root = fixtureRoot(canon("See [`TESTING.md`](../warden/canon/libs/TESTING.md) §1."));

    expect(runCanon(root).findings.map((finding) => finding.message)).toEqual([]);
  });

  it("fails a citation naming a section the canon document does not have", () => {
    const root = fixtureRoot(canon("See [`TESTING.md`](../warden/canon/libs/TESTING.md) §9."));

    expect(runCanon(root).findings.map((finding) => finding.message)).toEqual([
      "`libs/TESTING.md §9` does not resolve to a section in that document",
    ]);
  });

  it("does not hold the canon itself to a consumer's own document rules", () => {
    const root = fixtureRoot(canon("Body."));

    expect(runCanon(root).ok).toBe(true);
  });

  it("reads a bare basename matching both a local document and a canon one as the local one", () => {
    const root = fixtureRoot({
      "docs/TESTING.md": doc("Testing", "It also names TESTING.md §1."),
      "CLAUDE.md": index("- [`TESTING.md`](docs/TESTING.md): the testing rules"),
      "warden/canon/libs/TESTING.md": docWithSub("Testing", "Body."),
    });

    expect(runCanon(root).findings.map((finding) => finding.message)).toEqual([]);
  });

  it("checks a bare basename matching both against the local document, not the canon one", () => {
    const root = fixtureRoot({
      "docs/TESTING.md": doc("Testing", "It also names TESTING.md §1a."),
      "CLAUDE.md": index("- [`TESTING.md`](docs/TESTING.md): the testing rules"),
      "warden/canon/libs/TESTING.md": docWithSub("Testing", "Body."),
    });

    expect(runCanon(root).findings.map((finding) => finding.message)).toEqual(["`TESTING.md §1a` does not resolve to a section in that document"]);
  });
});

describe("checkDocs() — a citable root cited under a prefix that is not its directory name", () => {
  const library = (rows: string) => ({
    "docs/SUITES.md": doc("Suites", rows),
    "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites"),
    "node_modules/forge/docs/HTMX.md": doc("HTMX", "Body."),
  });
  const runLibrary = (root: string) =>
    checkDocs({
      root,
      packageName: "consumer-app",
      exports: {},
      decisionsDir: "docs",
      citableDirs: [{ dir: "node_modules/forge/docs", as: "forge" }],
    });

  it("resolves a citation spelled under the prefix", () => {
    const root = fixtureRoot(library("See forge/HTMX.md §1."));

    expect(runLibrary(root).findings.map((finding) => finding.message)).toEqual([]);
  });

  it("fails a citation naming a section the library document does not have", () => {
    const root = fixtureRoot(library("See forge/HTMX.md §9."));

    expect(runLibrary(root).findings.map((finding) => finding.message)).toEqual([
      "`forge/HTMX.md §9` does not resolve to a section in that document",
    ]);
  });

  it("resolves a same-line link into the aliased tree", () => {
    const root = fixtureRoot(library("See [`HTMX.md`](../node_modules/forge/docs/HTMX.md) §1."));

    expect(runLibrary(root).findings.map((finding) => finding.message)).toEqual([]);
  });

  it("keys a plain-string entry by its own directory name, unchanged", () => {
    const root = fixtureRoot({
      "docs/SUITES.md": doc("Suites", "See [`TESTING.md`](../warden/canon/libs/TESTING.md) §1."),
      "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites"),
      "warden/canon/libs/TESTING.md": doc("Testing", "Body."),
    });

    expect(
      checkDocs({ root, packageName: "@y-core/forge", exports: {}, decisionsDir: "docs", citableDirs: ["warden/canon/libs"] }).findings.map(
        (finding) => finding.message,
      ),
    ).toEqual([]);
  });

  it("prefers this repository's own document for a bare basename the library also carries", () => {
    const root = fixtureRoot({
      "docs/HTMX.md": doc("HTMX", "It also names HTMX.md §1."),
      "CLAUDE.md": index("- [`HTMX.md`](docs/HTMX.md): the htmx rules"),
      "node_modules/forge/docs/HTMX.md": docWithSub("HTMX", "Body."),
    });

    expect(runLibrary(root).findings.map((finding) => finding.message)).toEqual([]);
  });
});

describe("checkDocs() — which canon tree a bare citation means", () => {
  const trees = (body: Record<string, string>) => ({
    "docs/SUITES.md": doc("Suites", "Body."),
    "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites"),
    "warden/canon/libs/CODE_RULES.md": doc("Code Rules", "Body."),
    "warden/canon/apps/CODE_RULES.md": doc("Code Rules", "Body."),
    "warden/canon/shared/AGENT_GUIDE.md": doc("Agent Guide", "Body."),
    ...body,
  });
  const runTrees = (root: string, kind?: "libs" | "apps") =>
    checkDocs({
      root,
      packageName: "@y-core/forge",
      exports: {},
      decisionsDir: "docs",
      ...(kind === undefined ? {} : { kind }),
      citableDirs: ["warden/canon/shared", "warden/canon/libs", "warden/canon/apps"],
      extraDirs: [
        { dir: "warden/claude/agents/libs", kind: "libs" },
        { dir: "warden/claude/agents/apps", kind: "apps" },
        { dir: "warden/canon/shared", kind: "shared" },
      ],
    }).findings.map((finding) => finding.message);

  it("resolves a citation from a kind-scoped reader to that reader's own tree", () => {
    const root = fixtureRoot(trees({ "warden/claude/agents/apps/cc-dev.md": doc("Dev", "It names CODE_RULES.md §1.") }));

    expect(runTrees(root)).toEqual([]);
  });

  it("names the reader's own tree when the cited section is missing from it", () => {
    const root = fixtureRoot(trees({ "warden/claude/agents/libs/cc-dev.md": doc("Dev", "It names CODE_RULES.md §9.") }));

    expect(runTrees(root)).toEqual(["`CODE_RULES.md §9` does not resolve to a section in that document"]);
  });

  it("falls back to `shared` for a document the reader's own tree does not carry", () => {
    const root = fixtureRoot(trees({ "warden/claude/agents/libs/cc-dev.md": doc("Dev", "It names AGENT_GUIDE.md §1.") }));

    expect(runTrees(root)).toEqual([]);
  });

  it("requires a citation from `shared` to hold in every tree carrying the document", () => {
    const root = fixtureRoot({ ...trees({}), "warden/canon/shared/AGENT_GUIDE.md": doc("Agent Guide", "It names CODE_RULES.md §1.") });

    expect(runTrees(root)).toEqual([]);
  });

  it("names the tree that is missing the section a `shared` document cites", () => {
    const root = fixtureRoot({
      ...trees({}),
      "warden/canon/shared/AGENT_GUIDE.md": doc("Agent Guide", "It names CODE_RULES.md §1a."),
      "warden/canon/libs/CODE_RULES.md": docWithSub("Code Rules", "Body."),
    });

    expect(runTrees(root)).toEqual(["`CODE_RULES.md §1a` does not resolve to a section in `apps/CODE_RULES.md`"]);
  });

  it("resolves a local citation into the canon at this repository's own kind", () => {
    const root = fixtureRoot({ ...trees({}), ...REGISTER, "docs/SUITES.md": doc("Suites", "It names CODE_RULES.md §1a.") });

    expect(runTrees(root, "libs")).toEqual(["`CODE_RULES.md §1a` does not resolve to a section in that document"]);
  });

  it("resolves a citation from an extra directory that declares no kind at this repository's own kind", () => {
    const root = fixtureRoot({ ...trees({}), ...REGISTER, "notes/GUIDE.md": doc("Guide", "It names CODE_RULES.md §1a.") });
    const runAt = (kind: "libs" | "apps") =>
      checkDocs({
        root,
        packageName: "@y-core/forge",
        exports: {},
        decisionsDir: "docs",
        kind,
        citableDirs: ["warden/canon/shared", "warden/canon/libs", "warden/canon/apps"],
        extraDirs: [{ dir: "notes" }],
      }).findings.map((finding) => finding.message);

    expect(runAt("libs")).toEqual(["`CODE_RULES.md §1a` does not resolve to a section in that document"]);
  });

  it("reports a local citation into a canon of more than one tree as ambiguous when no kind is declared", () => {
    const root = fixtureRoot({ ...trees({}), "docs/SUITES.md": doc("Suites", "It names CODE_RULES.md §1.") });

    expect(runTrees(root)).toEqual(["`CODE_RULES.md §1` is ambiguous — libs/CODE_RULES.md and apps/CODE_RULES.md both match; cite the path"]);
  });
});

describe("checkDocs() — extra directories", () => {
  it("discovers a document nested inside an extra directory", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": soleIndex,
      "warden/claude/agents/nested/cc-dev.md": doc("Dev", "Ratified on 2026-01-01."),
    });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: {}, extraDirs: ["warden/claude/agents"] });

    expect(result.findings.map((finding) => finding.message)).toEqual(["calendar date `2026-01-01` — governing docs carry no history"]);
  });

  it("leaves an unmarked extra directory's unnumbered prose alone", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": soleIndex,
      "corpus/floor.md": "# Floor\n\n## Verify\n\nBody.\n",
    });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: {}, extraDirs: ["corpus"] });

    expect(result.findings.map((finding) => finding.message)).toEqual([]);
  });

  it("holds a `numbered` extra directory to the numbering and frontmatter rules", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": soleIndex,
      "corpus/floor.md": "# Floor\n\n## Verify\n\nBody.\n",
    });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: {}, extraDirs: [{ dir: "corpus", numbered: true }] });

    expect(result.findings.map((finding) => `${finding.level}: ${finding.message}`)).toEqual([
      "fail: unnumbered heading `Verify` — every section needs a citable number",
      "fail: missing YAML frontmatter",
    ]);
  });

  it("registers no citation key for a `numbered` extra directory, leaving the canon's own tree keys standing", () => {
    const root = fixtureRoot({
      "docs/SUITES.md": doc("Suites", "It names [`CODE_RULES.md`][cr-1] §1.\n\n[cr-1]: ../warden/canon/libs/CODE_RULES.md"),
      ...REGISTER,
      "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites", REGISTER_ROW),
      "warden/canon/libs/CODE_RULES.md": doc("Code Rules", "Body."),
      "warden/canon/apps/CODE_RULES.md": doc("Code Rules", "Body."),
      "warden/canon/shared/AGENT_GUIDE.md": doc("Agent Guide", "Body."),
    });

    const result = checkDocs({
      root,
      packageName: "@y-core/forge",
      exports: {},
      decisionsDir: "docs",
      kind: "libs",
      citableDirs: ["warden/canon/shared", "warden/canon/libs", "warden/canon/apps"],
      extraDirs: [
        { dir: "warden/canon/shared", kind: "shared", numbered: true },
        { dir: "warden/canon/libs", kind: "libs", numbered: true },
        { dir: "warden/canon/apps", kind: "apps", numbered: true },
      ],
    });

    expect(result.findings.map((finding) => finding.message)).toEqual([]);
  });
});

describe("checkDocs() — what indentation hides", () => {
  it("checks a citation wrapped onto an indented continuation line", () => {
    const body = ["A rule the reader must follow, whose citation does not fit on one line", "    (see §1z for the exception)."].join("\n");
    const root = fixtureRoot({ ".decisions/governance/TESTING.md": doc("Testing", body), "CLAUDE.md": soleIndex });

    expect(messages(root)).toEqual(["intra-document `§1z` does not resolve to a section in this file"]);
  });

  it("checks an indented bullet nested under a list item", () => {
    const body = ["- The rule.", "    - the exception, added in §1z"].join("\n");
    const root = fixtureRoot({ ".decisions/governance/TESTING.md": doc("Testing", body), "CLAUDE.md": soleIndex });

    expect(messages(root)).toEqual(["intra-document `§1z` does not resolve to a section in this file"]);
  });

  it("still strips a real indented code block, which opens after a blank line and outside a list", () => {
    const body = ["The shape of a reference:", "", "    - §1z Topic: what it decides", "    - §2z Other: what it decides"].join("\n");
    const root = fixtureRoot({ ".decisions/governance/TESTING.md": doc("Testing", body), "CLAUDE.md": soleIndex });

    expect(messages(root)).toEqual([]);
  });
});

describe("checkDocs() — binding a subpath to its governance", () => {
  const catalogDoc = (title: string, rows: string) =>
    `---\ntitle: ${title}\ndescription: "One sentence describing what this document governs."\n---\n\n# ${title}\n\nThe lead.\n\n## 1. Catalog\n\n| Export Path | Source |\n| --- | --- |\n${rows}\n`;

  const catalogIndex = index("- [`NAMESPACES.md`](docs/NAMESPACES.md): the namespace catalog");

  it("passes a subpath that a prose rule binds", () => {
    const root = fixtureRoot({
      "CLAUDE.md": catalogIndex,
      "docs/NAMESPACES.md": catalogDoc(
        "Namespaces",
        "| `@y-core/forge/http` | the HTTP output namespace |\n\nEvery HTTP output concern goes to `@y-core/forge/http`.",
      ),
    });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: { "./http": "./src/http/mod.ts" }, decisionsDir: "docs" });

    expect(result.findings.map((f) => f.message)).toEqual([]);
  });

  it("fails on a subpath a table names and no prose binds", () => {
    const root = fixtureRoot({
      "CLAUDE.md": catalogIndex,
      "docs/NAMESPACES.md": catalogDoc("Namespaces", "| `@y-core/forge/router` | the router namespace |"),
    });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: { "./router": "./src/router/mod.ts" }, decisionsDir: "docs" });

    expect(result.findings.map((f) => `${f.level}: ${f.message}`)).toEqual([
      "fail: `./router` is published but no prose rule binds it — add one, or exempt it in `unboundSubpaths`",
    ]);
  });

  it("fails on a published subpath that no document mentions at all", () => {
    const root = fixtureRoot({
      "CLAUDE.md": catalogIndex,
      "docs/NAMESPACES.md": catalogDoc("Namespaces", "\nEvery HTTP output concern goes to `@y-core/forge/http`."),
    });

    const result = checkDocs({
      root,
      packageName: "@y-core/forge",
      exports: { "./http": "./src/http/mod.ts", "./session": "./src/session/mod.ts" },
      decisionsDir: "docs",
    });

    expect(result.findings.map((f) => `${f.level}: ${f.message}`)).toEqual([
      "fail: `./session` is published but no prose rule binds it — add one, or exempt it in `unboundSubpaths`",
    ]);
  });

  it("stays silent on a subpath no prose binds when `unboundSubpaths` exempts it", () => {
    const root = fixtureRoot({
      "CLAUDE.md": catalogIndex,
      "docs/NAMESPACES.md": catalogDoc("Namespaces", "| `@y-core/forge/router` | the router namespace |"),
    });

    const result = checkDocs({
      root,
      packageName: "@y-core/forge",
      exports: { "./router": "./src/router/mod.ts" },
      decisionsDir: "docs",
      unboundSubpaths: ["./router"],
    });

    expect(result.findings.map((f) => f.message)).toEqual([]);
  });

  it("requires no document to cite every published subpath, because a namespace's README is where it is described", () => {
    const root = fixtureRoot({
      "CLAUDE.md": catalogIndex,
      "README.md": "# forge\n\nEvery failure is answered as data through `@y-core/forge/result`.\n",
      "docs/NAMESPACES.md": catalogDoc("Namespaces", "\nEvery HTTP output concern goes to `@y-core/forge/http`."),
    });

    const result = checkDocs({
      root,
      packageName: "@y-core/forge",
      exports: { "./http": "./src/http/mod.ts", "./result": "./src/result/mod.ts" },
      decisionsDir: "docs",
    });

    expect(result.findings.map((f) => f.message)).toEqual([]);
  });
});

describe("checkDocs() — a cited subpath is reachable through the exports", () => {
  const judge = (body: string, options: Partial<DocsCheckOptions> = {}, files: Record<string, string> = {}) => {
    const root = fixtureRoot({ ".decisions/governance/TESTING.md": doc("Testing", body), "CLAUDE.md": soleIndex, ...files });
    return checkDocs({ root, packageName: "@y-core/forge", exports: {}, unboundSubpaths: ["./icons/*"], ...options }).findings.map(
      (finding) => finding.message,
    );
  };

  it("refuses a subpath the exports map does not publish", () => {
    expect(judge("Read `@y-core/forge/absent` first.")).toEqual(["`@y-core/forge/absent` is not reachable through package.json exports"]);
  });

  it("passes a subpath `documentedNonExports` names", () => {
    expect(judge("Read `@y-core/forge/absent` first.", { documentedNonExports: ["./absent"] })).toEqual([]);
  });

  it("resolves a wildcard export through its target file, refusing one whose file is absent", () => {
    const exports = { "./icons/*": "./src/icons/*.ts" };
    const files = { "src/icons/check.ts": "export const CHECK = 1;\n" };

    expect(judge("Use `@y-core/forge/icons/check`.", { exports }, files)).toEqual([]);
    expect(judge("Use `@y-core/forge/icons/cross`.", { exports }, files)).toEqual([
      "`@y-core/forge/icons/cross` is not reachable through package.json exports",
    ]);
  });

  it("refuses a citation that only a key with two `*` would reach, as the exports step refuses the key", () => {
    const exports = { "./icons/*/check*": "./src/icons/*/check.ts" };
    const files = { "src/icons/solid/check.ts": "export const CHECK = 1;\n" };

    expect(judge("Use `@y-core/forge/icons/solid/check`.", { exports }, files)).toEqual([
      "`@y-core/forge/icons/solid/check` is not reachable through package.json exports",
    ]);
  });
});

describe("checkDocs() — an extra directory entry naming one document", () => {
  it("holds that document to the prose rules and leaves its siblings unread", () => {
    const root = fixtureRoot({
      ".decisions/governance/TESTING.md": doc("Testing", "Body."),
      "CLAUDE.md": soleIndex,
      "notes/ONE.md": "# One\n\nRatified on 2026-01-01.\n",
      "notes/OTHER.md": "# Other\n\nRatified on 2026-02-02.\n",
    });

    const result = checkDocs({ root, packageName: "@y-core/forge", exports: {}, extraDirs: ["notes/ONE.md"] });

    expect(result.findings.map((finding) => [finding.file, finding.message])).toEqual([
      ["notes/ONE.md", "calendar date `2026-01-01` — governing docs carry no history"],
    ]);
  });
});

describe("stripFences() — which line closes a fence", () => {
  const kept = (...lines: string[]): string[] => stripFences(lines.join("\n")).filter((line) => line !== "");

  it.each([
    ["a three-backtick line inside a four-backtick fence", ["````md", "```ts", "````", "Prose."]],
    ["a backtick line inside a tilde fence", ["~~~md", "```", "~~~", "Prose."]],
    ["a tilde line inside a backtick fence", ["```md", "~~~", "```", "Prose."]],
    ["an info string after an open fence", ["```md", "```ts", "```", "Prose."]],
    ["a longer closing fence", ["```md", "body", "`````", "Prose."]],
  ])("keeps the prose after %s", (_, lines) => {
    expect(kept(...lines)).toEqual(["Prose."]);
  });

  it("keeps a line of prose that opens with an inline code span in three backticks", () => {
    expect(kept("```a``` names it.", "Prose.")).toEqual(["```a``` names it.", "Prose."]);
  });
});

describe("findCodeFences()", () => {
  it("reads a tilde fence, and an inner shorter fence as body", () => {
    expect(findCodeFences(["~~~tsx", "<Badge />;", "~~~", "````md", "```ts", "````"].join("\n"))).toEqual([
      { lang: "tsx", flags: [], line: 2, body: "<Badge />;" },
      { lang: "md", flags: [], line: 5, body: "```ts" },
    ]);
  });

  it("reports each fence's info-string language and the markdown line its body starts on", () => {
    const source = [
      "# Title",
      "",
      "```tsx",
      "<Badge />;",
      "```",
      "",
      "Prose.",
      "",
      "``` html",
      "<p>x</p>",
      "<p>y</p>",
      "```",
      "",
      "```",
      "plain",
      "```",
    ].join("\n");

    expect(findCodeFences(source)).toEqual([
      { lang: "tsx", flags: [], line: 4, body: "<Badge />;" },
      { lang: "html", flags: [], line: 10, body: "<p>x</p>\n<p>y</p>" },
      { lang: "", flags: [], line: 15, body: "plain" },
    ]);
  });

  it("covers exactly the lines stripFences blanks, on one shared source", () => {
    const source = [
      "# Title",
      "",
      "```ts",
      "const a = 1;",
      "const b = 2;",
      "```",
      "",
      "- A list item:",
      "",
      "  ```tsx",
      "  <Card />;",
      "  ```",
      "",
      "Prose after.",
    ].join("\n");
    const lines = source.split("\n");
    const blanked = stripFences(source).flatMap((text, row) => (text === lines[row] ? [] : [row + 1]));
    const fenced = findCodeFences(source).flatMap(({ line, body }) =>
      Array.from({ length: body.split("\n").length + 2 }, (_, offset) => line - 1 + offset),
    );

    expect(fenced).toEqual(blanked);
  });

  it("drops a fence that is never closed", () => {
    const source = ["```tsx", "<Badge />;", "```", "", "```tsx", "<Card />;", "", "Prose the open fence swallowed."].join("\n");

    expect(findCodeFences(source)).toEqual([{ lang: "tsx", flags: [], line: 2, body: "<Badge />;" }]);
  });

  it("keeps an indented fence's body verbatim, indentation included", () => {
    const source = ["1. Step one:", "", "   ```tsx", "   <Stack>", "     <Badge />", "   </Stack>;", "   ```"].join("\n");

    expect(findCodeFences(source)).toEqual([{ lang: "tsx", flags: [], line: 4, body: "   <Stack>\n     <Badge />\n   </Stack>;" }]);
  });

  it("splits the info-string words after the language into flags", () => {
    expect(findCodeFences(["```ts  nocheck", "bad;", "```"].join("\n"))).toEqual([{ lang: "ts", flags: ["nocheck"], line: 2, body: "bad;" }]);
  });
});

describe("validateNoRot — ticket identifiers", () => {
  it("fails a prose line carrying a ticket identifier", () => {
    expect(validateNoRot("docs/A.md", ["Intro.", "Closed by AB12-3."]).map((finding) => [finding.line, finding.message])).toEqual([
      [2, "ticket identifier `AB12-3` — governing docs carry no task IDs"],
    ]);
  });
});

describe("validateNoRot — ledger ids", () => {
  // Assembled, so this file carries no id for the scan it tests to find.
  const id = ["spike", "261121", "07"].join("-");

  it("fails a prose line carrying a ledger id, naming the rule", () => {
    expect(validateNoRot("docs/A.md", ["Intro.", `The reason is in ${id}.`]).map((finding) => [finding.line, finding.message])).toEqual([
      [2, `ledger id \`${id}\` — a governing doc states the reason, not the ledger row that recorded it`],
    ]);
  });

  it("passes the placeholder spelling that documents the format", () => {
    expect(validateNoRot("docs/A.md", ["A task id reads `feat-YYMMDD-NN`."])).toEqual([]);
  });
});

describe("checkDocs() — a § after a link outside the corpus, and after a lower-case name", () => {
  const floor = docWithSub("Floor", "Body.");
  const runDesign = (root: string) =>
    checkDocs({ root, packageName: "@y-core/forge", exports: {}, extraDirs: ["design"] }).findings.map((finding) => finding.message);

  it("resolves a § after a reference-style link through the definition's target, and fails on a missing section", () => {
    const at = (section: string) =>
      fixtureRoot({
        ".decisions/TESTING.md": doc("Testing", "Body."),
        "design/FLOOR.md": floor,
        "CLAUDE.md": index(`- [\`FLOOR.md\`][floor] §${section}: the invariants`, "", "[floor]: design/FLOOR.md"),
      });

    expect(runDesign(at("1a"))).toEqual([]);
    expect(runDesign(at("9"))).toEqual(["`FLOOR.md §9` does not resolve to a section in that document"]);
  });

  it("resolves a § after a lower-case .md name, linked or bare, and fails on a missing section", () => {
    const at = (section: string) =>
      fixtureRoot({
        ".decisions/TESTING.md": doc("Testing", "Body."),
        "design/floor.md": floor,
        "design/reference/hierarchy.md": [
          `The budget is [\`floor.md\`][floor] §${section}, and \`../floor.md\` §1 holds the rest.`,
          "",
          "[floor]: ../floor.md",
        ].join("\n"),
      });

    expect(runDesign(at("1a"))).toEqual([]);
    expect(runDesign(at("9"))).toEqual(["`floor.md §9` does not resolve to a section in that document"]);
  });
});

describe("checkDocs() — the source-of-truth register", () => {
  const SUITES = { "docs/SUITES.md": doc("Suites", "Body.") };
  const withKind = (root: string, kind?: "libs" | "apps") =>
    checkDocs({ root, packageName: "@y-core/forge", exports: {}, decisionsDir: "docs", ...(kind === undefined ? {} : { kind }) }).findings.map(
      (finding) => [finding.file, finding.message],
    );

  it("fails a repository's `docs/` that keeps no register, naming where it belongs", () => {
    const root = fixtureRoot({ ...SUITES, "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites") });

    expect(withKind(root, "apps")).toEqual([
      ["docs/SOURCE_OF_TRUTH.md", "`docs/` keeps no `SOURCE_OF_TRUTH.md` — the register of which file owns each fact"],
    ]);
  });

  it("passes a `docs/` holding the register", () => {
    const root = fixtureRoot({ ...SUITES, ...REGISTER, "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites", REGISTER_ROW) });

    expect(withKind(root, "libs")).toEqual([]);
  });

  it("asks for no register where no canon tree is declared, as in a document set that is not a repository's", () => {
    const root = fixtureRoot({ ...SUITES, "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites") });

    expect(withKind(root)).toEqual([]);
  });
});

describe("checkDocs() — reference-style links in a governing document", () => {
  const TARGET = { "docs/OTHER.md": doc("Other", "Body.") };
  const INDEXED =
    index("- [`SUITES.md`][su]: the suites", "- [`OTHER.md`][ot]: the other", REGISTER_ROW) + "\n[ot]: docs/OTHER.md\n[su]: docs/SUITES.md\n";
  const findingsFor = (body: string) =>
    checkDocs({
      root: fixtureRoot({ ...TARGET, ...REGISTER, "docs/SUITES.md": doc("Suites", body), "CLAUDE.md": INDEXED }),
      packageName: "@y-core/forge",
      exports: {},
      decisionsDir: "docs",
      kind: "libs",
    }).findings.map((finding) => [finding.file, finding.message]);

  it("passes one sorted block of single definitions at the foot", () => {
    expect(findingsFor("See [`OTHER.md`][ot-1] §1 and [`OTHER.md`][ot] itself.\n\n[ot]: ./OTHER.md\n[ot-1]: ./OTHER.md#1-one")).toEqual([]);
  });

  it("passes an inline link into another document", () => {
    expect(findingsFor("See [`OTHER.md`](./OTHER.md#1-one) §1.")).toEqual([]);
  });

  it("fails a second definition of one destination, an unsorted block and a block that is not at the foot", () => {
    expect(findingsFor("See [`OTHER.md`][ot] and [`OTHER.md`][b] §1.\n\n[ot]: ./OTHER.md\n[b]: ./OTHER.md\n\nTrailing prose.")).toEqual([
      ["docs/SUITES.md", "`[b]` defines `./OTHER.md` a second time — reuse `[ot]`"],
      ["docs/SUITES.md", "link definitions are not one block at the end of the file"],
      ["docs/SUITES.md", "link definitions are not sorted by id"],
    ]);
  });
});

describe("checkDocs() — chunk ids", () => {
  const corpus = (body: string) => ({
    ...REGISTER,
    "docs/SUITES.md": doc("Suites", body),
    "docs/HTMX.md": docWithSub("HTMX", "Body."),
    "CLAUDE.md": index("- [`SUITES.md`](docs/SUITES.md): the suites"),
    "warden/README.md": "# warden\n\n## Layout\n\nWhere each part lives.\n",
    "warden/canon/shared/CODE_RULES.md": docWithSub("Code Rules", "Body."),
    "warden/canon/libs/TESTING.md": doc("Testing", "Body."),
  });
  const runIds = (root: string) =>
    checkDocs({
      root,
      packageName: "@y-core/forge",
      exports: {},
      decisionsDir: "docs",
      kind: "libs",
      citableDirs: ["warden/canon/shared", "warden/canon/libs"],
    }).findings.map((finding) => `${finding.file}:${finding.line}: ${finding.message}`);

  it("passes a canon id and a project id that each name a section", () => {
    const root = fixtureRoot(corpus("Cite `canon:CODE_RULES.md#1a`, `canon:TESTING.md#1` and `project:docs/HTMX.md#1a`."));

    expect(runIds(root)).toEqual([]);
  });

  it("resolves a README's `~slug` section", () => {
    const root = fixtureRoot(corpus("Cite `project:warden/README.md#~layout`."));

    expect(runIds(root)).toEqual([]);
  });

  it("fails an id whose section has moved, naming the file and line", () => {
    const root = fixtureRoot(corpus("Cite `canon:CODE_RULES.md#1b`."));

    expect(runIds(root)).toEqual(["docs/SUITES.md:12: `canon:CODE_RULES.md#1b` does not resolve to a section in that document"]);
  });

  it("fails an id naming a document its corpus does not hold", () => {
    const root = fixtureRoot(corpus("Cite `project:docs/TESTING.md#1` and `canon:HTMX.md#1`."));

    expect(runIds(root)).toEqual([
      "docs/SUITES.md:12: `project:docs/TESTING.md#1` does not resolve to a section — no project document is `docs/TESTING.md`",
      "docs/SUITES.md:12: `canon:HTMX.md#1` does not resolve to a section — no canon document is `HTMX.md`",
    ]);
  });

  it("fails a malformed id", () => {
    const root = fixtureRoot(corpus("Cite `canon:#1` and `project:docs/HTMX.md#`."));

    expect(runIds(root)).toEqual([
      "docs/SUITES.md:12: `canon:#1` does not resolve to a section — it is not a `<corpus>:<path>#<section>` id",
      "docs/SUITES.md:12: `project:docs/HTMX.md#` does not resolve to a section — it is not a `<corpus>:<path>#<section>` id",
    ]);
  });

  it("leaves a dependency id, a source id and a placeholder alone", () => {
    const root = fixtureRoot(corpus("Cite `dependency:README.md#9`, `canon:CODE_RULES.md` and `canon:<path>#<section>`."));

    expect(runIds(root)).toEqual([]);
  });
});

describe("checkDocs() — the documentation-standard rules", () => {
  const standard = (root: string) =>
    checkEveryDoc({ root, packageName: "@y-core/forge", exports: {} })
      .findings.filter((finding) => finding.rule !== undefined)
      .map(({ level, rule, file }) => `${level} ${rule} ${file}`);

  const opened = (title: string, body: string) =>
    `---\ntitle: ${title}\ndescription: "One sentence describing what this document governs."\n---\n\n# ${title}\n\n` +
    `## 1. The one rule\n\n${body}\n`;

  it("passes a numbered document that opens, cites and heads its sections to the standard", () => {
    const root = fixtureRoot({
      ".decisions/TESTING.md": opened("Testing", "See [`TEST_RUNNERS.md`][tr-1] §1.\n\n[tr-1]: ./TEST_RUNNERS.md#1-the-one-rule"),
      ".decisions/TEST_RUNNERS.md": opened("Test runners", "Body."),
    });

    expect(standard(root)).toEqual([]);
  });

  it("fails on a title-case heading, a short title, a bare link, a stray link id and a section map", () => {
    const root = fixtureRoot({
      ".decisions/TESTING.md": doc(
        "Testing",
        "## 0. Quick Reference\n\n- §1 One\n\n### 1a. Runner Rules\n\nSee [here][runners-1].\n\n[runners-1]: ./TEST_RUNNERS.md#1-the-one-rule",
      ),
      ".decisions/TEST_RUNNERS.md": opened("Test runners", "Body."),
    });

    const result = checkEveryDoc({ root, packageName: "@y-core/forge", exports: {} });

    expect(result.ok).toBe(false);
    expect(standard(root)).toEqual([
      "fail agent-guide-sentence-case-headings .decisions/TESTING.md",
      "fail agent-guide-descriptive-link-text .decisions/TESTING.md",
      "fail agent-guide-link-id-initials .decisions/TESTING.md",
      "fail agent-guide-quick-reference .decisions/TESTING.md",
      "fail agent-guide-heading-length .decisions/TESTING.md",
      "fail agent-guide-heading-length .decisions/TESTING.md",
    ]);
  });

  it("holds a README beside a `mod.ts` to the namespace shape, and one without to the container shape", () => {
    const readme = "# http\n\nYou need a response.\n\n## Returning a response\n\nBody.\n\n## See also\n\nBody.\n";
    const root = fixtureRoot({ "src/http/README.md": readme, "src/http/mod.ts": "export {};\n", "src/notes/README.md": readme });

    expect(standard(root)).toEqual(["fail agent-guide-readme-shape src/http/README.md", "fail agent-guide-readme-shape src/http/README.md"]);
  });

  it("asks a numbered document for no opening blockquote, no `Reader:` line and no Quick Reference", () => {
    const bare = `---\ntitle: Floor\ndescription: "One sentence describing what this document governs."\n---\n\n# Floor\n\n## 1. The one rule\n\nBody.\n`;
    const root = fixtureRoot({ ".decisions/FLOOR.md": bare, "CLAUDE.md": index("- none") });

    expect(checkEveryDoc({ root, packageName: "@y-core/forge", exports: {} }).findings).toEqual([]);
  });

  it("asks no title length of a document that is not numbered", () => {
    const root = fixtureRoot({ "src/notes/README.md": "# Notes\n\nYou need notes.\n\n## Rules\n\nBody.\n\n## See also\n\nBody.\n" });

    expect(standard(root)).toEqual([]);
  });
});
