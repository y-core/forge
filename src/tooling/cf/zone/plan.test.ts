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

const plan = (desired: OwnedZoneRule[], remote: RemoteZoneRule[], adoptable = {}, lookalike = {}) => {
  const result = planPhaseRules(desired, remote, adoptable, lookalike);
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

  it("keeps a forge:other rule as foreign and writes it back", () => {
    const result = plan([allow], [{ ...crawlControl, ref: "forge:other" }]);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([
      ["foreign", "keep"],
      ["forge", "create"],
    ]);
    expect(result.rows[0]?.ref).toBe("forge:other");
    expect(result.rules[0]).toEqual({ ...crawlControlWritten, ref: "forge:other" } as RemoteZoneRule);
  });

  it("deletes a forge ref from the other phase", () => {
    const result = plan([allow], [allow, { ...allow, id: "r1", ref: "forge:redirect:apex" }]);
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
  const adoptable = { [allow.ref]: (rule: RemoteZoneRule) => rule.description === allow.description };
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
    const loose = { [allow.ref]: (rule: RemoteZoneRule) => rule.description.startsWith("Allow-list") };
    const other = { ...unmarked, id: "old2", ref: "old2", description: "Allow-list: old.example.com served surface" };
    const result = planPhaseRules([allow], [unmarked, other], loose);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain(`"${unmarked.description}" and "${other.description}"`);
  });

  it("hands the predicate the whole remote rule, so it can match on more than the description", () => {
    const byExpression = { [allow.ref]: (rule: RemoteZoneRule) => rule.expression === "(x)" };
    const rows = (expression: string) =>
      plan([allow], [{ ...unmarked, expression, description: "anything" }], byExpression).rows.map((row) => [row.owner, row.action]);
    expect(rows("(x)")).toEqual([["forge", "adopt"]]);
    expect(rows("(y)")).toEqual([
      ["foreign", "keep"],
      ["forge", "create"],
    ]);
  });
});

describe("planPhaseRules — look-alike rules", () => {
  const lookalike = { [allow.ref]: (rule: RemoteZoneRule) => rule.description.startsWith("Allow-list") };
  const unmarked: RemoteZoneRule = {
    id: "old1",
    ref: "old1",
    version: "3",
    action: "managed_challenge",
    expression: "(x)",
    description: allow.description,
    enabled: true,
  };
  const warning = "looks like forge:firewall:allow from before forge marked its rules; if forge wrote it, delete it in the dashboard";

  it("warns on a kept foreign rule that looks like forge's, without changing the plan", () => {
    const result = plan([allow], [allow, unmarked], {}, lookalike);
    expect(result.rows.map((row) => row.action)).toEqual(["in-sync", "keep"]);
    expect(result.rows[1]?.warning).toBe(warning);
    expect(result.inSync).toBe(true);
  });

  it("never warns on an adopted rule", () => {
    const result = plan([allow], [unmarked], lookalike, lookalike);
    expect(result.rows.map((row) => [row.owner, row.action])).toEqual([["forge", "adopt"]]);
    expect(result.rows[0] !== undefined && "warning" in result.rows[0]).toBe(false);
  });

  it("leaves a rule that does not look like forge's without a warning key", () => {
    const result = plan([], [crawlControl], {}, lookalike);
    expect(result.rows[0]).toEqual({ ref: "9f1c0d", owner: "foreign", action: "keep", description: crawlControl.description });
    expect(result.rows[0] !== undefined && "warning" in result.rows[0]).toBe(false);
  });

  it("does not count a look-alike as drift", () => {
    const result = plan([], [unmarked], {}, lookalike);
    expect(result.inSync).toBe(true);
    expect(result.rows.map((row) => row.warning)).toEqual([warning]);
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
