import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "../../../src/tooling/gate/checks/gate.fixture";
import type { SourceDoc } from "../types";
import { collectMarkers, findAllowMarkers, stripAllowMarker } from "./markers";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scan(markdown: string, doc: Partial<SourceDoc> = {}) {
  const path = doc.path ?? "docs/RULES.md";
  const root = gateFixtureRoot({ [path]: markdown }, "warden-markers-");
  roots.push(root);
  return collectMarkers(root, [{ corpus: "project", path, file: join(root, path), ...doc }]);
}

function opens(markdown: string): boolean[] {
  return scan(["## 1. Rules", "", markdown].join("\n")).sites.map((site) => site.opensBlock);
}

describe("collectMarkers() — where a marker sits", () => {
  it("gives a marker the numbered section it sits under, and its line and file", () => {
    const { sites } = scan(["## 1. Rules", "", "### 1a. Color", "", "<!-- rule:forge-color --> Because tokens theme."].join("\n"));

    expect(sites).toEqual([
      {
        id: "forge-color",
        corpus: "project",
        path: "docs/RULES.md",
        file: "docs/RULES.md",
        line: 5,
        section: "1a",
        opensBlock: true,
        block: "Because tokens theme.",
      },
    ]);
  });

  it("leaves the section undefined for a marker above the first numbered heading", () => {
    expect(scan(["# Rules", "", "<!-- rule:forge-color --> Prose."].join("\n")).sites[0]?.section).toBeUndefined();
  });

  it("carries a canon document's tree and canon-relative path", () => {
    const root = gateFixtureRoot({ "canon/libs/TESTING.md": "## 3. Tests\n\n<!-- rule:libs-testing-x --> Prose.\n" }, "warden-markers-");
    roots.push(root);
    const doc: SourceDoc = { corpus: "canon", tree: "libs", path: "TESTING.md", file: join(root, "canon/libs/TESTING.md") };

    expect(collectMarkers(root, [doc]).sites[0]).toMatchObject({
      corpus: "canon",
      tree: "libs",
      path: "TESTING.md",
      file: "canon/libs/TESTING.md",
    });
  });
});

describe("collectMarkers() — opensBlock", () => {
  it("is true for a marker opening a paragraph, and false for one after its first sentence", () => {
    expect(opens("<!-- rule:forge-a --> The rationale.")).toEqual([true]);
    expect(opens("**Never do a.** <!-- rule:forge-a --> The rationale.")).toEqual([false]);
  });

  it("is false for a marker on a paragraph's second line", () => {
    expect(opens(["The first line.", "<!-- rule:forge-a --> The second."].join("\n"))).toEqual([false]);
  });

  it("is true for a marker opening a list item, and false for one after its text", () => {
    expect(opens("- <!-- rule:forge-a --> The rationale.")).toEqual([true]);
    expect(opens("1. Never do a. <!-- rule:forge-a -->")).toEqual([false]);
  });

  it("is true for a marker opening a table cell, and false for one after the cell's text", () => {
    expect(opens("| Color | <!-- rule:forge-a --> Tokens only |")).toEqual([true]);
    expect(opens("| Color | Tokens only. <!-- rule:forge-a --> |")).toEqual([false]);
  });

  it("counts inline code as text, so a marker after a code span does not open its block", () => {
    expect(opens("| Wrong | `Toast` <!-- rule:forge-a --> |")).toEqual([false]);
    expect(opens("`Toast` is wrong. <!-- rule:forge-a -->")).toEqual([false]);
    expect(opens("- `Toast` <!-- rule:forge-a -->")).toEqual([false]);
  });

  it("lets two markers open one block together", () => {
    expect(opens("<!-- rule:forge-a --> <!-- rule:forge-b --> The rationale.")).toEqual([true, true]);
  });
});

function blocks(markdown: string): string[] {
  return scan(["## 1. Rules", "", markdown].join("\n")).sites.map((site) => site.block);
}

describe("collectMarkers() — block", () => {
  it("runs a paragraph's block to its blank line, joining its lines", () => {
    expect(blocks(["<!-- rule:forge-a --> The first line,", "and the second.", "", "Another paragraph."].join("\n"))).toEqual([
      "The first line, and the second.",
    ]);
  });

  it("ends a list item's block at the next item, and a table cell's at its pipe", () => {
    expect(blocks(["- <!-- rule:forge-a --> The first item", "  continued.", "- The second item."].join("\n"))).toEqual([
      "The first item continued.",
    ]);
    expect(blocks("| Color | <!-- rule:forge-a --> Tokens only | Next cell |")).toEqual(["Tokens only"]);
  });

  it("drops code-span backticks, keeping the code", () => {
    expect(blocks("<!-- rule:forge-a --> Use `bg-card` here.")).toEqual(["Use bg-card here."]);
  });

  it("gives two markers opening one block together the same block", () => {
    expect(blocks("<!-- rule:forge-a --> <!-- rule:forge-b --> The rationale.")).toEqual(["The rationale.", "The rationale."]);
  });
});

describe("collectMarkers() — code", () => {
  it("skips a marker in a fence, in an indented block and in inline code", () => {
    const markdown = [
      "## 1. Rules",
      "",
      "```md",
      "<!-- rule:forge-fenced -->",
      "```",
      "",
      "    <!-- rule:forge-indented -->",
      "",
      "Write `<!-- rule:forge-inline -->` to mark one.",
      "",
      "<!-- rule:forge-real --> Prose.",
    ].join("\n");

    expect(scan(markdown).sites.map((site) => site.id)).toEqual(["forge-real"]);
  });

  it("reports a marker split across lines, and never as a site", () => {
    const { sites, split } = scan(["## 1. Rules", "", "Prose. <!--", "rule:forge-split --> More."].join("\n"));

    expect(sites).toEqual([]);
    expect(split).toEqual([{ id: "forge-split", file: "docs/RULES.md", line: 3 }]);
  });
});

describe("findAllowMarkers()", () => {
  const ALLOW = "warden-allow";

  it("reads the rule id and the reason after an em dash, `--` or `-`, and whether the marker has its line to itself", () => {
    const lines = [
      `x; // ${ALLOW} forge-a — one reason`,
      `  // ${ALLOW} forge-b -- two`,
      `<!-- ${ALLOW} forge-c - three -->`,
      `{/* ${ALLOW} forge-d — four */}`,
    ];

    expect(findAllowMarkers(lines)).toEqual([
      { rule: "forge-a", line: 1, reason: "one reason", standalone: false },
      { rule: "forge-b", line: 2, reason: "two", standalone: true },
      { rule: "forge-c", line: 3, reason: "three", standalone: true },
      { rule: "forge-d", line: 4, reason: "four", standalone: true },
    ]);
  });

  it("gives a marker without a separated reason an empty one, and skips one not opening its comment or not naming an id", () => {
    const lines = [
      `// ${ALLOW} forge-a`,
      `// ${ALLOW} forge-b —`,
      `// ${ALLOW} forge-c because`,
      `// see ${ALLOW} forge-d — x`,
      `// ${ALLOW} <rule-id> — x`,
    ];

    expect(findAllowMarkers(lines).map(({ rule, reason }) => [rule, reason])).toEqual([
      ["forge-a", ""],
      ["forge-b", ""],
      ["forge-c", ""],
    ]);
  });

  it("reads a closed marker's reason up to its close, and a marker followed by code as not alone on its line", () => {
    const lines = [`/* ${ALLOW} forge-a — held */ const x = 1;`, `<!-- ${ALLOW} forge-b — kept --> trailing prose`];

    expect(findAllowMarkers(lines)).toEqual([
      { rule: "forge-a", line: 1, reason: "held", standalone: false },
      { rule: "forge-b", line: 2, reason: "kept", standalone: false },
    ]);
  });
});

describe("stripAllowMarker()", () => {
  const ALLOW = "warden-allow";

  it("drops only the marker's own comment, keeping the code before a line comment and on both sides of a closed one", () => {
    expect([
      stripAllowMarker(`x(); // ${ALLOW} forge-a — why`),
      stripAllowMarker(`a(); /* ${ALLOW} forge-a — why */ b();`),
      stripAllowMarker(`<p>a</p><!-- ${ALLOW} forge-a — why --><p>b</p>`),
      stripAllowMarker(`{/* ${ALLOW} forge-a — why */}`),
      stripAllowMarker("no marker here"),
    ]).toEqual(["x(); ", "a();  b();", "<p>a</p><p>b</p>", "{}", "no marker here"]);
  });
});
