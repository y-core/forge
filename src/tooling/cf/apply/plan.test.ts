import { describe, expect, it } from "bun:test";

import { stylePlain } from "../../term/color";
import { buildSyncSections } from "../account/commands";
import { renderApplyReport, summarizeApply, toApplyJson } from "./plan";
import type { ApplyReport, ApplyStepReport } from "./types";

const account = buildSyncSections(
  [{ resourceType: "kv_namespaces", binding: "CACHE", local: true, remote: false, action: "would-create" }],
  "APP",
  [],
  stylePlain,
);

const plan: ApplyReport = {
  committed: false,
  steps: [
    { step: "secrets", command: "forge cf secret status --remote --check", status: "ready", sections: account },
    { step: "sync", command: "forge cf sync --commit", status: "blocked", detail: "no token", sections: [] },
    { step: "zone", command: "forge cf sync zone --commit", status: "skipped", detail: "no zone", sections: [] },
  ],
};

const step = (status: ApplyStepReport["status"], name: ApplyStepReport["step"] = "secrets"): ApplyStepReport => ({
  step: name,
  command: `forge ${name}`,
  status,
  sections: [],
});

describe("renderApplyReport", () => {
  it("renders one plan: each step's heading and status, then its own rows in their own labels", () => {
    const text = renderApplyReport(plan);
    const marks = [
      "1. forge cf secret status --remote --check — ready",
      "create on --commit",
      "2. forge cf sync --commit — --commit stops here",
      "no token",
      "3. forge cf sync zone --commit — skipped",
    ].map((mark) => text.indexOf(mark));
    expect(marks.every((at) => at !== -1)).toBe(true);
    expect(marks).toEqual([...marks].sort((a, b) => a - b));
  });

  it("draws no glyph on any line", () => {
    const lines = renderApplyReport(plan)
      .split("\n")
      .map((line) => line.trim());
    expect(lines.filter((line) => /^(?:[+~] |- |✓|✗)/.test(line))).toEqual([]);
  });
});

describe("summarizeApply", () => {
  it("names the first step --commit would stop at in a blocked plan", () => {
    expect(summarizeApply(plan)).toBe("(plan only — nothing was written. --commit would stop at step 2, `forge cf sync --commit`.)");
  });

  it("invites --commit for a clean plan", () => {
    expect(summarizeApply({ committed: false, steps: [step("ready"), step("skipped")] })).toBe(
      "(plan only — nothing was written. Re-run with --commit to apply.)",
    );
  });

  it("counts the passed and skipped steps of a commit", () => {
    const steps = [step("passed"), step("passed"), step("skipped"), step("passed"), step("passed")];
    expect(summarizeApply({ committed: true, steps })).toBe("applied: 4 steps passed, 1 skipped");
  });
});

describe("toApplyJson", () => {
  it("drops each step's sections and keeps its step, command, status, detail and report", () => {
    const report: ApplyReport = {
      committed: false,
      steps: [
        { step: "sync", command: "forge cf sync --commit", status: "blocked", detail: "no token", sections: account, report: { pending: 1 } },
      ],
    };
    expect(toApplyJson(report)).toEqual({
      committed: false,
      steps: [{ step: "sync", command: "forge cf sync --commit", status: "blocked", detail: "no token", report: { pending: 1 } }],
    });
  });
});
