import { describe, expect, it } from "bun:test";

import { listRootSlots, nameRootSelector } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { v } from "../../../validation/validation";
import { findDefinition, findSlotRoot, nameRootSlot } from "./names";

const DEFINITIONS: SecretDefinitions = {
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
};

describe("nameRootSlot()", () => {
  it("names one slot by its letter", () => {
    expect([nameRootSlot("APP_KEY", "A"), nameRootSlot("APP_KEY", "B")]).toEqual(listRootSlots("APP_KEY"));
  });
});

describe("findSlotRoot()", () => {
  it("finds the declared root a slot belongs to, with the other slot", () => {
    const [a, b] = listRootSlots("APP_KEY");
    expect([findSlotRoot(a, DEFINITIONS)?.sibling, findSlotRoot(b, DEFINITIONS)?.sibling, findSlotRoot(b, DEFINITIONS)?.root]).toEqual([
      b,
      a,
      "APP_KEY",
    ]);
  });

  it("finds no root for the root itself, its selector, a provided name or an undeclared root's slot", () => {
    const names = ["APP_KEY", nameRootSelector("APP_KEY"), "API_KEY", nameRootSlot("OTHER_KEY", "A")];
    expect(names.map((name) => findSlotRoot(name, DEFINITIONS))).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("findDefinition()", () => {
  it("finds a declared name and nothing Object.prototype lends", () => {
    expect([findDefinition(DEFINITIONS, "API_KEY")?.kind, findDefinition(DEFINITIONS, "constructor")]).toEqual(["provided", undefined]);
  });
});
