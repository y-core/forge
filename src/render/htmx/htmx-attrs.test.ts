import { describe, expect, it } from "bun:test";

import { createHxAttrs } from "./htmx-attrs";
import type { HxAttrsProps } from "./types";

describe("createHxAttrs", () => {
  it("returns empty object for empty props", () => {
    expect(createHxAttrs({})).toEqual({});
  });

  it("omits empty string scalars", () => {
    expect(createHxAttrs({ get: "" })).toEqual({});
    expect(createHxAttrs({ target: "" })).toEqual({});
  });

  it("omits undefined scalars", () => {
    const undefinedProps = { get: undefined, post: undefined } as unknown as HxAttrsProps;
    expect(createHxAttrs(undefinedProps)).toEqual({});
  });

  it("maps get → hx-get", () => {
    expect(createHxAttrs({ get: "/search" })).toEqual({ "hx-get": "/search" });
  });

  it("maps post → hx-post", () => {
    expect(createHxAttrs({ post: "/submit" })).toEqual({ "hx-post": "/submit" });
  });

  it("maps put → hx-put", () => {
    expect(createHxAttrs({ put: "/update" })).toEqual({ "hx-put": "/update" });
  });

  it("maps patch → hx-patch", () => {
    expect(createHxAttrs({ patch: "/patch" })).toEqual({ "hx-patch": "/patch" });
  });

  it("maps delete → hx-delete", () => {
    expect(createHxAttrs({ delete: "/remove" })).toEqual({ "hx-delete": "/remove" });
  });

  it("maps selectOob → hx-select-oob", () => {
    expect(createHxAttrs({ selectOob: "#result" })).toEqual({ "hx-select-oob": "#result" });
  });

  it("maps disable → hx-disable", () => {
    expect(createHxAttrs({ disable: "this" })).toEqual({ "hx-disable": "this" });
  });

  it("never emits hx-params, even for a stray params prop", () => {
    const stray = { params: "*", get: "/a" } as unknown as HxAttrsProps;
    expect(createHxAttrs(stray)).toEqual({ "hx-get": "/a" });
  });

  it("maps pushUrl → hx-push-url", () => {
    expect(createHxAttrs({ pushUrl: "/new-url" })).toEqual({ "hx-push-url": "/new-url" });
  });

  it("maps replaceUrl → hx-replace-url", () => {
    expect(createHxAttrs({ replaceUrl: "/current" })).toEqual({ "hx-replace-url": "/current" });
  });

  it("boost true → hx-boost:inherited=true (string)", () => {
    expect(createHxAttrs({ boost: true })).toEqual({ "hx-boost:inherited": "true" });
  });

  it("boost false → hx-boost:inherited=false (string, not omitted)", () => {
    expect(createHxAttrs({ boost: false })).toEqual({ "hx-boost:inherited": "false" });
  });

  it("boost undefined → omitted", () => {
    const attrs = createHxAttrs({});
    expect(attrs).not.toHaveProperty("hx-boost:inherited");
    expect(attrs).not.toHaveProperty("hx-boost");
  });

  it("values → hx-vals as JSON", () => {
    expect(createHxAttrs({ values: { key: "val" } })).toEqual({ "hx-vals": '{"key":"val"}' });
  });

  it("empty values map → omitted", () => {
    expect(createHxAttrs({ values: {} })).toEqual({});
  });

  it("headers → hx-headers as JSON", () => {
    expect(createHxAttrs({ headers: { "X-Custom": "test" } })).toEqual({ "hx-headers": '{"X-Custom":"test"}' });
  });

  it("empty headers map → omitted", () => {
    expect(createHxAttrs({ headers: {} })).toEqual({});
  });

  it("maps multiple scalar fields together", () => {
    const result = createHxAttrs({ get: "/a", target: "#b", swap: "innerHTML", trigger: "click" });
    expect(result).toEqual({ "hx-get": "/a", "hx-target": "#b", "hx-swap": "innerHTML", "hx-trigger": "click" });
  });
});

describe("createHxAttrs drops what htmx evaluates as script", () => {
  it("drops a confirm that begins js: or javascript:, in any casing and after whitespace", () => {
    for (const confirm of ["js:fetch('/admin/purge',{method:'POST'})", "javascript:alert(1)", "  JS:alert(1)", "\tJavaScript:alert(1)"]) {
      expect(createHxAttrs({ delete: "/items/1", confirm })).toEqual({ "hx-delete": "/items/1" });
    }
  });

  it("drops a request verb whose URL is a js: or javascript: script, in any casing and after whitespace", () => {
    for (const url of ["javascript:alert(1)", "js:alert(1)", "  JavaScript:alert(1)", "\tjAvAsCrIpT:alert(1)"]) {
      expect(createHxAttrs({ get: url, post: url, put: url, patch: url, delete: url, target: "#out" })).toEqual({ "hx-target": "#out" });
    }
  });

  it("keeps a request verb whose path only mentions a scheme after its start", () => {
    expect(createHxAttrs({ get: "/search?q=javascript:x", post: "https://example.org/js:notes" })).toEqual({
      "hx-get": "/search?q=javascript:x",
      "hx-post": "https://example.org/js:notes",
    });
  });

  it("keeps a confirm that only mentions a scheme after its start", () => {
    expect(createHxAttrs({ confirm: "Delete js:notes?" })).toEqual({ "hx-confirm": "Delete js:notes?" });
  });

  it("drops a trigger that carries a square-bracket filter", () => {
    expect(createHxAttrs({ get: "/a", trigger: "click[fetch('/admin/purge')]" })).toEqual({ "hx-get": "/a" });
    expect(createHxAttrs({ get: "/a", trigger: "load, keyup[ctrlKey] delay:1s" })).toEqual({ "hx-get": "/a" });
  });

  it("drops a trigger whose only bracket is an attribute selector, since any bracket drops it", () => {
    expect(createHxAttrs({ get: "/s", trigger: "input changed delay:300ms from:[name=q]" })).toEqual({ "hx-get": "/s" });
  });

  it("keeps a trigger with modifiers and no filter", () => {
    expect(createHxAttrs({ trigger: "input changed delay:300ms, search" })).toEqual({ "hx-trigger": "input changed delay:300ms, search" });
  });
});
