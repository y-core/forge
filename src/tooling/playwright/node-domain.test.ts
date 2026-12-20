import { describe, expect, it } from "bun:test";

import { preloadNodeDomain } from "./node-domain";

describe("preloadNodeDomain", () => {
  it("loads node:domain once through the given loader", () => {
    const loaded: string[] = [];
    preloadNodeDomain((id) => loaded.push(id));
    expect(loaded).toEqual(["node:domain"]);
  });
});
