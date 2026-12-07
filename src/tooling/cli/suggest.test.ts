import { describe, expect, it } from "bun:test";

import { findClosestCandidate } from "./suggest";

const COMMANDS = ["verify", "release", "sync", "assets", "gen-env"];

describe("findClosestCandidate()", () => {
  it("offers nothing when there is nothing to offer", () => {
    expect(findClosestCandidate("verify", [])).toBeUndefined();
  });

  it("matches an exact name", () => {
    expect(findClosestCandidate("sync", COMMANDS)).toBe("sync");
  });

  it("forgives a transposition", () => {
    expect(findClosestCandidate("vreify", COMMANDS)).toBe("verify");
  });

  it("forgives a dropped letter", () => {
    expect(findClosestCandidate("verfy", COMMANDS)).toBe("verify");
  });

  it("forgives one edit even in a short name", () => {
    expect(findClosestCandidate("snc", COMMANDS)).toBe("sync");
  });

  it("ignores case", () => {
    expect(findClosestCandidate("SYNC", COMMANDS)).toBe("sync");
  });

  it("offers nothing for a word that resembles none of them", () => {
    expect(findClosestCandidate("deploy", COMMANDS)).toBeUndefined();
  });

  it("does not treat a bare substring as a match, which would name every command containing it", () => {
    // The reference this replaces has a substring fast path, under which `s` matches `assets`,
    // `release` and `sync` alike — three answers being no answer.
    expect(findClosestCandidate("s", COMMANDS)).toBeUndefined();
  });

  it("returns the closest of several candidates, not the first that clears the threshold", () => {
    expect(findClosestCandidate("lint", ["lists", "lint-css", "line"])).toBe("line");
  });
});
