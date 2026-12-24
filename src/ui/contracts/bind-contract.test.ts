import { describe, expect, it } from "bun:test";

import { URL_SCHEME_CASES } from "../../html/escape.fixture";
import {
  BIND_ATTR_ATTR,
  BIND_TEXT_ATTR,
  bindAttrAttr,
  bindTextAttr,
  ENUMERATED_BOUND_ATTRS,
  hxBaseName,
  isBindAttrRefused,
  isBoundScriptUrl,
  isHandlerAttr,
  isScriptConfirm,
  parseBindAttr,
  parseHxBase,
  sanitizeBindAttrValue,
  URL_BOUND_ATTRS,
} from "./bind-contract";

describe("bindTextAttr / bindAttrAttr", () => {
  it("builds the text binding attribute", () => {
    expect(bindTextAttr("count")).toEqual({ [BIND_TEXT_ATTR]: "count" });
  });

  it("builds the attribute binding as an attribute:field pair", () => {
    expect(bindAttrAttr("href", "profileUrl")).toEqual({ [BIND_ATTR_ATTR]: "href:profileUrl" });
  });

  it("throws on a bare handler name", () => {
    expect(() => bindAttrAttr("onclick", "action")).toThrow(/may not be bound to a signal/);
  });

  it("throws on a mixed-case handler name", () => {
    expect(() => bindAttrAttr("OnError", "action")).toThrow(/may not be bound to a signal/);
  });

  it("throws on srcdoc", () => {
    expect(() => bindAttrAttr("srcdoc", "bio")).toThrow(/may not be bound to a signal/);
  });

  it("throws on style", () => {
    expect(() => bindAttrAttr("style", "theme")).toThrow(/may not be bound to a signal/);
  });

  it("throws on every hx-on spelling, where the signal would supply the script htmx runs", () => {
    for (const attribute of ["hx-on:click", "hx-on-click", "data-hx-on:click", "data-hx-on-click"]) {
      expect(() => bindAttrAttr(attribute, "handler")).toThrow(/may not be bound to a signal/);
    }
  });

  it("throws on a prefixed htmx attribute htmx evaluates as script", () => {
    expect(() => bindAttrAttr("data-hx-vals", "x")).toThrow(/may not be bound to a signal/);
  });
});

describe("isHandlerAttr", () => {
  const verdicts = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, isHandlerAttr(name)]));
  const all = (names: readonly string[], verdict: boolean) => Object.fromEntries(names.map((name) => [name, verdict]));

  it("is true for a bare handler name in any casing", () => {
    const names = ["onclick", "ONLOAD", "OnError"];
    expect(verdicts(names)).toEqual(all(names, true));
  });

  it("is true for every hx-on spelling, prefixed or not, in any casing", () => {
    const names = [
      "hx-on:click",
      "hx-on-click",
      "hx-on::load",
      "hx-on_click",
      "hx-on",
      "hx-on--before-request",
      "hx-on:htmx:before-request",
      "data-hx-on:click",
      "data-hx-on-click",
      "HX-ON:CLICK",
      "Data-Hx-On:Click",
    ];
    expect(verdicts(names)).toEqual(all(names, true));
  });

  it("is false for htmx attributes the renderer still emits", () => {
    const names = ["hx-vals", "hx-headers", "hx-trigger", "hx-confirm", "hx-get", "data-hx-vals", "hx-vals:inherited"];
    expect(verdicts(names)).toEqual(all(names, false));
  });

  it("is false for a data- name whose remainder begins on, and for srcdoc and style", () => {
    const names = ["data-online", "data-onclick", "srcdoc", "style"];
    expect(verdicts(names)).toEqual(all(names, false));
  });
});

describe("isBindAttrRefused", () => {
  it("refuses a bare handler name in any casing", () => {
    expect(isBindAttrRefused("onclick")).toBe(true);
    expect(isBindAttrRefused("ONCLICK")).toBe(true);
    expect(isBindAttrRefused("onerror")).toBe(true);
  });

  it("refuses srcdoc in any casing", () => {
    expect(isBindAttrRefused("srcdoc")).toBe(true);
    expect(isBindAttrRefused("SrcDoc")).toBe(true);
  });

  it("refuses style in any casing, which the renderer drops rather than emits", () => {
    expect(isBindAttrRefused("style")).toBe(true);
    expect(isBindAttrRefused("STYLE")).toBe(true);
  });

  it("refuses every hx-on spelling htmx compiles, in any casing", () => {
    expect(isBindAttrRefused("hx-on:click")).toBe(true);
    expect(isBindAttrRefused("hx-on-click")).toBe(true);
    expect(isBindAttrRefused("data-hx-on:click")).toBe(true);
    expect(isBindAttrRefused("data-hx-on-click")).toBe(true);
    expect(isBindAttrRefused("HX-ON-CLICK")).toBe(true);
    expect(isBindAttrRefused("hx-on")).toBe(true);
    expect(isBindAttrRefused("data-hx-on")).toBe(true);
    expect(isBindAttrRefused("hx-on::before:request")).toBe(true);
    expect(isBindAttrRefused("hx-on_click")).toBe(true);
  });

  it("refuses every spelling of the htmx attributes htmx evaluates as script or swap configuration", () => {
    for (const base of ["hx-vals", "hx-headers", "hx-confirm", "hx-trigger", "hx-status", "hx-config", "hx-boost"]) {
      for (const attribute of [base, `data-${base}`, `${base}:inherited`, `${base}:append`, base.toUpperCase()]) {
        expect(isBindAttrRefused(attribute)).toBe(true);
      }
    }
  });

  it("refuses a modifier spelled with a non-default htmx metaCharacter", () => {
    expect(
      ["hx-vals-inherited", "data-hx-headers_append", "hx-target-inherited-append", "hx-status-404", "hx-swap.5xx"].map(isBindAttrRefused),
    ).toEqual([true, true, true, true, true]);
  });

  it("refuses an hx-status rule for any status code", () => {
    for (const attribute of ["hx-status:404", "hx-status:5xx", "data-hx-status:2xx"]) expect(isBindAttrRefused(attribute)).toBe(true);
  });

  it("refuses every spelling of the htmx attributes htmx reads as a selector or a sync expression", () => {
    for (const base of [
      "hx-target",
      "hx-swap",
      "hx-select",
      "hx-select-oob",
      "hx-swap-oob",
      "hx-include",
      "hx-indicator",
      "hx-disable",
      "hx-sync",
    ]) {
      for (const attribute of [base, `data-${base}`, `${base}:inherited`, `${base}:append`, base.toUpperCase()]) {
        expect(isBindAttrRefused(attribute)).toBe(true);
      }
    }
  });

  it("admits htmx attributes outside the script-evaluating and selector sets", () => {
    expect(isBindAttrRefused("data-hx-get")).toBe(false);
    expect(isBindAttrRefused("hx-push-url")).toBe(false);
  });

  it("admits an htmx attribute that only shares a prefix with a refused one", () => {
    expect(isBindAttrRefused("hx-targets")).toBe(false);
    expect(isBindAttrRefused("data-hx-swapped")).toBe(false);
    expect(isBindAttrRefused("hx-triggered")).toBe(false);
    expect(isBindAttrRefused("hx-statusx")).toBe(false);
  });

  it("admits ordinary attributes, including one whose name merely contains a handler's letters", () => {
    expect(isBindAttrRefused("href")).toBe(false);
    expect(isBindAttrRefused("data-online")).toBe(false);
  });
});

describe("isBoundScriptUrl", () => {
  const requestAttributes = ["hx-get", "HX-POST", "data-hx-put", "hx-delete:inherited", "data-hx-query:inherited:append", "hx-action", "hx-patch"];

  it("matches a js: or javascript: value on every spelling of an htmx request attribute", () => {
    for (const attribute of requestAttributes) {
      for (const value of ["js:alert(1)", "JS:x", " javascript:x"]) {
        expect(isBoundScriptUrl(attribute, value)).toBe(true);
      }
    }
  });

  it("passes an ordinary URL on a request attribute", () => {
    for (const attribute of requestAttributes) {
      expect(isBoundScriptUrl(attribute, "/items?id=1")).toBe(false);
      expect(isBoundScriptUrl(attribute, "https://x/y")).toBe(false);
    }
  });

  it("matches a js: value on a request attribute whose modifier uses a non-default metaCharacter", () => {
    expect(["hx-get-inherited", "data-hx-post_append"].map((attribute) => isBoundScriptUrl(attribute, "js:alert(1)"))).toEqual([true, true]);
  });

  it("reads past every C0 and C1 control, the space, DEL and a brace inside the scheme, and no other character", () => {
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const readPast = range(0x00, 0x101).filter((code) => isBoundScriptUrl("hx-get", `j${String.fromCharCode(code)}s:alert(1)`));
    expect(readPast).toEqual([...range(0x00, 0x20), 0x7b, 0x7d, ...range(0x7f, 0x9f)]);
  });

  it("ignores an htmx attribute outside the request set", () => {
    expect(isBoundScriptUrl("hx-push-url", "js:alert(1)")).toBe(false);
  });
});

describe("ENUMERATED_BOUND_ATTRS", () => {
  it("holds exactly the attributes and keyword pairs the JSX renderer spells a boolean with", async () => {
    const { ENUMERATED_ATTRS } = await import("../../render/jsx/render-to-string");
    expect(Object.fromEntries(ENUMERATED_BOUND_ATTRS)).toEqual(Object.fromEntries(ENUMERATED_ATTRS));
  });
});

describe("sanitizeBindAttrValue", () => {
  it("holds exactly the attributes the JSX renderer sanitizes", async () => {
    const { URL_ATTRS } = await import("../../render/jsx/render-to-string");
    expect([...URL_BOUND_ATTRS].sort()).toEqual([...URL_ATTRS].sort());
  });

  it("applies the shared scheme rule to href for every case in the table", () => {
    for (const { input, expected } of URL_SCHEME_CASES) {
      expect(sanitizeBindAttrValue("href", input)).toBe(expected);
    }
  });

  it("neutralizes a javascript: scheme on every URL-bound attribute", () => {
    for (const attribute of URL_BOUND_ATTRS) {
      expect(sanitizeBindAttrValue(attribute, "javascript:alert(1)")).toBe("#");
    }
  });

  it("neutralizes a javascript: scheme on a mixed-case attribute name", () => {
    expect(sanitizeBindAttrValue("HREF", "javascript:alert(1)")).toBe("#");
  });

  it("leaves a non-URL attribute value untouched", () => {
    expect(sanitizeBindAttrValue("title", "javascript:alert(1)")).toBe("javascript:alert(1)");
  });

  it("leaves every hx-* value untouched — `#` would be a live same-origin request (docs/HTMX.md §7a)", () => {
    expect(sanitizeBindAttrValue("hx-get", "javascript:alert(1)")).toBe("javascript:alert(1)");
    expect(sanitizeBindAttrValue("hx-push-url", "javascript:alert(1)")).toBe("javascript:alert(1)");
  });
});

describe("parseBindAttr", () => {
  it("splits an attribute:field pair", () => {
    expect(parseBindAttr("href:profileUrl")).toEqual({ attribute: "href", field: "profileUrl" });
  });

  it("splits on the last colon, so a namespaced attribute survives", () => {
    expect(parseBindAttr("xlink:href:target")).toEqual({ attribute: "xlink:href", field: "target" });
  });

  it("returns null for a value with no colon, a leading colon, or a trailing colon", () => {
    expect(parseBindAttr("href")).toBeNull();
    expect(parseBindAttr(":field")).toBeNull();
    expect(parseBindAttr("href:")).toBeNull();
  });
});

describe("isScriptConfirm", () => {
  it("is true for a value that begins js: or javascript:, in any casing after trimming and past braces, and false for one that mentions a scheme later", () => {
    const values = [
      "js:go()",
      "  JavaScript:go()",
      "\tJS:go()",
      "{js:go()}",
      "j{}s:go()",
      "{ javascript:go()",
      "Delete js:notes?",
      "javascript",
      "",
    ];
    expect(Object.fromEntries(values.map((value) => [value, isScriptConfirm(value)]))).toEqual({
      "js:go()": true,
      "  JavaScript:go()": true,
      "\tJS:go()": true,
      "{js:go()}": true,
      "j{}s:go()": true,
      "{ javascript:go()": true,
      "Delete js:notes?": false,
      javascript: false,
      "": false,
    });
  });
});

describe("hxBaseName", () => {
  const cases: readonly { attribute: string; base: string }[] = [
    { attribute: "hx-vals:my-event", base: "hx-vals" },
    { attribute: "hx-status-4", base: "hx-status" },
    { attribute: "hx-status-4x", base: "hx-status" },
    { attribute: "hx-status-404", base: "hx-status" },
    { attribute: "hx-status-4040", base: "hx-status-4040" },
    { attribute: "hx-status-x04", base: "hx-status-x04" },
    { attribute: "hx-vals-inherited", base: "hx-vals" },
    { attribute: "hx-vals_append.inherited", base: "hx-vals" },
    { attribute: "hx-valsinherited", base: "hx-valsinherited" },
    { attribute: "hx-vals-inheritedx", base: "hx-vals-inheritedx" },
    { attribute: "hx-vals-append-later", base: "hx-vals-append-later" },
  ];

  for (const { attribute, base } of cases) {
    it(`reads ${attribute} as ${base}`, () => {
      expect(hxBaseName(attribute)).toBe(base);
    });
  }
});

describe("parseHxBase", () => {
  it("equals hxBaseName for every hx- or data-hx- spelling", () => {
    const names = [
      "hx-get",
      "HX-POST",
      "data-hx-put",
      "DATA-HX-ON:CLICK",
      "Data-Hx-Confirm:inherited",
      "hx-on::after-request",
      "hx-on--before-request",
      "hx-on_click",
      "hx-get-inherited",
      "data-hx-post_append",
      "hx-get:inherited:append",
      "hx-123",
      "hx-",
    ];
    const parsed = Object.fromEntries(names.map((name) => [name, parseHxBase(name)]));
    expect(parsed).toEqual(Object.fromEntries(names.map((name) => [name, hxBaseName(name)])));
  });

  it("is empty for a name no htmx check can match", () => {
    const names = [
      "href",
      "onclick",
      "aria-label",
      "data-online",
      "data-data-hx-get",
      "data-data-hx-on:click",
      "xhx-on:click",
      "hx_on:click",
      "hxget",
      "hx",
      "HX",
      "data-hx",
      ":hx-get",
      "_hx-get",
    ];
    for (const name of names) {
      expect({ name, base: parseHxBase(name) }).toEqual({ name, base: "" });
      expect({ name, htmx: hxBaseName(name).startsWith("hx-") }).toEqual({ name, htmx: false });
    }
  });

  it("agrees with hxBaseName wherever its base could start hx-, across prefixes, stems and casing", () => {
    const prefixes = ["", "data-", "DATA-", "Data-", "data-data-", "x-", ":", "_"];
    const stems = [
      "hx-get",
      "hx-on",
      "hx-confirm",
      "hx-boost",
      "hx-config",
      "hx-on:click",
      "hx-on::after-request",
      "hx-on--before-request",
      "hx-on_click",
      "hx-get-inherited",
      "hx-post_append",
      "hx-get:inherited:append",
      "hx-123",
      "hx",
      "hx-",
      "hxget",
      "hx_get",
      "href",
      "on",
      "onclick",
      "aria-label",
      "hx-push-url",
      "hx-on:htmx:after-request",
    ];
    const names = prefixes.flatMap((prefix) => stems.flatMap((stem) => [`${prefix}${stem}`, `${prefix}${stem}`.toUpperCase()]));
    const violations = names.filter((name) => {
      const base = parseHxBase(name);
      const full = hxBaseName(name);
      return base !== full && !(base === "" && !full.startsWith("hx-"));
    });
    expect(violations).toEqual([]);
  });
});
