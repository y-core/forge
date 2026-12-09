import { describe, expect, it } from "bun:test";

import { barIdBase } from "./bar-id";

describe("barIdBase", () => {
  it("returns a given id as it is, whatever the placement and name", () => {
    expect([barIdBase("top", "site", undefined), barIdBase("left", "site", "Primary")]).toEqual(["site", "site"]);
  });

  it("returns the bare placement for an unnamed bar, the id base every unnamed bar has always had", () => {
    expect(barIdBase("bottom", undefined, undefined)).toBe("bottom");
  });

  it("keys a named bar by its placement and a hash of its name that is a single id token", () => {
    expect(barIdBase("left", undefined, "Scene tools")).toMatch(/^left-[0-9a-z]+$/);
  });

  it("derives the same base for the same name on every call, with no state between renders", () => {
    expect(barIdBase("top", undefined, "On this page")).toBe(barIdBase("top", undefined, "On this page"));
  });

  it("keys two names apart, including names a slug would fold together", () => {
    const bases = ["Primary", "On this page", "on-this-page", "On This Page", "目次", "Inhalt"].map((name) => barIdBase("top", undefined, name));

    expect(new Set(bases).size).toBe(bases.length);
  });

  it("keeps the placement in the base, so one name on two placements mints two bases", () => {
    expect(barIdBase("top", undefined, "Primary")).not.toBe(barIdBase("bottom", undefined, "Primary"));
  });

  it("keys an empty name apart from no name", () => {
    expect(barIdBase("top", undefined, "")).not.toBe(barIdBase("top", undefined, undefined));
  });
});
