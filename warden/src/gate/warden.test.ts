import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkWarden } from "./warden";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const DOC =
  '---\ntitle: Rules\ndescription: "Six rules."\n---\n\n## 0. Quick Reference\n\n- §1 One: the comment budget\n\n## 1. One\n\nThe comment budget is a ceiling.\n';

const CATALOGUE = `# Catalogue

Every document of the fleet canon, with the sentence its own frontmatter uses to describe it. A document
listed under Applications is in \`warden/canon/apps/\`, under Libraries in \`warden/canon/libs/\`, and under
Shared in \`warden/canon/shared/\`.

Generated — run \`warden catalogue --write\` after adding, removing or re-describing a document.


## Applications

- \`WORKERS_PLATFORM.md\` — Rules: Six rules.

## Shared — every repository, whatever its kind

- \`AGENT_GUIDE.md\` — Rules: Six rules.
- \`CODE_RULES.md\` — Rules: Six rules.
`;

function repo(prefix: string, options: { catalogue?: string; docA?: string } = {}): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [path, source] of [
    ["docs/A.md", options.docA ?? DOC],
    ["warden/canon/shared/CODE_RULES.md", DOC],
    ["warden/canon/shared/AGENT_GUIDE.md", DOC],
    ["warden/canon/apps/WORKERS_PLATFORM.md", DOC],
    ...(options.catalogue === undefined ? [] : [["warden/CATALOGUE.md", options.catalogue] as const]),
  ] as const) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source, "utf-8");
  }
  return root;
}

const run = (root: string) => checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon"), catalogue: "warden/CATALOGUE.md" });

describe("checkWarden()", () => {
  it("passes a corpus whose catalogue is in step", () => {
    const result = run(repo("warden-gate-ok-", { catalogue: CATALOGUE }));

    expect(result.ok).toBe(true);
    expect(result.summary).toContain("3 documents");
  });

  it("holds the catalogue to every tree on disk, including the one this repository does not index", () => {
    const withoutApps = CATALOGUE.replace("## Applications\n\n- `WORKERS_PLATFORM.md` — Rules: Six rules.\n\n", "");

    expect(run(repo("warden-gate-apps-", { catalogue: withoutApps })).ok).toBe(false);
  });

  it("counts the documents per corpus, so a corpus root that discovered nothing shows as a zero", () => {
    expect(run(repo("warden-gate-counts-", { catalogue: CATALOGUE })).summary).toContain("3 documents (2 canon, 1 project)");
  });

  it("indexes the installed library without holding it to this repository's own checks", () => {
    const library = repo("warden-gate-library-");
    writeFileSync(
      join(library, "docs/CONSUMER.md"),
      '---\ntitle: Consumer\ndescription: "One."\naudience: consumer\n---\n\n## 1. Ungl\u00f6ssed\n\nSee `ABSENT.md` \u00a71.\n',
      "utf-8",
    );
    writeFileSync(join(library, "package.json"), '{ "name": "@y-core/forge" }', "utf-8");

    const root = repo("warden-gate-scoped-", { catalogue: CATALOGUE });
    const result = checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon"), dependencyRoot: library });

    expect(result.summary).toContain("4 documents (2 canon, 1 project, 1 dependency)");
    expect(result.findings.filter((finding) => finding.level !== "warn")).toEqual([]);
    expect(result.findings.map((finding) => finding.file)).not.toContain("forge/CONSUMER.md");
  });

  it("holds no finding against a namespace README of the installed library", () => {
    const library = repo("warden-gate-readme-library-");
    writeFileSync(join(library, "package.json"), '{ "name": "@y-core/forge" }', "utf-8");
    mkdirSync(join(library, "src/ui"), { recursive: true });
    writeFileSync(
      join(library, "src/ui/README.md"),
      '---\ntitle: UI\ndescription: "One."\naudience: consumer\n---\n\n# UI\n\n## Button\n\nThe variants.\n\n### Exports\n\n| `Button` | a button |\n',
      "utf-8",
    );

    const root = repo("warden-gate-readme-", { catalogue: CATALOGUE });
    const result = checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon"), dependencyRoot: library });

    expect(result.summary).toContain("4 documents (2 canon, 1 project, 1 dependency)");
    expect(result.findings.map((finding) => finding.message).join("\n")).not.toContain("README.md");
    expect(result.findings.filter((finding) => finding.level !== "warn")).toEqual([]);
  });

  it("reports on a document with two `## 1.` headings instead of dying inside the build", () => {
    const duplicated =
      '---\ntitle: Rules\ndescription: "Six rules."\n---\n\n## 0. Quick Reference\n\n- §1 One: the comment budget\n\n## 1. One\n\nBody.\n\n## 1. One Again\n\nBody.\n';
    const result = run(repo("warden-gate-duplicate-", { catalogue: CATALOGUE, docA: duplicated }));

    expect(result.summary).toContain("3 documents");
    expect(result.findings.map((finding) => finding.message).join("\n")).not.toContain("the index could not be built");
  });

  it("names the id and the file when a kind's canon document claims the section ids of a shared one", () => {
    const root = repo("warden-gate-collision-", { catalogue: CATALOGUE });
    mkdirSync(join(root, "warden/canon/libs"), { recursive: true });
    writeFileSync(join(root, "warden/canon/libs/CODE_RULES.md"), DOC, "utf-8");
    const result = run(root);

    expect([result.ok, result.findings]).toEqual([
      false,
      [
        {
          level: "fail",
          message: "two sections claim the id `canon:CODE_RULES.md#0` — give one of them its own number",
          file: "warden/canon/libs/CODE_RULES.md",
        },
      ],
    ]);
  });

  it("fails on catalogue drift, naming the command that fixes it", () => {
    const result = run(repo("warden-gate-drift-", { catalogue: `${CATALOGUE}\n- \`GHOST.md\` — Ghost: nothing.\n` }));

    expect(result.findings.map((finding) => finding.message)).toContain("is out of step with the corpus — run `warden catalogue --write`");
  });

  it.each([
    ["two list items merged onto one line", (catalogue: string) => catalogue.replace(".\n- `CODE_RULES.md`", ". - `CODE_RULES.md`")],
    ["two words run together", (catalogue: string) => catalogue.replace("Six rules.\n- `CODE", "Sixrules.\n- `CODE")],
    ["a trailing blank line", (catalogue: string) => `${catalogue}\n`],
  ])("fails a catalogue that differs from the rendered one only by %s", (_, edit) => {
    const edited = edit(CATALOGUE);

    expect(edited).not.toBe(CATALOGUE);
    expect(run(repo("warden-gate-whitespace-", { catalogue: edited })).findings).toEqual([
      { level: "fail", message: "is out of step with the corpus — run `warden catalogue --write`", file: "warden/CATALOGUE.md" },
    ]);
  });

  it("fails when a configured catalogue does not exist at all", () => {
    expect(run(repo("warden-gate-absent-")).findings.map((finding) => finding.message)).toContain(
      "does not exist — run `warden catalogue --write`",
    );
  });

  it("skips the catalogue assertion entirely when no catalogue is configured", () => {
    const root = repo("warden-gate-uncatalogued-");
    const result = checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon") });

    expect(result.ok).toBe(true);
    expect(result.findings.map((finding) => finding.message).join("\n")).not.toContain("warden catalogue --write");
  });

  it("asks a section for no Quick Reference line", () => {
    const unmapped = '---\ntitle: Rules\ndescription: "Six rules."\n---\n\n## 1. One\n\nBody.\n\n## 2. Two\n\nBody.\n';

    expect(run(repo("warden-gate-gloss-", { catalogue: CATALOGUE, docA: unmapped })).findings).toEqual([]);
  });

  it("fails a document of prose with no section, which no citation can name", () => {
    const sectionless = '---\ntitle: Notes\ndescription: "Loose notes."\n---\n\nJust prose.\n';

    expect(run(repo("warden-gate-sectionless-", { catalogue: CATALOGUE, docA: sectionless })).findings).toEqual([
      { level: "fail", message: "produced no chunk — the document has no section to cite", file: "docs/A.md" },
    ]);
  });

  it("names a canon document with no section by its repository path", () => {
    const root = repo("warden-gate-sectionless-canon-");
    writeFileSync(join(root, "warden/canon/shared/AGENT_GUIDE.md"), '---\ntitle: Guide\ndescription: "One."\n---\n\nJust prose.\n', "utf-8");
    const { findings } = checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon") });

    expect(findings.map((finding) => finding.file)).toEqual(["warden/canon/shared/AGENT_GUIDE.md"]);
  });

  it("says it measured nothing rather than passing when discovery finds no document", () => {
    const empty = mkdtempSync(join(tmpdir(), "warden-gate-empty-"));
    roots.push(empty);

    expect(run(empty).findings.map((finding) => finding.message)).toContain(
      "discovery found no document to index — the corpus roots are wrong — refusing to report a green warden gate that read nothing",
    );
  });

  it("leaves no index file behind in the repository", () => {
    const root = repo("warden-gate-isolated-", { catalogue: CATALOGUE });

    checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon") });

    expect(existsSync(join(root, ".forge"))).toBe(false);
  });
});

describe("checkWarden() — the filename rule", () => {
  function colliding(prefix: string, options: { canonHome?: boolean } = {}): ReturnType<typeof checkWarden> {
    const root = repo(prefix);
    mkdirSync(join(root, "warden/canon/libs"), { recursive: true });
    writeFileSync(join(root, "warden/canon/libs/A.md"), DOC, "utf-8");
    return checkWarden({
      root,
      kind: "libs",
      canonRoot: join(root, "warden/canon"),
      ...(options.canonHome === undefined ? {} : { canonHome: options.canonHome }),
    });
  }

  it("fails the repository's own document, and names the canon one it collides with", () => {
    const findings = colliding("warden-gate-collide-").findings;
    const collision = findings.find((finding) => finding.message.includes("is already the name of"));

    expect(collision?.file).toBe("docs/A.md");
    expect(collision?.message).toBe(
      "`A.md` is already the name of canon/libs/A.md — rename this document, or delete it where it restates that one",
    );
  });

  it("never fails the canon document for a collision with a repository's own", () => {
    const files = colliding("warden-gate-collide-side-").findings.map((finding) => finding.file);

    expect(files).not.toContain("warden/canon/libs/A.md");
  });

  it("passes a corpus whose names are all distinct", () => {
    expect(run(repo("warden-gate-distinct-", { catalogue: CATALOGUE })).ok).toBe(true);
  });

  it("exempts a libs/apps canon pair even in the canon's home, where both trees are read", () => {
    const root = repo("warden-gate-crosskind-");
    mkdirSync(join(root, "warden/canon/libs"), { recursive: true });
    writeFileSync(join(root, "warden/canon/libs/WORKERS_PLATFORM.md"), DOC, "utf-8");
    const result = checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon"), canonHome: true });

    expect(result.findings.filter((finding) => finding.message.includes("is already the name of"))).toEqual([]);
  });

  it("reaches the canon tree this repository is not subject to, but only in the canon's home", () => {
    const root = repo("warden-gate-apps-index-");
    writeFileSync(join(root, "docs/WORKERS_PLATFORM.md"), DOC, "utf-8");
    const config = { root, kind: "libs" as const, canonRoot: join(root, "warden/canon") };
    const named = (result: ReturnType<typeof checkWarden>) => result.findings.filter((f) => f.message.includes("is already the name of")).length;

    expect(named(checkWarden(config))).toBe(0);
    expect(named(checkWarden({ ...config, canonHome: true }))).toBe(1);
  });

  it("ignores a README, which is addressed by path rather than by name", () => {
    const root = repo("warden-gate-readme-");
    mkdirSync(join(root, "src/one"), { recursive: true });
    mkdirSync(join(root, "src/two"), { recursive: true });
    writeFileSync(join(root, "src/one/README.md"), DOC, "utf-8");
    writeFileSync(join(root, "src/two/README.md"), DOC, "utf-8");
    const result = checkWarden({ root, kind: "libs", canonRoot: join(root, "warden/canon") });

    expect(result.findings.filter((finding) => finding.message.includes("is already the name of"))).toEqual([]);
  });
});

describe("checkWarden() — citations into a tree this repository does not index", () => {
  const citing = (body: string) =>
    `---\ntitle: Rules\ndescription: "Six rules."\n---\n\n## 0. Quick Reference\n\n- §1 One: the comment budget\n\n## 1. One\n\n${body}\n`;
  const unresolved = (root: string) => run(root).findings.filter((finding) => finding.message.includes("resolved to no indexed document"));

  it("stays silent on a citation that carries the tree it means, which resolves on disk", () => {
    const docA = citing("The platform rule — [`WORKERS_PLATFORM.md`][wp] §1 — owns it.\n\n[wp]: ../warden/canon/apps/WORKERS_PLATFORM.md#1-one");

    expect(unresolved(repo("warden-gate-crosstree-", { docA }))).toEqual([]);
  });

  it("reports an ambiguous citation once, at the citing document's repository path", () => {
    const root = repo("warden-gate-ambiguous-", { catalogue: CATALOGUE, docA: citing("See `x/README.md` §1.") });
    for (const path of ["src/a/x/README.md", "src/b/x/README.md"]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), DOC, "utf-8");
    }

    expect(run(root).findings.map(({ file, message }) => ({ file, message }))).toEqual([
      {
        file: "docs/A.md",
        message: "`x/README.md §1` is ambiguous — project:src/a/x/README.md and project:src/b/x/README.md both match; cite the path",
      },
    ]);
  });

  it("still warns on a bare name that exists in no tree at all", () => {
    expect(unresolved(repo("warden-gate-typo-", { docA: citing("The platform rule — `NOWHERE.md` §1 — owns it.") }))).toHaveLength(1);
  });
});
