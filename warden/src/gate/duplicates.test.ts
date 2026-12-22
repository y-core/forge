import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkDuplicates, findDuplicatePairs } from "./duplicates";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function doc(body: string): string {
  return `---\ntitle: Rules\ndescription: "One."\n---\n\n## 1. One\n\n${body}\n`;
}

function repo(prefix: string, files: readonly (readonly [string, string])[]): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [path, source] of files) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source, "utf-8");
  }
  return root;
}

const overlaps = (result: ReturnType<typeof checkDuplicates>) => result.findings.filter((finding) => finding.level === "warn");

const config = (root: string) => ({ root, kind: "libs" as const, canonRoot: join(root, "warden/canon") });

const RULE = [
  "A comment earns its line or it is deleted.",
  "One line of TSDoc per export, the `@public` and `@internal` tags, and the rare inline why.",
  "Anything else is a second home for a fact that already has one, and it decays where it sits.",
].join(" ");

const FILLER = [
  "A migration runs once and is never edited afterwards, because its hash is the ledger's record of what the database already did.",
  "Roll a mistake forward under a new number instead, and keep the restore path honest.",
].join(" ");

describe("checkDuplicates()", () => {
  it("warns on a section copied between the canon and this repository's own documents, and fails the run it repeats", () => {
    const result = checkDuplicates(
      config(
        repo("warden-dup-identical-", [
          ["warden/canon/shared/CODE_RULES.md", doc(RULE)],
          ["docs/CODE_RULES.md", doc(RULE)],
        ]),
      ),
    );

    expect(result.ok).toBe(false);
    expect(result.findings.map((finding) => `${finding.level} ${finding.file}:${finding.line}`)).toEqual([
      "fail docs/CODE_RULES.md:8",
      "warn docs/CODE_RULES.md:undefined",
    ]);
    expect(overlaps(result).map((finding) => finding.message)).toEqual([
      "`canon:CODE_RULES.md#1` and `project:docs/CODE_RULES.md#1` overlap 1.000 — one of them should narrow the other, not restate it",
    ]);
  });

  it("leaves a specialization that restates in its own words alone", () => {
    const result = checkDuplicates(
      config(
        repo("warden-dup-specialization-", [
          ["warden/canon/shared/CODE_RULES.md", doc(RULE)],
          [
            "docs/CODE_RULES.md",
            doc(
              "Forge writes one TSDoc line above each exported symbol and nothing below it. Run `bun run verify --only lint` and the budget is checked for you, so a reviewer never argues about prose.",
            ),
          ],
        ]),
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.summary).toContain("0 pairs at or above 0.28");
  });

  it("refuses to report a green gate on a corpus it never read", () => {
    const result = checkDuplicates(config(repo("warden-dup-empty-", [])));

    expect(result.ok).toBe(false);
    expect(result.findings[0]?.message).toBe(
      "discovery found no document to compare — the corpus roots are wrong — refusing to report a green warden:duplicates gate that read nothing",
    );
  });

  it("counts a section shorter than one shingle out rather than treating it as empty overlap", () => {
    const result = checkDuplicates(
      config(
        repo("warden-dup-short-", [
          ["warden/canon/shared/CODE_RULES.md", doc("Delete it.")],
          ["docs/CODE_RULES.md", doc("Delete it.")],
        ]),
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.summary).toBe("0 comparable sections, 0 pairs at or above 0.28, highest 0.000, 0 shared runs.");
  });

  it("counts a banner too short for a ratio to mean anything out of the comparison entirely", () => {
    const banner = "**Browser-only, side-effect import.** esbuild entry points only.";
    const result = checkDuplicates(
      config(
        repo("warden-dup-floor-", [
          ["src/ui/README.md", doc(`${banner}\n\n### One\n\n${RULE}`)],
          ["src/chrome/README.md", doc(`${banner}\n\n### One\n\n${FILLER}`)],
        ]),
      ),
    );

    expect(overlaps(result)).toEqual([]);
    expect(result.summary).toContain("0 pairs at or above 0.28");
  });

  it("leaves two `See also` lists citing one governing document alone", () => {
    const seeAlso = (extra: string) =>
      [
        "## See also",
        "",
        "- [`docs/SOURCE_OF_TRUTH.md`][sot] §2f — why this README, and not a `docs/` document, owns the rulings above",
        `- ${extra}`,
        "",
        "[sot]: ../../docs/SOURCE_OF_TRUTH.md#2f-the-prose-rows",
      ].join("\n");
    const result = checkDuplicates(
      config(
        repo("warden-dup-see-also-", [
          ["src/session/README.md", `${doc(RULE)}\n${seeAlso("[`src/form/README.md`][form] — binding a token to the session id")}`],
          ["src/term/README.md", `${doc(FILLER)}\n${seeAlso("[`src/cli/README.md`][cli] — the command layer")}`],
        ]),
      ),
    );

    expect(result.findings).toEqual([]);
  });

  it("excludes an organizing stub, whose prose belongs to its children", () => {
    const parent = `---\ntitle: Rules\ndescription: "One."\n---\n\n## 1. One\n\n### 1a. Child\n\n${RULE}\n`;
    const result = checkDuplicates(config(repo("warden-dup-stub-", [["warden/canon/shared/CODE_RULES.md", parent]])));

    expect(result.summary).toBe("1 comparable sections, 0 pairs at or above 0.28, highest 0.000, 0 shared runs.");
  });

  it("reports the canon-against-docs pair first, whatever order the corpus produced it in, at the repository's own file", () => {
    const other = RULE.replace("deleted", "removed");
    const result = checkDuplicates(
      config(
        repo("warden-dup-order-", [
          ["warden/canon/shared/CODE_RULES.md", doc(RULE)],
          ["docs/CODE_RULES.md", doc(other)],
          ["README.md", doc(RULE)],
        ]),
      ),
    );

    expect(overlaps(result)[0]?.message).toContain("`canon:CODE_RULES.md#1` and `project:docs/CODE_RULES.md#1`");
    expect(overlaps(result)[0]?.file).toBe("docs/CODE_RULES.md");
  });
});

describe("checkDuplicates() — shared runs", () => {
  const runs = (root: string, extra: object = {}) =>
    checkDuplicates({ ...config(root), ...extra })
      .findings.filter((finding) => finding.level === "fail")
      .map((finding) => `${finding.file}:${finding.line} ${finding.message.split(" (")[0]}`);
  const changelog = (bullet: string) => `# Changelog\n\n## [Unreleased]\n\n- ${bullet}\n\n## [0.1.0] — 2026-01-01\n\n- First.\n`;

  it("files a run against the restating side: the changelog's `[Unreleased]` over a README, a README over a doc, a doc over the canon", () => {
    const root = repo("warden-runs-rank-", [
      ["warden/canon/shared/CODE_RULES.md", doc(RULE)],
      ["docs/A.md", doc(FILLER)],
      ["src/a/README.md", doc(FILLER)],
      ["CHANGELOG.md", changelog(RULE)],
    ]);

    expect(runs(root)).toEqual([
      "CHANGELOG.md:5 repeats 44 words of `warden/canon/shared/CODE_RULES.md`:8",
      "src/a/README.md:8 repeats 38 words of `docs/A.md`:8",
    ]);
  });

  it("reads no released section of the changelog", () => {
    const root = repo("warden-runs-released-", [
      ["docs/A.md", doc(RULE)],
      ["CHANGELOG.md", `${changelog("Nothing new.")}- ${RULE}\n`],
    ]);

    expect(runs(root)).toEqual([]);
  });

  it("compares canon with canon only in the canon's home, and never the `libs` tree with the `apps` tree", () => {
    const root = repo("warden-runs-canon-", [
      ["warden/canon/shared/A.md", doc(RULE)],
      ["warden/canon/libs/B.md", doc(RULE)],
      ["warden/canon/apps/C.md", doc(FILLER)],
      ["warden/canon/libs/D.md", doc(FILLER)],
    ]);

    expect(runs(root)).toEqual([]);
    expect(runs(root, { canonHome: true })).toEqual(["warden/canon/libs/B.md:8 repeats 44 words of `warden/canon/shared/A.md`:8"]);
  });
});

describe("findDuplicatePairs()", () => {
  it("carries the category the check sorts by, which a summary line cannot say", () => {
    const other = RULE.replace("deleted", "removed");
    const pairs = findDuplicatePairs(
      config(
        repo("warden-dup-pairs-", [
          ["warden/canon/shared/CODE_RULES.md", doc(RULE)],
          ["docs/CODE_RULES.md", doc(other)],
          ["README.md", doc(RULE)],
        ]),
      ),
    );

    expect(pairs.map((pair) => [pair.category, pair.a, pair.b])).toEqual([
      ["docs-against-canon", "canon:CODE_RULES.md#1", "project:docs/CODE_RULES.md#1"],
      ["readme-against-document", "canon:CODE_RULES.md#1", "project:README.md#1"],
      ["readme-against-document", "project:README.md#1", "project:docs/CODE_RULES.md#1"],
    ]);
  });

  it("sorts a pair against the installed library's README behind a README of this repository", () => {
    const other = RULE.replace("deleted", "removed");
    const library = repo("warden-dup-library-", [
      ["package.json", '{"name": "@y-core/forge"}'],
      ["docs/CODE_RULES.md", `${doc(other).replace("description:", "audience: consumer\ndescription:")}`],
      ["src/ui/README.md", `${doc(RULE).replace("description:", "audience: consumer\ndescription:")}`],
    ]);
    const root = repo("warden-dup-consumer-", [
      ["warden/canon/shared/CODE_RULES.md", doc(other)],
      ["docs/CODE_RULES.md", doc(RULE)],
      ["README.md", doc(RULE)],
    ]);
    const pairs = findDuplicatePairs({ ...config(root), dependencyRoot: library });

    const involving = (id: string) => pairs.filter((pair) => pair.a.includes(id) || pair.b.includes(id));

    const againstLibrary = involving("dependency:forge/src/ui/README.md");

    expect(againstLibrary.length).toBeGreaterThan(0);
    expect(againstLibrary.map((pair) => pair.category)).toEqual(againstLibrary.map(() => "against-dependency"));
    expect(involving("project:README.md").map((pair) => pair.category)).toContain("readme-against-document");
    expect(pairs.at(-1)?.category).toBe("against-dependency");
  });

  it("reports nothing where the check reports nothing", () => {
    expect(findDuplicatePairs(config(repo("warden-dup-pairs-none-", [["warden/canon/shared/CODE_RULES.md", doc(RULE)]])))).toEqual([]);
  });
});
