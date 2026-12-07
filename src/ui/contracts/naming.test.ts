import { describe, expect, it } from "bun:test";

import { deriveTabId, deriveTitleId, deriveTriggerId } from "./naming";

describe("derived naming ids", () => {
  it("gives each pairing its own suffix, so one root can carry more than one without collision", () => {
    expect({ title: deriveTitleId("confirm"), tab: deriveTabId("confirm"), trigger: deriveTriggerId("confirm") }).toEqual({
      title: "confirm-title",
      tab: "confirm-tab",
      trigger: "confirm-trigger",
    });
  });
});
