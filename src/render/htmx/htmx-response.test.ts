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

  describe("URL-valued directives", () => {
    const URL_PROPS = [
      ["redirect", "HX-Redirect"],
      ["pushUrl", "HX-Push-Url"],
      ["replaceUrl", "HX-Replace-Url"],
    ] as const;

    const REFUSED = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "  javascript:alert(1)",
      "java\tscript:alert(1)",
      "\njavascript:alert(1)",
      "js:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "DATA:text/html,x",
      "vbscript:msgbox(1)",
      " VBScript:msgbox(1)",
      "//evil.com",
      "/\\evil.com",
    ];

    const KEPT = ["/next", "../up", "?q=1", "#section", "foo/bar", "https://example.com/a?b=1", "http://example.com"];

    for (const [prop, header] of URL_PROPS) {
      it(`omits ${header} for every value sanitizeUrl refuses`, () => {
        for (const value of REFUSED) {
          expect(createHxHeaders({ [prop]: value })).toEqual({});
        }
      });

      it(`keeps a relative or https ${header} verbatim`, () => {
        for (const value of KEPT) {
          expect(createHxHeaders({ [prop]: value })).toEqual({ [header]: value });
        }
      });
    }

    it("omits only the refused header and keeps the other directives", () => {
      const result = createHxHeaders({ redirect: "javascript:alert(1)", pushUrl: "/ok", trigger: "done" });
      expect(result).toEqual({ "HX-Push-Url": "/ok", "HX-Trigger": "done" });
    });
  });
});
