import { describe, expect, it } from "bun:test";

import { committedAction, isForgeRef, planPhaseRules } from "./plan";
import type { OwnedZoneRule, RemoteZoneRule } from "./types";

const allow: OwnedZoneRule = {
  ref: "forge:firewall:allow",
  action: "block",
  expression: "(true)",
  description: "Allow-list: example.com served surface",
  enabled: true,
};

const crawlControl = {
  id: "9f1c0d",
  ref: "9f1c0d",
  version: "4",
  last_updated: "2026-11-30T10:00:00Z",
  action: "block",
  expression: '(cf.verified_bot_category eq "AI Crawler")',
  description: "AI Crawl Control - Block AI bots by User Agent",
  enabled: true,
  logging: { enabled: true },
} as RemoteZoneRule;
const crawlControlWritten = Object.fromEntries(Object.entries(crawlControl).filter(([key]) => key !== "version" && key !== "last_updated"));

describe("planPhaseRules — foreign rules", () => {
  it("writes a foreign rule back as read and in place, less version and last_updated, while forge's rule is created", () => {
    const result = planPhaseRules([allow], [crawlControl]);
    expect(result.rules).toEqual([crawlControlWritten as RemoteZoneRule, allow]);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "create"],
    ]);
    expect(result.inSync).toBe(false);
  });

  it("updates forge's rule where it stands, keeping its id, and never moves the foreign rule around it", () => {
    const stale = { ...allow, id: "f1", version: "2", action: "managed_challenge" };
    const result = planPhaseRules([allow], [stale, crawlControl]);
    expect(result.rules).toEqual([{ ...allow, id: "f1" }, crawlControlWritten as RemoteZoneRule]);
    expect(result.rows.map((row) => row.action)).toEqual(["update", "keep"]);
  });

  it("deletes a forge rule the config no longer declares, by ref, keeping the foreign rule's index", () => {
    const result = planPhaseRules([], [crawlControl, { ...allow, id: "f1" }]);
    expect(result.rules).toEqual([crawlControlWritten as RemoteZoneRule]);
    expect(result.rows.map((row) => [row.ref, row.action])).toEqual([
      ["9f1c0d", "keep"],
      ["forge:firewall:allow", "delete"],
    ]);
    expect(result.inSync).toBe(false);
  });

  it("is in sync with only foreign rules and nothing declared, so the phase is not written", () => {
    const result = planPhaseRules([], [crawlControl]);
    expect(result.inSync).toBe(true);
  });

  it("does not count a foreign rule as drift beside a matching forge rule", () => {
    const result = planPhaseRules([allow], [crawlControl, { ...allow, id: "f1", version: "7" }]);
    expect(result.rows.map((row) => row.action)).toEqual(["keep", "in-sync"]);
    expect(result.inSync).toBe(true);
  });

  it("treats a rule with no ref as foreign, reporting its ref as null", () => {
    const { id: _id, ref: _ref, ...unmarked } = crawlControl;
    const result = planPhaseRules([], [unmarked as RemoteZoneRule]);
    expect(result.rows).toEqual([{ ref: null, owner: "foreign", action: "keep", description: crawlControl.description }]);
  });

  it("keeps a forge:other rule as foreign and writes it back", () => {
    const result = planPhaseRules([allow], [{ ...crawlControl, ref: "forge:other" }]);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "create"],
    ]);
    expect(result.rows[0]?.ref).toBe("forge:other");
    expect(result.rules[0]).toEqual({ ...crawlControlWritten, ref: "forge:other" } as RemoteZoneRule);
  });

  it("deletes a forge ref from the other phase", () => {
    const result = planPhaseRules([allow], [allow, { ...allow, id: "r1", ref: "forge:redirect:apex" }]);
    expect(result.rows.map((row) => [row.ref, row.action])).toEqual([
      ["forge:firewall:allow", "in-sync"],
      ["forge:redirect:apex", "delete"],
    ]);
    expect(result.rules).toEqual([allow]);
  });
});

describe("planPhaseRules — matching forge's rule", () => {
  it("ignores the key order a server serialized action_parameters in", () => {
    const mine: OwnedZoneRule = {
      ...allow,
      action: "redirect",
      action_parameters: { from_value: { status_code: 301, target_url: { expression: "x" }, preserve_query_string: true } },
    };
    const returned = {
      ...mine,
      action_parameters: { from_value: { preserve_query_string: true, status_code: 301, target_url: { expression: "x" } } },
    };
    expect(planPhaseRules([mine], [returned]).inSync).toBe(true);
  });

  it("compares action_parameters, so a changed redirect target is drift", () => {
    const redirect: OwnedZoneRule = { ...allow, action: "redirect", action_parameters: { from_value: { status_code: 301 } } };
    const result = planPhaseRules([redirect], [{ ...redirect, action_parameters: { from_value: { status_code: 308 } } }]);
    expect(result.rows.map((row) => row.action)).toEqual(["update"]);
  });

  it("drops a second remote rule carrying the same forge ref", () => {
    const result = planPhaseRules([allow], [allow, { ...allow, id: "dup" }]);
    expect(result.rules).toEqual([allow]);
    expect(result.rows.map((row) => row.action)).toEqual(["in-sync", "delete"]);
  });

  it("treats two empty lists as in sync", () => {
    expect(planPhaseRules([], [])).toEqual({ rules: [], rows: [], inSync: true });
  });
});

describe("isForgeRef and committedAction", () => {
  it("marks exactly the refs ZONE_RULE_REFS names", () => {
    const cases: Array<{ ref: string | undefined | null; expected: boolean }> = [
      { ref: "forge:firewall:allow", expected: true },
      { ref: "forge:redirect:apex", expected: true },
      { ref: "forge:other", expected: false },
      { ref: "forge:", expected: false },
      { ref: "9f1c0d", expected: false },
      { ref: undefined, expected: false },
      { ref: null, expected: false },
    ];
    expect(cases.map(({ ref }) => isForgeRef(ref))).toEqual(cases.map(({ expected }) => expected));
  });

  it("puts each planned write in the past tense and leaves kept and in-sync rows alone", () => {
    expect((["create", "update", "delete", "keep", "in-sync"] as const).map(committedAction)).toEqual([
      "created",
      "updated",
      "deleted",
      "keep",
      "in-sync",
    ]);
  });
});
