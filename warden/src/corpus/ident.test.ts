import { describe, expect, it } from "bun:test";

import { CORPORA } from "../types";
import { deriveChunkId, deriveHeadingSlug, parseCorpus, parseCorpusId, deriveSourceId } from "./ident";

describe("deriveChunkId() and deriveSourceId()", () => {
  it("names the corpus and nothing else, whichever corpus it is", () => {
    expect(deriveChunkId("canon", "CODE_RULES.md", "5c")).toBe("canon:CODE_RULES.md#5c");
    expect(deriveChunkId("project", "docs/NAMESPACES.md", "4a")).toBe("project:docs/NAMESPACES.md#4a");
    expect(deriveSourceId("canon", "AGENT_GUIDE.md")).toBe("canon:AGENT_GUIDE.md");
  });
});

describe("parseCorpusId()", () => {
  it("round-trips a canon chunk id", () => {
    expect(parseCorpusId("canon:CODE_RULES.md#5c")).toEqual({ corpus: "canon", path: "CODE_RULES.md", section: "5c" });
  });

  it("round-trips a project chunk id, and a source id with no section", () => {
    expect(parseCorpusId("project:docs/NAMESPACES.md#4a")).toEqual({ corpus: "project", path: "docs/NAMESPACES.md", section: "4a" });
    expect(parseCorpusId("project:docs/NAMESPACES.md")).toEqual({ corpus: "project", path: "docs/NAMESPACES.md" });
  });

  it("keeps a slugged section, `~` and all", () => {
    expect(parseCorpusId("project:src/ui/README.md#~exports")?.section).toBe("~exports");
  });

  it("round-trips a dependency chunk id, whose path carries the library's own prefix", () => {
    expect(parseCorpusId("dependency:forge/UI_CLASS_COMPOSITION.md#1a")).toEqual({
      corpus: "dependency",
      path: "forge/UI_CLASS_COMPOSITION.md",
      section: "1a",
    });
  });

  it("refuses a corpus it does not know, a tree segment, and a spelling with no colon", () => {
    expect(parseCorpusId("fleet:X.md#1")).toBeUndefined();
    expect(parseCorpusId("canon/libs:X.md#1")).toBeUndefined();
    expect(parseCorpusId("canon-libs-X.md")).toBeUndefined();
    expect(parseCorpusId("project:#1")).toBeUndefined();
  });
});

describe("parseCorpus()", () => {
  it("answers for every corpus the type declares, so one added to the list cannot be missed here", () => {
    for (const corpus of CORPORA) expect(parseCorpus(corpus)).toBe(corpus);
  });

  // A misspelling that reaches SQL matches no row, so the reader would take the empty result for a
  // question no word of which matched, never for the typo it is.
  it("refuses a misspelling rather than letting it reach SQL", () => {
    expect(parseCorpus("cannon")).toBeUndefined();
    expect(parseCorpus("")).toBeUndefined();
  });
});

describe("deriveHeadingSlug()", () => {
  it("marks a slug movable with a leading tilde", () => {
    expect(deriveHeadingSlug("Core Components & APIs")).toBe("~core-components-apis");
  });

  it("never produces a bare tilde for a title with nothing sluggable in it", () => {
    expect(deriveHeadingSlug("— ·")).toBe("~untitled");
  });
});
