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

/** Shaped like the rule AI Crawl Control appends when a crawler is blocked. */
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

const plan = (desired: OwnedZoneRule[], remote: RemoteZoneRule[], adoptable = {}) => {
  const result = planPhaseRules(desired, remote, adoptable);
  if (!result.ok) throw new Error(result.error);
  return result.data;
};

describe("planPhaseRules — foreign rules", () => {
  it("writes a foreign rule back as read and in place, less version and last_updated, while forge's rule is created", () => {
    const result = plan([allow], [crawlControl]);
    expect(result.rules).toEqual([crawlControlWritten as RemoteZoneRule, allow]);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "create"],
    ]);
    expect(result.inSync).toBe(false);
  });

  it("updates forge's rule where it stands, keeping its id, and never moves the foreign rule around it", () => {
    const stale = { ...allow, id: "f1", version: "2", action: "managed_challenge" };
    const result = plan([allow], [stale, crawlControl]);
    expect(result.rules).toEqual([{ ...allow, id: "f1" }, crawlControlWritten as RemoteZoneRule]);
    expect(result.rows.map((row) => row.action)).toEqual(["update", "keep"]);
  });

  it("deletes a forge rule the config no longer declares, by ref, keeping the foreign rule's index", () => {
    const result = plan([], [crawlControl, { ...allow, id: "f1" }]);
    expect(result.rules).toEqual([crawlControlWritten as RemoteZoneRule]);
    expect(result.rows.map((row) => [row.ref, row.action])).toEqual([
      ["9f1c0d", "keep"],
      ["forge:firewall:allow", "delete"],
    ]);
    expect(result.inSync).toBe(false);
  });

  it("is in sync with only foreign rules and nothing declared, so the phase is not written", () => {
    const result = plan([], [crawlControl]);
    expect(result.inSync).toBe(true);
  });

  it("does not count a foreign rule as drift beside a matching forge rule", () => {
    const result = plan([allow], [crawlControl, { ...allow, id: "f1", version: "7" }]);
    expect(result.rows.map((row) => row.action)).toEqual(["keep", "in-sync"]);
    expect(result.inSync).toBe(true);
  });

  it("treats a rule with no ref as foreign, reporting its ref as null", () => {
    const { id: _id, ref: _ref, ...unmarked } = crawlControl;
    const result = plan([], [unmarked as RemoteZoneRule]);
    expect(result.rows).toEqual([{ ref: null, owner: "foreign", action: "keep", description: crawlControl.description }]);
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
    expect(plan([mine], [returned]).inSync).toBe(true);
  });

  it("compares action_parameters, so a changed redirect target is drift", () => {
    const redirect: OwnedZoneRule = { ...allow, action: "redirect", action_parameters: { from_value: { status_code: 301 } } };
    const result = plan([redirect], [{ ...redirect, action_parameters: { from_value: { status_code: 308 } } }]);
    expect(result.rows.map((row) => row.action)).toEqual(["update"]);
  });

  it("drops a second remote rule carrying the same forge ref", () => {
    const result = plan([allow], [allow, { ...allow, id: "dup" }]);
    expect(result.rules).toEqual([allow]);
    expect(result.rows.map((row) => row.action)).toEqual(["in-sync", "delete"]);
  });

  it("treats two empty lists as in sync", () => {
    expect(planPhaseRules([], [])).toEqual({ ok: true, data: { rules: [], rows: [], inSync: true } });
  });
});

describe("planPhaseRules — adoption", () => {
  const adoptable = { [allow.ref]: (description: string) => description === allow.description };
  const unmarked: RemoteZoneRule = {
    id: "old1",
    ref: "old1",
    version: "3",
    action: "managed_challenge",
    expression: "(x)",
    description: allow.description,
    enabled: true,
  };

  it("claims an unmarked rule with forge's description in place rather than appending a duplicate", () => {
    const result = plan([allow], [crawlControl, unmarked], adoptable);
    expect(result.rules).toEqual([crawlControlWritten as RemoteZoneRule, { ...allow, id: "old1" }]);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "adopt"],
    ]);
    expect(result.inSync).toBe(false);
  });

  it("does not adopt once forge's own ref is present, leaving the look-alike foreign", () => {
    const result = plan([allow], [allow, unmarked], adoptable);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([
      ["forge", "in-sync"],
      ["foreign", "keep"],
    ]);
  });

  it("refuses the phase when two rules could be forge's, naming both descriptions", () => {
    const loose = { [allow.ref]: (description: string) => description.startsWith("Allow-list") };
    const other = { ...unmarked, id: "old2", ref: "old2", description: "Allow-list: old.example.com served surface" };
    const result = planPhaseRules([allow], [unmarked, other], loose);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain(`"${unmarked.description}" and "${other.description}"`);
  });
});

describe("isForgeRef and committedAction", () => {
  it("marks only refs starting forge:", () => {
    expect([isForgeRef("forge:firewall:allow"), isForgeRef("9f1c0d"), isForgeRef(undefined), isForgeRef("xforge:")]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("puts each planned write in the past tense and leaves kept and in-sync rows alone", () => {
    expect((["create", "update", "delete", "adopt", "keep", "in-sync"] as const).map(committedAction)).toEqual([
      "created",
      "updated",
      "deleted",
      "adopted",
      "keep",
      "in-sync",
    ]);
  });
});
