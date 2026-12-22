import { describe, expect, it } from "bun:test";

import { createCommandAttrs } from "./command-attrs";

describe("createCommandAttrs", () => {
  it("prefixes the action with -- and passes the target id through as commandfor", () => {
    expect(createCommandAttrs({ action: "selectTool", target: "chrome-root" })).toEqual({ command: "--selectTool", commandfor: "chrome-root" });
  });

  it("strips a leading # from the target", () => {
    expect(createCommandAttrs({ action: "undo", target: "#chrome-root" })).toEqual({ command: "--undo", commandfor: "chrome-root" });
  });

  it("leaves a bare id untouched", () => {
    expect(createCommandAttrs({ action: "save", target: "sink" })).toEqual({ command: "--save", commandfor: "sink" });
  });

  it("only strips the first #, keeping the rest of the id", () => {
    expect(createCommandAttrs({ action: "x", target: "#a#b" })).toEqual({ command: "--x", commandfor: "a#b" });
  });
});
