import { afterAll, describe, expect, it } from "bun:test";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { evalCheckStep, listEvalEntryFiles } from "./step";
import { removeAll, SAMPLE_FILES, sampleSpec, writeTaskDir } from "./task.fixture";
import { answerChecksCleanly, createFakeWorld, printUnitFailures } from "./world.fixture";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function worldWithTask(): ReturnType<typeof createFakeWorld> {
  const w = createFakeWorld();
  roots.push(w.root);
  const { root, dir } = writeTaskDir(sampleSpec(), SAMPLE_FILES);
  roots.push(root);
  cpSync(dir, join(w.env.evalsDir, "sample-task"), { recursive: true });
  return w;
}

const failures = async (w: ReturnType<typeof createFakeWorld>) =>
  (await evalCheckStep({}, w.env).run("scheduled")).findings.map((finding) => [finding.level, finding.message, finding.file]);

describe("listEvalEntryFiles()", () => {
  it("lists every task's accept files as checkout-relative posix paths", () => {
    const w = worldWithTask();
    const { root, dir } = writeTaskDir(sampleSpec("second-task"), SAMPLE_FILES);
    roots.push(root);
    cpSync(dir, join(w.env.evalsDir, "second-task"), { recursive: true });

    expect(listEvalEntryFiles(w.env)).toEqual(
      ["sample-task", "second-task"].flatMap((id) => [
        `tests/evals/${id}/accept/src/sample/sample.accept.test.ts`,
        `tests/evals/${id}/accept/src/sample/refusal.accept.test.ts`,
      ]),
    );
  });

  it("throws when a task's spec does not parse", () => {
    const w = worldWithTask();
    writeFileSync(join(w.env.evalsDir, "sample-task", "task.json"), "{", "utf-8");

    expect(() => listEvalEntryFiles(w.env)).toThrow(/task\.json is not JSON/);
  });
});

describe("evalCheckStep()", () => {
  it("passes with no finding when every task checks clean", async () => {
    const w = worldWithTask();
    answerChecksCleanly(w);
    const result = await evalCheckStep({}, w.env).run("scheduled");
    expect([result.ok, result.findings]).toEqual([true, []]);
  });

  it("fails when a plant does not fire its own trap", async () => {
    const w = worldWithTask();
    w.answers.diff = () => "";
    expect((await evalCheckStep({}, w.env).run("scheduled")).ok).toBe(false);
    expect(await failures(w)).toContainEqual([
      "fail",
      "sample-task: plant node-import does not fire its own trap",
      "tests/evals/sample-task/task.json",
    ]);
  });

  it("fails with one finding when the reference patch does not apply", async () => {
    const w = worldWithTask();
    w.answers.failing = (command, args) => command === "git" && args[0] === "apply" && args.at(-1)?.endsWith("reference.patch") === true;
    expect(await failures(w)).toEqual([["fail", "sample-task: reference.patch does not apply", "tests/evals/sample-task/task.json"]]);
  });

  it("fails when the base tree is red", async () => {
    const w = worldWithTask();
    w.answers.failing = (command, args) => command === "bun" && args[1] === "verify:unit";
    w.answers.output = (command, args) =>
      command === "bun" && args[1] === "verify:unit" ? printUnitFailures([{ step: "typecheck", message: "src/a.ts(1,1): error TS2304" }]) : "";
    expect(await failures(w)).toContainEqual([
      "fail",
      "sample-task: the base tree fails verify:unit at `typecheck`: src/a.ts(1,1): error TS2304",
      "tests/evals/sample-task/task.json",
    ]);
  });

  it("refuses to pass when there is no task to check", async () => {
    const w = createFakeWorld();
    roots.push(w.root);
    expect((await evalCheckStep({}, w.env).run("scheduled")).ok).toBe(false);
  });
});
