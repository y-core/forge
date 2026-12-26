import { describe, expect, it } from "bun:test";

import { withR2Jurisdiction } from "./jurisdiction";

describe("withR2Jurisdiction()", () => {
  it("returns the fetch it was given when no jurisdiction is declared", () => {
    const fetchFn: typeof globalThis.fetch = async () => new Response();
    expect(withR2Jurisdiction(fetchFn, undefined)).toBe(fetchFn);
  });

  it.each(["eu", "atlantis"])("adds %s as declared, keeping the request's method, body and headers", async (jurisdiction) => {
    const seen: unknown[] = [];
    const fetchFn: typeof globalThis.fetch = async (input, init) => {
      seen.push([String(input), init?.method, init?.body, Object.fromEntries(new Headers(init?.headers).entries())]);
      return new Response();
    };
    await withR2Jurisdiction(fetchFn, jurisdiction)("https://api.example.com/x", {
      method: "PUT",
      body: "b",
      headers: { Authorization: "Bearer tok" },
    });
    expect(seen).toEqual([["https://api.example.com/x", "PUT", "b", { authorization: "Bearer tok", "cf-r2-jurisdiction": jurisdiction }]]);
  });
});
