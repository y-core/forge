import { afterAll, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { gateFixtureRoot } from "./gate.fixture";
import { extendedConfigs } from "./tsconfig-extends";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(files: Record<string, string>): string {
  const root = gateFixtureRoot(files, "forge-tsconfig-extends-");
  roots.push(root);
  return root;
}

describe("extendedConfigs", () => {
  it("resolves a relative path to the file it names as written", () => {
    const root = fixtureRoot({ "config/base.json": "{}" });
    expect(extendedConfigs(root, "./config/base.json")).toEqual([join(root, "config/base.json")]);
  });

  it("resolves a parent-relative path against the extending tsconfig's directory", () => {
    const root = fixtureRoot({ "base.json": "{}", "app/tsconfig.json": "{}" });
    expect(extendedConfigs(join(root, "app"), "../base.json")).toEqual([join(root, "base.json")]);
  });

  it("appends `.json` where the path as written names no file", () => {
    const root = fixtureRoot({ "tsconfig.base.json": "{}" });
    expect(extendedConfigs(root, "./tsconfig.base")).toEqual([join(root, "tsconfig.base.json")]);
  });

  it("prefers the path as written to the `.json` spelling when both are files", () => {
    const root = fixtureRoot({ base: "{}", "base.json": "{}" });
    expect(extendedConfigs(root, "./base")).toEqual([join(root, "base")]);
  });

  it("resolves to nothing where neither spelling is a file", () => {
    expect(extendedConfigs(fixtureRoot({}), "./missing")).toEqual([]);
  });

  it("skips a directory of the same name and takes the `.json` file beside it", () => {
    const root = fixtureRoot({ "base/inner.json": "{}", "base.json": "{}" });
    expect(extendedConfigs(root, "./base")).toEqual([join(root, "base.json")]);
  });

  it("resolves to nothing where the name is only a directory", () => {
    const root = fixtureRoot({ "base/inner.json": "{}" });
    expect(extendedConfigs(root, "./base")).toEqual([]);
  });

  it.each(["@tsconfig/strictest", "@acme/tsconfig.json", "tsconfig.json"])("resolves the package specifier `%s` to nothing", (specifier) => {
    const root = fixtureRoot({ "@acme/tsconfig.json": "{}", "tsconfig.json": "{}" });
    expect(extendedConfigs(root, specifier)).toEqual([]);
  });

  it("resolves an absolute path wherever the extending tsconfig sits", () => {
    const root = fixtureRoot({ "shared/base.json": "{}" });
    expect(extendedConfigs("/nowhere", join(root, "shared/base"))).toEqual([join(root, "shared/base.json")]);
  });

  it("keeps an array's order and drops its entries that are not strings or name no file", () => {
    const root = fixtureRoot({ "b.json": "{}", "a.json": "{}" });
    expect(extendedConfigs(root, ["./b", 1, null, "./missing", { path: "./a" }, "./a.json"])).toEqual([join(root, "b.json"), join(root, "a.json")]);
  });

  it.each([undefined, null, 1, { path: "./base" }])("resolves an `extends` of %p to nothing", (value) => {
    const root = fixtureRoot({ "base.json": "{}" });
    expect(extendedConfigs(root, value)).toEqual([]);
  });
});
