import { describe, expect, it } from "bun:test";

import {
  deriveDocumentInitials,
  validateHeadingCase,
  countHeadingWords,
  validateLinkIds,
  validateLinkText,
  validateOpening,
  type ReadmeKind,
  validateReadmeShape,
  validateSectionTitleLength,
  validateSpelling,
  findTitleCasedWords,
} from "./docs-style";

const messages = (findings: readonly { message: string }[]): string[] => findings.map((finding) => finding.message);

describe("titleCasedWords()", () => {
  it.each([
    ["3a. Section title guidelines"],
    ["0. Quick Reference"],
    ["7. Quick Reference convention"],
    ["Getting started with `createApp`"],
    ["Caching on Cloudflare Workers with KV and D1"],
    ["Signing with Web Crypto and WebAuthn"],
    ["Rendering JSX to HTML over HTTP"],
    ["Testing APIs in TypeScript"],
    ["What I read before UI work"],
    ["Tier B — behavior the platform implements"],
    ["Where `README.md` and CLAUDE live"],
    ["Spelling by Merriam-Webster"],
    ["Storing state in Durable Objects"],
    ["The [`ERROR_HANDLING.md`][eh-1] boundary"],
  ])("accepts `%s`", (title) => {
    expect(findTitleCasedWords(title)).toEqual([]);
  });

  it.each([
    ["1a. Barrel Export Rules", ["Export", "Rules"]],
    ["`createApp` Options", ["Options"]],
    ["Security-Header Middleware", ["Header", "Middleware"]],
    ["Getting Started", ["Started"]],
    ["Plain language Is not simplified", ["Is"]],
  ])("reports the capitals in `%s`", (title, words) => {
    expect(findTitleCasedWords(title)).toEqual(words);
  });
});

describe("headingWordCount()", () => {
  it("leaves out the section number and counts a code span as one word", () => {
    expect(countHeadingWords("5k. `crypto/keyring sealed values` under a root")).toBe(4);
  });

  it("does not count a dash as a word", () => {
    expect(countHeadingWords("Recovery — a lost value")).toBe(4);
  });
});

describe("headingCaseFindings()", () => {
  it("passes sentence-case headings, each unique", () => {
    expect(validateHeadingCase("docs/A.md", ["# A guide", "## 1. Barrel export rules", "## 2. Import guard rules"])).toEqual([]);
  });

  it("reports a title-case heading as a failure, under its rule, on its line", () => {
    expect(validateHeadingCase("docs/A.md", ["", "## 1. Barrel Export"])).toEqual([
      {
        level: "fail",
        rule: "agent-guide-sentence-case-headings",
        message: "heading `1. Barrel Export` is not sentence case — lower-case `Export`",
        file: "docs/A.md",
        line: 2,
      },
    ]);
  });

  it("reports a heading whose anchor an earlier heading already takes", () => {
    expect(messages(validateHeadingCase("src/http/README.md", ["## Streaming", "", "### Example", "", "### Example"]))).toEqual([
      "heading `Example` repeats the heading at line 3",
    ]);
  });
});

describe("sectionTitleLengthFindings()", () => {
  it.each(["## 2. one two three", "### 2a. one two three four five six seven eight", "## 0. Quick Reference", "# One", "## Two"])(
    "passes `%s`",
    (line) => {
      expect(validateSectionTitleLength("docs/A.md", [line])).toEqual([]);
    },
  );

  it("reports a numbered title over eight words", () => {
    expect(validateSectionTitleLength("docs/A.md", ["### 2a. one two three four five six seven eight nine"])).toEqual([
      {
        level: "fail",
        rule: "agent-guide-heading-length",
        message: "section title `one two three four five six seven eight nine` is 9 words (3 to 8)",
        file: "docs/A.md",
        line: 1,
      },
    ]);
  });

  it("reports a numbered title under three words", () => {
    expect(messages(validateSectionTitleLength("docs/A.md", ["## 1. Rules"]))).toEqual(["section title `Rules` is 1 word (3 to 8)"]);
  });
});

describe("linkTextFindings()", () => {
  it.each([
    ["See [here](./A.md).", "link text `[here]` does not say where it leads — name the destination"],
    ["Read [This Page][a].", "link text `[This Page]` does not say where it leads — name the destination"],
    ["Read [https://example.com/a](https://example.com/a).", "bare URL `https://example.com/a` — link it under text naming what it leads to"],
    ["Read <https://example.com/a>.", "bare URL `https://example.com/a` — link it under text naming what it leads to"],
    ["Read https://example.com/a today.", "bare URL `https://example.com/a` — link it under text naming what it leads to"],
  ])("reports `%s`", (line, message) => {
    expect(messages(validateLinkText("docs/A.md", [line]))).toEqual([message]);
  });

  it.each([
    "See [the error guide](./A.md).",
    "Read [Google's word list](https://developers.google.com/style/word-list).",
    "Follow [link](./A.md) and [this](./B.md).",
    "Write `[here](./A.md)` or `https://example.com` in a code span.",
    "[here]: https://example.com/a",
  ])("passes `%s`", (line) => {
    expect(validateLinkText("docs/A.md", [line])).toEqual([]);
  });
});

describe("documentInitials()", () => {
  it.each([
    ["./TEST_RUNNERS.md", "tr"],
    ["../../docs/FORGE_ERRORS.md#1-result", "fe"],
    ["./BOUNDARIES.md", "b"],
    ["../http/README.md", "http"],
    ["../../src/tooling/cf/README.md#gotchas", "cf"],
    ["./floor.md#2-the-floor", "floor"],
    ["../design/00-color.md", "color"],
  ])("reads `%s` as `%s`", (destination, initials) => {
    expect(deriveDocumentInitials(destination)).toBe(initials);
  });

  it.each(["https://example.com/A_B.md", "<https://example.com/a>", "./A_B.ts", "./README.md", "../README.md"])(
    "names no initials for `%s`",
    (destination) => {
      expect(deriveDocumentInitials(destination)).toBeUndefined();
    },
  );
});

describe("linkIdFindings()", () => {
  const definitions = (id: string, destination: string) => new Map([[id, { destination, line: 9 }]]);

  it.each([
    ["tr", "./TEST_RUNNERS.md"],
    ["tr-6", "./TEST_RUNNERS.md#6-the-gate"],
    ["http-readme", "../http/README.md"],
    ["gs", "https://developers.google.com/style"],
  ])("passes `[%s]` for `%s`", (id, destination) => {
    expect(validateLinkIds("docs/A.md", definitions(id, destination))).toEqual([]);
  });

  it("reports a README id that does not open with the README's directory", () => {
    expect(validateLinkIds("docs/A.md", definitions("r-http", "../http/README.md")).map(({ message }) => message)).toEqual([
      "link id `[r-http]` does not open with `http`, the directory of `../http/README.md`",
    ]);
  });

  it("reports an id that does not open with the target's initials", () => {
    expect(validateLinkIds("docs/A.md", definitions("eh-3e", "./FORGE_ERRORS.md"))).toEqual([
      {
        level: "fail",
        rule: "agent-guide-link-id-initials",
        message: "link id `[eh-3e]` does not open with `fe`, the initials of `FORGE_ERRORS.md`",
        file: "docs/A.md",
        line: 9,
      },
    ]);
  });

  it("reports a whole word where the initials belong", () => {
    expect(messages(validateLinkIds("docs/A.md", definitions("testing-6", "./TESTING.md")))).toEqual([
      "link id `[testing-6]` does not open with `t`, the initials of `TESTING.md`",
    ]);
  });
});

describe("openingFindings()", () => {
  const opening = (...quote: string[]) => ["---", "title: A", "---", "", "# A", "", ...quote, "", "## 0. Quick Reference"];
  const advice = "open with a purpose, then `Reader:`, then any `Defers to:`";

  it("passes a purpose, then `Reader:`, then `Defers to:`", () => {
    expect(validateOpening("docs/A.md", opening("> What this decides.", ">", "> Reader: a developer.", ">", "> Defers to: nothing."))).toEqual([]);
  });

  it("passes an opening that defers to nothing", () => {
    expect(validateOpening("docs/A.md", opening("> What this decides.", ">", "> Reader: a developer."))).toEqual([]);
  });

  it("passes the labels in bold", () => {
    expect(validateOpening("docs/A.md", opening("> What this decides.", ">", "> **Reader:** a developer."))).toEqual([]);
  });

  it.each([
    [[], "no blockquote follows the H1"],
    [["> What this decides.", "> Defers to: nothing."], "the opening blockquote has no `Reader:` line"],
    [["> What this decides. Reader: a developer."], "the opening blockquote has no `Reader:` line"],
    [["> What this decides.", "> Defers to: nothing.", "> Reader: a developer."], "the opening blockquote puts `Defers to:` before `Reader:`"],
    [["> Reader: a developer.", "> Defers to: nothing."], "the opening blockquote states no purpose before `Reader:`"],
  ])("reports %j", (quote, problem) => {
    expect(messages(validateOpening("docs/A.md", opening(...quote)))).toEqual([`${problem} — ${advice}`]);
  });

  it("reports a document with no H1", () => {
    expect(validateOpening("docs/A.md", ["## 0. Quick Reference"]).map((finding) => finding.rule)).toEqual(["agent-guide-opening-blockquote"]);
  });
});

describe("readmeShapeFindings()", () => {
  const OPENING = [
    "---",
    "audience: consumer",
    "---",
    "",
    "# http",
    "",
    "You need a response.",
    "",
    "```ts",
    'import { json } from "@y-core/forge/http";',
    "```",
    "",
  ];
  const readme = (opening: readonly string[], ...sections: string[]) =>
    [...opening, ...sections.flatMap((section) => [`## ${section}`, "", "Body.", ""])].join("\n");
  const blankFences = (source: string) => {
    let fenced = false;
    return source.split("\n").map((line) => {
      if (line.startsWith("```")) {
        fenced = !fenced;
        return "";
      }
      return fenced ? "" : line;
    });
  };
  const shape = (source: string, kind: ReadmeKind = "namespace") =>
    messages(validateReadmeShape("src/http/README.md", source, blankFences(source), kind));

  it("passes a namespace README in the standard order", () => {
    expect(shape(readme(OPENING, "Getting started", "Returning a JSON response", "Gotchas", "See also"))).toEqual([]);
  });

  it("passes a container README that routes to its children", () => {
    expect(shape(readme(["# storage", "", "You need somewhere to keep data.", ""], "Choosing a store", "See also"), "container")).toEqual([]);
  });

  it("passes a command README with no import line", () => {
    expect(shape(readme(["# gate", "", "You need one gate.", ""], "Getting started", "See also"), "cli")).toEqual([]);
  });

  it("reports a missing opening paragraph and import line", () => {
    expect(shape(readme(["# http", ""], "Getting started", "See also"))).toEqual([
      "no paragraph opens it, naming the problem the code solves",
      "its opening carries no import line",
    ]);
  });

  it("reports each missing section", () => {
    expect(shape(readme(OPENING, "Returning a JSON response"))).toEqual(["no `## Getting started` section", "no `## See also` section"]);
  });

  it("reports the two fixed sections out of place", () => {
    expect(shape(readme(OPENING, "Returning a JSON response", "Getting started", "See also", "Gotchas"))).toEqual([
      "`## Getting started` is not the first section",
      "`## See also` is not the last section",
    ]);
  });

  it.each([
    ["`@y-core/forge/ui/core`", "names a subpath"],
    ["ui/core", "names a subpath"],
    ["`@y-core/forge/ui/assets/css/*.css`", "names a subpath"],
    ["`createApp`", "names a symbol"],
    ["createApp", "names a symbol"],
    ["defineRules()", "names a symbol"],
  ])("reports `## %s`, which %s", (heading, problem) => {
    expect(shape(readme(OPENING, "Getting started", heading, "See also"))).toEqual([`\`## ${heading}\` ${problem} — name the task`]);
  });

  it("passes a one-word heading that is a word, not a symbol", () => {
    expect(shape(readme(OPENING, "Getting started", "Streaming", "TypeScript", "See also"))).toEqual([]);
  });
});

describe("spellingFindings()", () => {
  it.each([
    ["The behaviour of a stale token is a redirect.", ["behaviour"]],
    ["An enrolment form, and a licence.", ["enrolment", "licence"]],
    ["The value is normalised before the match.", ["normalised"]],
    ["Read the Catalogue first.", ["Catalogue"]],
    ["_behaviour_ drift in what the code does", ["behaviour_"]],
    ["__licence__ terms", ["licence"]],
    ["A centre-aligned label.", ["centre"]],
    ["The licence-free font.", ["licence"]],
    ["behaviour-driven tests", ["behaviour"]],
    ["a re-normalised value", ["normalised"]],
    ["the colo\u0075r-scheme", ["colo\u0075r"]],
    ["The range is honoured, and the body is cancelled.", ["honoured", "cancelled"]],
    ["An unlabelled field.", ["unlabelled"]],
    ["A setting the check leaves unmodelled.", ["unmodelled"]],
    ["A signalled abort, a marshalled value.", ["signalled", "marshalled"]],
    ["In favour of the neighbouring row.", ["favour", "neighbouring"]],
  ])("reports British prose in `%s` as exactly %p", (line, words) => {
    expect(validateSpelling("docs/A.md", [line]).map(({ level, rule, line: at }) => `${level} ${rule} ${at}`)).toEqual(
      words.map(() => "fail plain-language-us-spelling 1"),
    );
    expect(messages(validateSpelling("docs/A.md", [line]))).toEqual(words.map((word) => `\`${word}\` is British spelling — write the US form`));
  });

  it.each([
    ["Run `warden catalogue` to list `enrolment-required` reasons."],
    ["<!-- rule:forge-sql-delete-authorised --> A removed row is gone for good."],
    ["Read [the catalog](../warden/CATALOGUE.md) and `normalise()`."],
    ["[c]: ./CATALOGUE.md#1-the-catalogue"],
    ["Otherwise the promise holds: exercise expertise, advise the enterprise."],
    ["The behavior is normalized, recognized and centered."],
    ["The range is honored, the body canceled, and the field labeled by `aria-labelledby` or aria-labelledby."],
  ])("passes `%s`", (line) => {
    expect(validateSpelling("docs/A.md", [line])).toEqual([]);
  });

  it("pairs a code span across a line break, so its wrapped half is not read as prose", () => {
    expect(validateSpelling("docs/A.md", ["A name in code format keeps its spelling, so `warden", "catalogue` stays."])).toEqual([]);
  });

  it("pairs no code span across a blank line", () => {
    expect(validateSpelling("docs/A.md", ["A stray ` tick.", "", "The behaviour ` here."]).map(({ line }) => line)).toEqual([3]);
  });
});
