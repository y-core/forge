import { describe, expect, it } from "bun:test";

import { createHxHeaders } from "./htmx-response";

describe("createHxHeaders", () => {
  it("returns empty record when no props given", () => {
    expect(createHxHeaders({})).toEqual({});
  });

  it("redirect → HX-Redirect", () => {
    expect(createHxHeaders({ redirect: "/new" })).toEqual({ "HX-Redirect": "/new" });
  });

  it("refresh:true → HX-Refresh: true", () => {
    expect(createHxHeaders({ refresh: true })).toEqual({ "HX-Refresh": "true" });
  });

  it("refresh:false → omitted", () => {
    expect(createHxHeaders({ refresh: false })).toEqual({});
  });

  it("pushUrl → HX-Push-Url", () => {
    expect(createHxHeaders({ pushUrl: "/pushed" })).toEqual({ "HX-Push-Url": "/pushed" });
  });

  it("replaceUrl → HX-Replace-Url", () => {
    expect(createHxHeaders({ replaceUrl: "/replaced" })).toEqual({ "HX-Replace-Url": "/replaced" });
  });

  it("trigger → HX-Trigger", () => {
    expect(createHxHeaders({ trigger: "myEvent" })).toEqual({ "HX-Trigger": "myEvent" });
  });

  it("retarget → HX-Retarget", () => {
    expect(createHxHeaders({ retarget: "#new-target" })).toEqual({ "HX-Retarget": "#new-target" });
  });

  it("reswap → HX-Reswap", () => {
    expect(createHxHeaders({ reswap: "outerHTML" })).toEqual({ "HX-Reswap": "outerHTML" });
  });

  it("empty string values are omitted", () => {
    expect(createHxHeaders({ redirect: "", trigger: "" })).toEqual({});
  });

  it("multiple props produce all corresponding headers", () => {
    const result = createHxHeaders({ redirect: "/done", trigger: "refresh", retarget: "#result" });
    expect(result).toEqual({ "HX-Redirect": "/done", "HX-Trigger": "refresh", "HX-Retarget": "#result" });
  });
});
