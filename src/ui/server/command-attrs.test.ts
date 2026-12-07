import { describe, expect, it } from "bun:test";

import { createCommandAttrs } from "./command-attrs";

describe("createCommandAttrs", () => {
  it("prefixes the action with -- and passes the commandfor id through", () => {
    expect(createCommandAttrs("selectTool", "chrome-root")).toEqual({ command: "--selectTool", commandfor: "chrome-root" });
  });

  it("strips a leading # from the commandfor target", () => {
    expect(createCommandAttrs("undo", "#chrome-root")).toEqual({ command: "--undo", commandfor: "chrome-root" });
  });

  it("leaves a bare id untouched", () => {
    expect(createCommandAttrs("save", "sink")).toEqual({ command: "--save", commandfor: "sink" });
  });

  it("only strips the first #, keeping the rest of the id", () => {
    expect(createCommandAttrs("x", "#a#b")).toEqual({ command: "--x", commandfor: "a#b" });
  });
});
