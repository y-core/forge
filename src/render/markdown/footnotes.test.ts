import { describe, expect, test } from "bun:test";

import { parseMarkdown } from "./document";
import { collectFootnoteDefinitions, collectShownFootnotes } from "./footnotes";

const SOURCE = "a[^one]\n\n[^one]: b[^two]\n\n[^one]: again\n\n[^two]: c\n\n[^idle]: d[^two]\n";

function placesIn(found: ReturnType<typeof collectFootnoteDefinitions>) {
  return [...found].map(([label, { definition, unit }]) => [label, unit.start + definition.start]);
}

describe("collectFootnoteDefinitions", () => {
  test("answers the first definition of each label, in its matched form, with where it stands", () => {
    const document = parseMarkdown(SOURCE);
    expect(placesIn(collectFootnoteDefinitions(document))).toEqual([
      ["ONE", SOURCE.indexOf("[^one]: b")],
      ["TWO", SOURCE.indexOf("[^two]: c")],
      ["IDLE", SOURCE.indexOf("[^idle]:")],
    ]);
  });
});

describe("collectShownFootnotes", () => {
  test("answers the definitions called from the text or from one it answers, and no other", () => {
    const document = parseMarkdown(SOURCE);
    expect(placesIn(collectShownFootnotes(document))).toEqual([
      ["ONE", SOURCE.indexOf("[^one]: b")],
      ["TWO", SOURCE.indexOf("[^two]: c")],
    ]);
  });

  test("reads a footnote whose paragraph holds hundreds of thousands of nodes", () => {
    const document = parseMarkdown(`a[^n]\n\n[^n]: ${"*b* ".repeat(400_000)}[^m]\n\n[^m]: c\n`);
    expect([...collectShownFootnotes(document).keys()]).toEqual(["N", "M"]);
  });

  test("answers nothing for a call no definition matches, or a definition nothing calls", () => {
    expect([collectShownFootnotes(parseMarkdown("a[^x]")).size, collectShownFootnotes(parseMarkdown("a\n\n[^x]: b")).size]).toEqual([0, 0]);
  });
});
