import { describe, expect, it } from "bun:test";

import { createScopeAttrs } from "./scope-attrs";
import type { ScopeAttrsProps } from "./types";

describe("createScopeAttrs", () => {
  it("maps each on<Event> prop to its data-on-<event> attribute", () => {
    expect(createScopeAttrs({ onClick: "a", onInput: "b" })).toEqual({ "data-on-click": "a", "data-on-input": "b" });
  });

  it("supports all four delegated events", () => {
    expect(createScopeAttrs({ onClick: "c", onInput: "i", onChange: "h", onSubmit: "s" })).toEqual({
      "data-on-click": "c",
      "data-on-input": "i",
      "data-on-change": "h",
      "data-on-submit": "s",
    });
  });

  it("omits undefined props (e.g. a spread-in string | undefined value)", () => {
    const props: ScopeAttrsProps = { onClick: "a" };
    (props as Record<string, string | undefined>).onInput = undefined;
    expect(createScopeAttrs(props)).toEqual({ "data-on-click": "a" });
  });

  it("omits empty-string props", () => {
    expect(createScopeAttrs({ onClick: "", onChange: "go" })).toEqual({ "data-on-change": "go" });
  });

  it("returns an empty object when no props are set", () => {
    expect(createScopeAttrs({})).toEqual({});
  });
});
