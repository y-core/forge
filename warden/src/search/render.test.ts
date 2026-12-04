import { describe, expect, it } from "bun:test";

import { renderHit } from "./render";
import type { Hit } from "./search";

const HIT: Hit = {
  id: "canon:CODE_RULES.md#5c",
  corpus: "canon",
  tree: "libs",
  path: "CODE_RULES.md",
  section: "5c",
  title: "Where Rationale Belongs Instead",
  headingPath: "5. Comment Budget Rule › 5c. Where Rationale Belongs Instead",
  gloss: "route rationale to its single home",
  score: 12.3456,
  coverage: 0.87,
};

describe("renderHit()", () => {
  it("renders the id, the title and the gloss on one line, then the coverage and the corpus in words", () => {
    expect(renderHit(HIT)).toBe(
      "canon:CODE_RULES.md#5c — Where Rationale Belongs Instead — route rationale to its single home  (0.87, fleet canon)",
    );
  });

  it("adds the BM25 score only when asked, and names it rather than printing a bare number", () => {
    expect(renderHit(HIT, { score: true })).toEndWith("  (0.87, bm25 12.3456, fleet canon)");
  });

  it("prefers the excerpt over the gloss, because the excerpt already resolved that precedence", () => {
    expect(renderHit({ ...HIT, gloss: "", excerpt: "Keys not declared in `entries` are stripped" })).toBe(
      "canon:CODE_RULES.md#5c — Where Rationale Belongs Instead — Keys not declared in `entries` are stripped  (0.87, fleet canon)",
    );
  });

  it("drops the title a Quick Reference gloss opens with, so the line names the section once", () => {
    expect(renderHit({ ...HIT, gloss: "Where Rationale Belongs Instead: route rationale to its single home" })).toBe(
      "canon:CODE_RULES.md#5c — Where Rationale Belongs Instead — route rationale to its single home  (0.87, fleet canon)",
    );
  });

  it("drops the third field rather than leaving an empty one when the hit carries neither", () => {
    expect(renderHit({ ...HIT, gloss: "" })).toBe("canon:CODE_RULES.md#5c — Where Rationale Belongs Instead  (0.87, fleet canon)");
  });

  // A repository specialises the canon under the same filename and section numbers, so the prefix
  // is all that distinguishes two otherwise identical hits.
  it("names the corpus even for the repository's own documents, never only the canon's", () => {
    expect(renderHit({ ...HIT, corpus: "project" })).toEndWith("(0.87, this repository)");
  });
});
