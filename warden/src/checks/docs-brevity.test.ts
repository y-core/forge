import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stripFences } from "./docs";
import {
  countSubpathsByReadme,
  countWrappedLines,
  readWrapWidth,
  validateDocSize,
  validateProseLength,
  validateReadmeStatesNoRule,
} from "./docs-brevity";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function formatterRoot(config?: string): string {
  const root = mkdtempSync(join(tmpdir(), "forge-docs-brevity-"));
  roots.push(root);
  if (config !== undefined) writeFileSync(join(root, ".oxfmtrc.json"), config, "utf-8");
  return root;
}

const words = (count: number): string => `${Array.from({ length: count - 1 }, (_, i) => `W${i}`).join(" ")} end.`;
const prose = (source: string) =>
  validateProseLength("docs/A.md", stripFences(source)).map(({ level, line, message }) => `${level} ${line} ${message}`);

describe("countWrappedLines()", () => {
  it("counts each line once up to the column, and once more for each column it runs past", () => {
    expect(countWrappedLines("one\ntwo\n")).toBe(2);
    expect(countWrappedLines(`${"x".repeat(148)}\n${"x".repeat(149)}\n`)).toBe(3);
  });

  it("counts a blank line and a table row like any other", () => {
    expect(countWrappedLines(`a\n\n| ${"cell ".repeat(60)}|\n`)).toBe(5);
  });
});

describe("readWrapWidth()", () => {
  it("reads the column from the formatter's `printWidth`", () => {
    expect(readWrapWidth(formatterRoot('{ "printWidth": 120 }'))).toBe(120);
  });

  it("falls back to 148 where the formatter config or its `printWidth` is absent", () => {
    expect(readWrapWidth(formatterRoot())).toBe(148);
    expect(readWrapWidth(formatterRoot('{ "semi": true }'))).toBe(148);
  });

  it("names the file to fix when the formatter config is not JSON", () => {
    expect(() => readWrapWidth(formatterRoot("{ printWidth: "))).toThrow(/\.oxfmtrc\.json is not valid JSON.*fix the file/);
  });
});

describe("validateDocSize()", () => {
  const band = { warn: 2, fail: 3 };
  const fix = "cut what a test, a type or the register already says, or split the document";

  it("passes a document within its band", () => {
    expect(validateDocSize("docs/A.md", "a\nb\n", band)).toEqual([]);
  });

  it("warns past the target and fails past the limit, naming the fix", () => {
    expect(validateDocSize("docs/A.md", "a\nb\nc\n", band).map(({ level, message }) => [level, message])).toEqual([
      ["warn", `3 wrapped lines exceeds the 2-line target — ${fix}`],
    ]);
    expect(validateDocSize("docs/A.md", "a\nb\nc\nd\n", band).map(({ level, message }) => [level, message])).toEqual([
      ["fail", `4 wrapped lines exceeds the 3-line limit — ${fix}`],
    ]);
  });

  it("multiplies the band by the scale it is given", () => {
    expect(validateDocSize("src/a/README.md", "a\nb\nc\nd\ne\n", band, { scale: 2 }).map(({ level }) => level)).toEqual(["warn"]);
  });

  it("wraps at the width it is given", () => {
    const line = `${"x".repeat(130)}\n`;
    expect(validateDocSize("docs/A.md", line + line, band)).toEqual([]);
    expect(validateDocSize("docs/A.md", line + line, band, { width: 120 }).map(({ level }) => level)).toEqual(["fail"]);
  });
});

describe("countSubpathsByReadme()", () => {
  const readmes = new Set(["README.md", "src/auth/README.md", "src/auth/web/README.md"]);

  it("counts each subpath toward the README nearest above its target", () => {
    const exports = {
      "./auth": { import: "./src/auth/mod.ts", types: "./src/auth/mod.ts" },
      "./auth/client": "./src/auth/client/mod.ts",
      "./auth/web": "./src/auth/web/mod.ts",
      "./http": "./src/http/mod.ts",
    };

    expect(countSubpathsByReadme(exports, readmes)).toEqual(
      new Map([
        ["src/auth/README.md", 2],
        ["src/auth/web/README.md", 1],
        ["README.md", 1],
      ]),
    );
  });

  it("counts no wildcard subpath", () => {
    expect(countSubpathsByReadme({ "./auth/*": "./src/auth/*.ts" }, readmes)).toEqual(new Map());
  });
});

describe("validateProseLength() — sentences", () => {
  it("passes a sentence of thirty-five words", () => {
    expect(prose(words(35))).toEqual([]);
  });

  it("warns past thirty-five words and fails past forty, at the line the sentence starts on", () => {
    expect(prose(`Short one.\n\n${words(36)}\n\nFirst. ${words(41)}`)).toEqual([
      "warn 3 sentence runs 36 words (warn above 35) — split it or cut a clause",
      "fail 5 sentence runs 41 words (fail above 40) — split it in two or cut a clause",
    ]);
  });

  it("starts the line count where a sentence wraps onto its next line", () => {
    expect(prose(`Short.\n${words(41)}`)).toEqual(["fail 2 sentence runs 41 words (fail above 40) — split it in two or cut a clause"]);
  });

  it("counts a code span as one word and a link as its text", () => {
    const span = "`a b c d e f g h i j`";
    expect(prose(`${words(36).replace(" end.", "")} ${span}.`)).toEqual([
      "warn 1 sentence runs 36 words (warn above 35) — split it or cut a clause",
    ]);
    expect(prose(`[one two](./A.md) ${words(34)}`)).toEqual(["warn 1 sentence runs 36 words (warn above 35) — split it or cut a clause"]);
  });

  it("splits no sentence at an abbreviation", () => {
    expect(prose(`${words(21).replace(" end.", "")} e.g. ${words(20)}`)).toEqual([
      "fail 1 sentence runs 41 words (fail above 40) — split it in two or cut a clause",
    ]);
  });

  it("reads each list item as its own sentence run", () => {
    expect(prose(`- ${words(25)}\n- ${words(25)}`)).toEqual([]);
  });

  it("counts nothing in frontmatter, a fence, an indented block or an HTML comment", () => {
    const long = words(45);
    const source = [
      "---",
      `description: ${long}`,
      "---",
      "",
      "```ts",
      `// ${long}`,
      "```",
      "",
      `    ${long}`,
      "",
      `<!-- ${long} -->`,
      "",
      "<!--",
      long,
      "-->",
    ].join("\n");

    expect(prose(source)).toEqual([]);
  });

  it("counts nothing in a heading or a link definition", () => {
    expect(prose(`## ${words(45)}\n\n[id]: ./A.md "${words(45)}"`)).toEqual([]);
  });
});

describe("validateProseLength() — paragraphs and table cells", () => {
  it("fails a paragraph of seven sentences and passes one of six", () => {
    const six = Array.from({ length: 6 }, (_, i) => `Sentence ${i}.`).join(" ");
    expect(prose(six)).toEqual([]);
    expect(prose(`${six}\nSentence 6.`)).toEqual([
      "fail 1 paragraph holds 7 sentences (max 6) — split it, or cut what a test, a type or a README already says",
    ]);
  });

  it("reads a blockquote as prose", () => {
    expect(prose(`> ${words(41)}`)).toEqual(["fail 1 sentence runs 41 words (fail above 40) — split it in two or cut a clause"]);
  });

  it("fails a table cell past forty words, and judges no table row as a sentence", () => {
    const table = `| Head | Other |\n| --- | --- |\n| ${words(41)} | ${words(40)} |`;
    expect(prose(table)).toEqual(["fail 3 table cell runs 41 words (max 40) — cut it, or move the detail to prose below the table"]);
  });

  it("reads an escaped pipe as part of its cell", () => {
    expect(prose(`| a |\n| --- |\n| ${words(21)} \\| ${words(21)} |`)).toEqual([
      "fail 3 table cell runs 42 words (max 40) — cut it, or move the detail to prose below the table",
    ]);
  });
});

describe("validateReadmeStatesNoRule()", () => {
  const check = (source: string) =>
    validateReadmeStatesNoRule("src/a/README.md", stripFences(source)).map(({ line, message }) => `${line} ${message}`);

  it("fails `shall` in prose", () => {
    expect(check("# A\n\nA caller shall pass a key.")).toEqual([
      "3 `shall` in a README states a rule — say what the code does, and leave the rule to the register",
    ]);
  });

  it("fails a rule marker", () => {
    expect(check("# A\n\n<!-- rule:code-rules-budget --> Keep it short.")).toEqual([
      "3 rule marker `code-rules-budget` in a README — a README is usage only; move the rule's prose to the governing document",
    ]);
  });

  it("passes `shall` inside a code span or a fence", () => {
    expect(check("# A\n\nThe `shall` keyword.\n\n```ts\n// shall\n```")).toEqual([]);
  });
});
