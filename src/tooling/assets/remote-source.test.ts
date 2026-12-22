import { describe, expect, it } from "bun:test";

import { isRemoteSource } from "./remote-source";

describe("isRemoteSource()", () => {
  it("reads an http or https prefix as remote, its scheme in any letter case", () => {
    expect(["https://cdn.example/", "http://cdn.example/", "HTTPS://cdn.example/"].map(isRemoteSource)).toEqual([true, true, true]);
  });

  it("reads a local directory, or a scheme that is not http, as local", () => {
    expect(["icons/", "./https/", "file:///icons/", "ftp://cdn.example/"].map(isRemoteSource)).toEqual([false, false, false, false]);
  });
});
