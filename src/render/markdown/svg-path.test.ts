import { describe, expect, it } from "bun:test";

import { numbersIn, readSegments } from "./svg-path";

describe("numbersIn", () => {
  it("splits numbers where a sign or a second point starts the next one", () => {
    expect(numbersIn("1.5.5-2e1,+3 .25")).toEqual([1.5, 0.5, -20, 3, 0.25]);
  });

  it("answers nothing for a text without a number", () => {
    expect(numbersIn("none")).toEqual([]);
  });
});

describe("readSegments", () => {
  it("reads each command with its numbers as they are written, an exponent among them", () => {
    expect([...readSegments("M0 0A9 9 0 00 1e1 5z")]).toEqual([
      { command: "M", written: ["0", "0"] },
      { command: "A", written: ["9", "9", "0", "00", "1e1", "5"] },
      { command: "z", written: [] },
    ]);
  });
});
