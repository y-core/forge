import { describe, expect, it } from "bun:test";

import { hashString, isOwnOutput } from "./hash";

describe("hashString()", () => {
  it("returns 8-char hex string", () => {
    expect(hashString("hello")).toMatch(/^[0-9a-f]{8}$/);
  });

  it("is deterministic", () => {
    expect(hashString("test")).toBe(hashString("test"));
  });

  it("differs for different inputs", () => {
    expect(hashString("a")).not.toBe(hashString("b"));
  });

  it("handles empty string", () => {
    expect(hashString("")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("isOwnOutput()", () => {
  it("owns the plain output and its 8-hex hashed form only", () => {
    const names = ["app.css", "app.0a1b2c3d.css", "app.print.css", "app.print.0a1b2c3d.css", "app.0A1B2C3D.css", "app.0a1b2c3.css", "app.css.map"]; // warden-allow forge-assets-test-logical-name — the hashed names are the input `isOwnOutput` classifies
    expect(names.filter((name) => isOwnOutput(name, "app", ".css"))).toEqual(["app.css", "app.0a1b2c3d.css"]); // warden-allow forge-assets-test-logical-name — the hashed names are the input `isOwnOutput` classifies
  });
});
