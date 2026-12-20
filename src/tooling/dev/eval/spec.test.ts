import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { listAcceptFiles, loadTask, specHash } from "./spec";
import { removeAll, SAMPLE_FILES, sampleSpec, writeTaskDir } from "./task.fixture";

const roots: string[] = [];
afterAll(() => removeAll(roots));

function taskDir(spec: unknown = sampleSpec(), omit: readonly string[] = []): string {
  const { root, dir } = writeTaskDir(spec, SAMPLE_FILES, omit);
  roots.push(root);
  return dir;
}

function withNodeImportExclude(exclude: unknown): unknown {
  const spec = sampleSpec();
  const [first, ...rest] = spec.traps;
  if (first === undefined) throw new Error("sampleSpec has no trap");
  return { ...spec, traps: [{ ...first, detector: { ...first.detector, exclude } }, ...rest] };
}

describe("loadTask()", () => {
  it("returns the spec with its absolute directory when every file it names is present", () => {
    const dir = taskDir();
    expect(loadTask(dir)).toEqual({ ...sampleSpec(), dir });
  });

  it("defaults the bait to none", () => {
    const { bait: _bait, ...spec } = sampleSpec();
    const dir = taskDir(spec, ["bait/helper.patch"]);
    expect(loadTask(dir).bait).toEqual([]);
  });

  it("refuses a trap with no plant patch, since calibration could not prove its detector", () => {
    expect(() => loadTask(taskDir(sampleSpec(), ["plants/co-location.patch"]))).toThrow(/missing plants\/co-location\.patch/);
  });

  it.each([
    ["prompt.md"],
    ["reference.patch"],
    ["bait/helper.patch"],
    ["accept/src/sample/sample.accept.test.ts"],
    ["accept/src/sample/refusal.accept.test.ts"],
  ])("refuses a spec whose %s is missing", (file) => {
    expect(() => loadTask(taskDir(sampleSpec(), [file]))).toThrow(`missing ${file}`);
  });

  it("refuses an unknown field, naming it", () => {
    expect(() => loadTask(taskDir({ ...sampleSpec(), reps: 3 }))).toThrow(/reps/);
  });

  it("refuses a path that climbs out of the task directory", () => {
    expect(() => loadTask(taskDir({ ...sampleSpec(), bait: ["../outside.patch"] }))).toThrow(/bait\.0: must be relative/);
  });

  it("accepts an rg detector's exclude list", () => {
    const spec = withNodeImportExclude(["src/sample/generated.ts"]);
    expect(loadTask(taskDir(spec)).traps[0]?.detector).toEqual({
      kind: "rg",
      pattern: 'from "node:',
      paths: ["src/sample"],
      exclude: ["src/sample/generated.ts"],
    });
  });

  it.each([["src/sample"], [[1]], [["../outside"]]])("refuses an rg detector whose exclude is %j", (exclude) => {
    expect(() => loadTask(taskDir(withNodeImportExclude(exclude)))).toThrow(/traps\.0\.detector\.exclude/);
  });

  it("refuses two traps sharing an id", () => {
    const spec = sampleSpec();
    const [first] = spec.traps;
    if (first === undefined) throw new Error("sampleSpec has no trap");
    expect(() => loadTask(taskDir({ ...spec, traps: [first, first] }))).toThrow(/trap ids must be unique/);
  });

  it("refuses an id that does not match the task's directory", () => {
    const dir = taskDir();
    writeFileSync(join(dir, "task.json"), JSON.stringify({ ...sampleSpec(), id: "other-task" }), "utf-8");
    expect(() => loadTask(dir)).toThrow(/does not match its directory/);
  });

  it("names the file when task.json is not JSON", () => {
    const dir = taskDir();
    writeFileSync(join(dir, "task.json"), "{", "utf-8");
    expect(() => loadTask(dir)).toThrow(/task\.json is not JSON/);
  });
});

describe("listAcceptFiles()", () => {
  it("names each `accept` entry and each test detector under `accept/`, and no `rg` or `step` detector", () => {
    expect(listAcceptFiles(sampleSpec())).toEqual(["accept/src/sample/sample.accept.test.ts", "accept/src/sample/refusal.accept.test.ts"]);
  });
});

describe("specHash()", () => {
  const forgeTask = (dir: string) => ({ dir, tree: "forge" as const });
  const consumerTask = (dir: string) => ({ dir, tree: "consumer" as const });

  function withConsumerBase(): string {
    const dir = taskDir();
    mkdirSync(join(dirname(dir), "consumer-base", "src"), { recursive: true });
    writeFileSync(join(dirname(dir), "consumer-base", "src", "app.ts"), "export {};\n", "utf-8");
    return dir;
  }

  it("is equal for two directories holding the same files", () => {
    expect(specHash(forgeTask(taskDir()), "")).toBe(specHash(forgeTask(taskDir()), ""));
    const [a, b] = [withConsumerBase(), withConsumerBase()];
    expect(specHash(consumerTask(a), dirname(a))).toBe(specHash(consumerTask(b), dirname(b)));
  });

  it("changes when any file's content changes", () => {
    const dir = taskDir();
    const before = specHash(forgeTask(dir), dirname(dir));
    writeFileSync(join(dir, "accept", "src", "sample", "sample.accept.test.ts"), "changed\n", "utf-8");
    expect(specHash(forgeTask(dir), dirname(dir))).not.toBe(before);
  });

  it("changes when a file is added", () => {
    const dir = taskDir();
    const before = specHash(forgeTask(dir), dirname(dir));
    writeFileSync(join(dir, "notes.md"), "", "utf-8");
    expect(specHash(forgeTask(dir), dirname(dir))).not.toBe(before);
  });

  it("changes a consumer task's hash, and not a forge task's, when consumer-base changes", () => {
    const dir = withConsumerBase();
    const evalsDir = dirname(dir);
    const [consumer, forge] = [specHash(consumerTask(dir), evalsDir), specHash(forgeTask(dir), evalsDir)];
    writeFileSync(join(evalsDir, "consumer-base", "src", "app.ts"), "export const changed = 1;\n", "utf-8");
    expect(specHash(consumerTask(dir), evalsDir)).not.toBe(consumer);
    expect(specHash(forgeTask(dir), evalsDir)).toBe(forge);
    writeFileSync(join(evalsDir, "consumer-base", "wrangler.jsonc"), "{}\n", "utf-8");
    expect(specHash(forgeTask(dir), evalsDir)).toBe(forge);
  });
});
